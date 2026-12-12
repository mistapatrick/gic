/**
 * Resolution job for Sub-phase 7 / Sub-phase 6 Step 4 — the step that turns
 * GIC's scenario engine from "the AI made a prediction" into a measurable,
 * public track record of how often those predictions were right.
 *
 * For every still-active scenario_predictions row whose target_resolution_date
 * has passed AND which carries a machine-resolvable target (resolution_signal
 * + resolution_unit, set by the scenario routes from migration 0015 onward),
 * this finds the real observed figure in GIC's own tables, grades the
 * prediction against it (src/lib/scenarios/resolution-logic.ts), writes a
 * prediction_outcomes row, and marks the prediction resolved.
 *
 * The hybrid the product owner chose is enforced here by what this job
 * deliberately SKIPS rather than guesses:
 *   - rows with no resolution_signal (the legacy free-text pilot scenarios
 *     written before migration 0015) — left for the super-admin human-confirm
 *     queue, never auto-graded;
 *   - rows whose observed figure isn't in yet — left active, retried next run;
 *   - rows whose observed unit doesn't match the prediction's unit — never
 *     graded against a guessed conversion; reported for human attention;
 *   - rows with no usable numeric range — reported, not graded.
 * A skipped row is never marked resolved, so nothing is ever recorded as
 * graded-against-the-wrong-thing. That is the whole point: a track record is
 * only a trust asset if every number in it is honest.
 *
 * Runs directly on a GitHub Actions runner (see
 * .github/workflows/daily-scenario-resolution.yml), not as a Vercel route —
 * same pattern as scripts/backfill-missing-weather-synthesis.ts. No AI keys
 * needed: grading is pure arithmetic, not an AI call.
 *
 * Usage (mirrors scripts/seed-super-admin.ts's env-var convention):
 *   NEXT_PUBLIC_SUPABASE_URL=... \
 *   SUPABASE_SERVICE_ROLE_KEY=... \
 *   npx tsx scripts/resolve-due-scenarios.ts
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env.local" }); // no-op in CI (no .env.local there) — for local manual runs

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { gradePrediction, unitsMatch } from "../src/lib/scenarios/resolution-logic";

interface DuePrediction {
  id: number;
  commodity: string;
  region: string;
  predicted_range_low: number | null;
  predicted_range_high: number | null;
  resolution_signal: "price" | "production";
  resolution_unit: string | null;
  target_resolution_date: string;
}

interface ObservedFigure {
  value: number;
  unit: string;
  observedDate: string;
  source: string;
}

async function findObservedFigure(
  admin: SupabaseClient,
  pred: DuePrediction
): Promise<ObservedFigure | null> {
  if (pred.resolution_signal === "price") {
    // The first retail NGN observation for this commodity/region dated on or
    // after the prediction's target date — i.e. the next real price print the
    // scenario said it would be graded against.
    const { data, error } = await admin
      .from("commodity_price_observations")
      .select("value, unit, period_date, source")
      .eq("commodity", pred.commodity)
      .eq("region", pred.region)
      .eq("price_type", "retail")
      .eq("currency", "NGN")
      .gte("period_date", pred.target_resolution_date)
      .order("period_date", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    return {
      value: Number(data.value),
      unit: data.unit,
      observedDate: data.period_date,
      source: `auto:commodity_price_observations:${data.source}`,
    };
  }

  // resolution_signal === "production": the first FAOSTAT production_quantity
  // figure for this commodity/region whose year is at or after the target
  // date's year.
  const targetYear = Number(pred.target_resolution_date.slice(0, 4));
  const { data, error } = await admin
    .from("production_conditions")
    .select("value, unit, year, source")
    .eq("commodity", pred.commodity)
    .eq("region", pred.region)
    .eq("metric", "production_quantity")
    .gte("year", targetYear)
    .order("year", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    value: Number(data.value),
    unit: data.unit,
    observedDate: `${data.year}-12-31`,
    source: `auto:production_conditions:${data.source}`,
  };
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceRoleKey) {
    console.error(
      "NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (see this file's header)."
    );
    process.exit(1);
  }

  const admin = createClient(url, serviceRoleKey, { auth: { persistSession: false } });
  const today = new Date().toISOString().slice(0, 10);

  const { data: due, error: dueErr } = await admin
    .from("scenario_predictions")
    .select(
      "id, commodity, region, predicted_range_low, predicted_range_high, resolution_signal, resolution_unit, target_resolution_date"
    )
    .eq("status", "active")
    .not("resolution_signal", "is", null)
    .lte("target_resolution_date", today)
    .order("target_resolution_date", { ascending: true });

  if (dueErr) {
    console.error("[resolve] failed to load due predictions:", dueErr);
    process.exit(1);
  }

  const rows = (due ?? []) as DuePrediction[];
  if (rows.length === 0) {
    console.log("[resolve] no machine-resolvable predictions are due. Nothing to do.");
    return;
  }

  let graded = 0;
  let awaitingData = 0;
  let unitMismatch = 0;
  let noRange = 0;
  let failed = 0;

  for (const pred of rows) {
    try {
      const observed = await findObservedFigure(admin, pred);
      if (!observed) {
        awaitingData += 1;
        continue;
      }
      if (!unitsMatch(pred.resolution_unit, observed.unit)) {
        // Honest refusal: never guess a conversion. Leave active so the
        // human-confirm queue can pick it up.
        unitMismatch += 1;
        console.warn(
          `[resolve] prediction ${pred.id} (${pred.commodity}): predicted unit ` +
            `"${pred.resolution_unit}" vs observed "${observed.unit}" — left for manual review.`
        );
        continue;
      }
      const grade = gradePrediction(pred.predicted_range_low, pred.predicted_range_high, observed.value);
      if (!grade) {
        noRange += 1;
        continue;
      }

      const { error: outcomeErr } = await admin.from("prediction_outcomes").insert({
        prediction_id: pred.id,
        observed_value: observed.value,
        observed_date: observed.observedDate,
        observed_source: observed.source,
        within_range: grade.within_range,
        divergence_pct: grade.divergence_pct,
      });
      if (outcomeErr) {
        // A unique-violation here means another run already resolved it; treat
        // as benign and still mark the prediction resolved below.
        if (!String(outcomeErr.message).toLowerCase().includes("duplicate")) {
          throw outcomeErr;
        }
      }

      const { error: statusErr } = await admin
        .from("scenario_predictions")
        .update({ status: "resolved" })
        .eq("id", pred.id);
      if (statusErr) throw statusErr;

      graded += 1;
    } catch (err) {
      failed += 1;
      console.error(`[resolve] prediction ${pred.id} (${pred.commodity}) failed:`, err);
    }
  }

  console.log(
    `[resolve] done. ${rows.length} due · ${graded} graded · ${awaitingData} awaiting observed data · ` +
      `${unitMismatch} unit-mismatch (manual) · ${noRange} no-range (manual) · ${failed} failed.`
  );
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("[resolve] unexpected error:", err);
  process.exit(1);
});
