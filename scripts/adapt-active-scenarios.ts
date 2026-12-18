/**
 * Adaptation pass for Sub-phase 6 Step 3. For every still-active prediction
 * that has a machine-resolvable target but has NOT yet reached its resolution
 * date, this reads the latest observed figure, works out how the prediction is
 * now tracking against its range, and — only when that standing has materially
 * shifted since the last note — appends a scenario_adaptations row. It never
 * modifies the original prediction: Step 3 records how a call is evolving, it
 * does not overwrite it, so Step 4's resolution still grades the original
 * fairly.
 *
 * Runs directly on a runner (see .github/workflows/daily-scenario-adaptation.yml),
 * same pattern as scripts/resolve-due-scenarios.ts. No AI call.
 *
 * Usage:
 *   NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
 *   npm run adapt:scenarios
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env.local" });

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { unitsMatch } from "../src/lib/scenarios/resolution-logic";
import {
  assessAdaptation,
  buildAdaptationNote,
  isMaterialChange,
  type AdaptationAssessment,
} from "../src/lib/scenarios/adaptation-logic";

interface ActivePrediction {
  id: number;
  commodity: string;
  region: string;
  predicted_range_low: number | null;
  predicted_range_high: number | null;
  unit: string | null;
  resolution_signal: "price" | "production";
  resolution_unit: string | null;
  target_resolution_date: string;
}

interface LatestFigure {
  value: number;
  unit: string;
  date: string;
}

// Latest available observed figure for a commodity/region (most recent period),
// distinct from the resolver's "first figure on or after the target date": here
// we want the current standing, before resolution.
async function latestFigure(
  admin: SupabaseClient,
  p: ActivePrediction
): Promise<LatestFigure | null> {
  if (p.resolution_signal === "price") {
    const { data } = await admin
      .from("commodity_price_observations")
      .select("value, unit, period_date")
      .eq("commodity", p.commodity)
      .eq("region", p.region)
      .eq("price_type", "retail")
      .eq("currency", "NGN")
      .order("period_date", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!data) return null;
    return { value: Number(data.value), unit: data.unit, date: data.period_date };
  }
  const { data } = await admin
    .from("production_conditions")
    .select("value, unit, year")
    .eq("commodity", p.commodity)
    .eq("region", p.region)
    .eq("metric", "production_quantity")
    .order("year", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!data) return null;
  return { value: Number(data.value), unit: data.unit, date: `${data.year}-12-31` };
}

async function lastAssessment(
  admin: SupabaseClient,
  predictionId: number
): Promise<AdaptationAssessment | null> {
  const { data } = await admin
    .from("scenario_adaptations")
    .select("within_range, divergence_pct")
    .eq("prediction_id", predictionId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!data || data.within_range === null || data.divergence_pct === null) return null;
  return { within_range: data.within_range, divergence_pct: Number(data.divergence_pct) };
}

function daysBetween(fromIso: string, toIso: string): number {
  const from = Date.parse(fromIso);
  const to = Date.parse(toIso);
  return Math.round((to - from) / 86_400_000);
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set.");
    process.exit(1);
  }
  const admin = createClient(url, key, { auth: { persistSession: false } });
  const today = new Date().toISOString().slice(0, 10);

  const { data, error } = await admin
    .from("scenario_predictions")
    .select(
      "id, commodity, region, predicted_range_low, predicted_range_high, unit, resolution_signal, resolution_unit, target_resolution_date"
    )
    .eq("status", "active")
    .not("resolution_signal", "is", null)
    .gt("target_resolution_date", today);

  if (error) {
    console.error("[adapt] failed to load active predictions:", error);
    process.exit(1);
  }
  const active = (data ?? []) as ActivePrediction[];
  if (active.length === 0) {
    console.log("[adapt] no active, not-yet-due machine-resolvable predictions. Nothing to do.");
    return;
  }

  // Cache the latest figure per commodity+region+signal, so N branches of one
  // scenario set share a single lookup.
  const figureCache = new Map<string, LatestFigure | null>();
  let logged = 0;
  let unchanged = 0;
  let skipped = 0;

  for (const p of active) {
    const cacheKey = `${p.commodity}|${p.region}|${p.resolution_signal}`;
    if (!figureCache.has(cacheKey)) figureCache.set(cacheKey, await latestFigure(admin, p));
    const figure = figureCache.get(cacheKey) ?? null;

    if (!figure || !unitsMatch(p.resolution_unit, figure.unit)) {
      skipped += 1;
      continue;
    }
    const assessment = assessAdaptation(p.predicted_range_low, p.predicted_range_high, figure.value);
    if (!assessment) {
      skipped += 1;
      continue;
    }

    const prev = await lastAssessment(admin, p.id);
    if (!isMaterialChange(prev, assessment)) {
      unchanged += 1;
      continue;
    }

    const note = buildAdaptationNote({
      observedValue: figure.value,
      observedDate: figure.date,
      unit: p.resolution_unit,
      assessment,
      daysToResolution: daysBetween(today, p.target_resolution_date),
    });
    const { error: insErr } = await admin.from("scenario_adaptations").insert({
      prediction_id: p.id,
      observed_value: figure.value,
      observed_date: figure.date,
      within_range: assessment.within_range,
      divergence_pct: assessment.divergence_pct,
      note,
    });
    if (insErr) {
      console.error(`[adapt] insert failed for prediction ${p.id}:`, insErr);
      skipped += 1;
      continue;
    }
    logged += 1;
  }

  console.log(
    `[adapt] done. ${active.length} active · ${logged} new notes · ${unchanged} unchanged · ${skipped} skipped (no data/unit mismatch/no range).`
  );
}

main().catch((err) => {
  console.error("[adapt] unexpected error:", err);
  process.exit(1);
});
