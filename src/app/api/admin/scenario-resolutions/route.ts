import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getCurrentUserRole } from "@/lib/supabase/server";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { writeAuditLog } from "@/lib/auth/audit";
import { gradePrediction } from "@/lib/scenarios/resolution-logic";

export const dynamic = "force-dynamic";

/**
 * Super-admin confirm queue — the human half of the hybrid scenario
 * resolution (Sub-phase 6 Step 4 / Sub-phase 7). The daily job
 * (scripts/resolve-due-scenarios.ts) auto-grades only predictions that carry
 * a machine-resolvable target (resolution_signal, set from migration 0015 on).
 * The older free-text pilot scenarios have no such target and must never be
 * auto-graded against a guessed quantity, so they surface here for a super
 * admin to confirm the real observed value against, deterministically.
 *
 * GET  — due, still-active predictions with resolution_signal IS NULL, plus
 *        candidate observed values pulled from GIC's own tables as a hint.
 * POST — confirm: grade the named predictions against an observed value the
 *        admin supplies, write prediction_outcomes, mark them resolved.
 *
 * prediction_outcomes is service-role-write-only (migration 0008), so the
 * write uses the admin client — gated by the in-route super_admin check, the
 * same posture as the other admin service-role writes in this codebase.
 */

interface DuePrediction {
  id: number;
  commodity: string;
  region: string;
  branch: string;
  predicted_range_low: number | null;
  predicted_range_high: number | null;
  unit: string | null;
  resolution_metric: string | null;
  target_resolution_date: string;
  predicted_at: string;
  signal_source_table: string;
}

export async function GET() {
  const role = await getCurrentUserRole();
  if (!role || role.role !== "super_admin") {
    return NextResponse.json({ error: "Super admin only" }, { status: 403 });
  }

  const admin = getSupabaseAdminClient();
  const today = new Date().toISOString().slice(0, 10);

  const { data, error } = await admin
    .from("scenario_predictions")
    .select(
      "id, commodity, region, branch, predicted_range_low, predicted_range_high, unit, resolution_metric, target_resolution_date, predicted_at, signal_source_table"
    )
    .eq("status", "active")
    .is("resolution_signal", null)
    .lte("target_resolution_date", today)
    .order("target_resolution_date", { ascending: true })
    .order("commodity", { ascending: true });

  if (error) {
    console.error("[scenario-resolutions] query failed:", error);
    return NextResponse.json({ error: "Failed to load the confirm queue" }, { status: 500 });
  }

  const predictions = (data ?? []) as DuePrediction[];

  // Candidate observed values from GIC's own tables, keyed by commodity, as a
  // hint for the admin — never applied automatically. Latest retail NGN price
  // and latest FAOSTAT production figure per commodity in the queue.
  const commodities = [...new Set(predictions.map((p) => p.commodity))];
  const candidates: Record<string, { price?: string; production?: string }> = {};

  if (commodities.length > 0) {
    const [priceRes, prodRes] = await Promise.all([
      admin
        .from("commodity_price_observations")
        .select("commodity, value, unit, period_date")
        .in("commodity", commodities)
        .eq("price_type", "retail")
        .eq("currency", "NGN")
        .order("period_date", { ascending: false }),
      admin
        .from("production_conditions")
        .select("commodity, value, unit, year")
        .in("commodity", commodities)
        .eq("metric", "production_quantity")
        .order("year", { ascending: false }),
    ]);

    for (const r of priceRes.data ?? []) {
      if (!candidates[r.commodity]) candidates[r.commodity] = {};
      if (!candidates[r.commodity].price) {
        candidates[r.commodity].price = `${Number(r.value).toLocaleString()} ${r.unit} (retail, ${r.period_date})`;
      }
    }
    for (const r of prodRes.data ?? []) {
      if (!candidates[r.commodity]) candidates[r.commodity] = {};
      if (!candidates[r.commodity].production) {
        candidates[r.commodity].production = `${Number(r.value).toLocaleString()} ${r.unit} (${r.year})`;
      }
    }
  }

  return NextResponse.json({ predictions, candidates });
}

const ConfirmSchema = z.object({
  predictionIds: z.array(z.number().int().positive()).min(1).max(20),
  observedValue: z.number().finite(),
  observedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  observedNarrative: z.string().max(500).optional(),
});

export async function POST(request: NextRequest) {
  const role = await getCurrentUserRole();
  if (!role || role.role !== "super_admin") {
    return NextResponse.json({ error: "Super admin only" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = ConfirmSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Body must be { predictionIds: number[], observedValue: number, observedDate: YYYY-MM-DD }" },
      { status: 400 }
    );
  }
  const { predictionIds, observedValue, observedDate, observedNarrative } = parsed.data;

  const admin = getSupabaseAdminClient();

  // Re-read the predictions from the database rather than trusting the client:
  // only still-active rows with no machine target are eligible here.
  const { data: rows, error: readErr } = await admin
    .from("scenario_predictions")
    .select("id, predicted_range_low, predicted_range_high")
    .in("id", predictionIds)
    .eq("status", "active")
    .is("resolution_signal", null);

  if (readErr) {
    return NextResponse.json({ error: "Failed to load predictions" }, { status: 500 });
  }
  if (!rows || rows.length === 0) {
    return NextResponse.json({ error: "No matching active predictions to confirm" }, { status: 404 });
  }

  let resolved = 0;
  for (const row of rows) {
    const grade = gradePrediction(row.predicted_range_low, row.predicted_range_high, observedValue);
    const { error: outcomeErr } = await admin.from("prediction_outcomes").insert({
      prediction_id: row.id,
      observed_value: observedValue,
      observed_date: observedDate,
      observed_source: `manual:${role.email}`,
      observed_narrative:
        observedNarrative ?? (grade ? null : "Confirmed manually; branch carried no numeric range to grade."),
      within_range: grade ? grade.within_range : null,
      divergence_pct: grade ? grade.divergence_pct : null,
    });
    if (outcomeErr) {
      console.error(`[scenario-resolutions] outcome insert failed for ${row.id}:`, outcomeErr);
      continue;
    }
    const { error: statusErr } = await admin
      .from("scenario_predictions")
      .update({ status: "resolved" })
      .eq("id", row.id);
    if (!statusErr) resolved += 1;
  }

  await writeAuditLog({
    actorId: role.userId,
    action: "confirm_scenario_resolution",
    targetTable: "prediction_outcomes",
    targetId: predictionIds.join(","),
    outcome: resolved > 0 ? "success" : "failure",
    changedFields: { resolved, observedValue, observedDate },
  });

  return NextResponse.json({ resolved });
}
