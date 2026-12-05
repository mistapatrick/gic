import { SCENARIO_BRANCHES, type ScenarioBranch } from "./scenario-logic";

/**
 * Groups raw scenario_predictions rows into per-generation "batches" for the
 * per-crop briefing-card page (Task #107), added 2026-12-04 per the user's
 * explicit request that clicking a crop under Stats or Pricing "opens as
 * briefing card on a new page... with date as when the scenario was
 * generated" and that scenarios "not be static" — i.e. every generation is
 * a dated, retained snapshot, with the full history visible on the same
 * page so the reader can see how the picture evolved rather than only ever
 * seeing the latest call.
 *
 * Deliberately domain-agnostic, alongside scenario-logic.ts itself rather
 * than under src/lib/domains/<domain>/ — a briefing page is keyed by
 * commodity alone and reads scenario_predictions rows written by EITHER
 * scenario route.
 */

/** One row of the scenario_predictions table — a single branch of a single
 * generated scenario set. Extends the Zod-inferred ScenarioBranch shape
 * (branch/narrative/predicted_range_low/high/unit/confidence_label/
 * force_majeure_caveat already match the DB columns 1:1 — see
 * scenario-logic.ts's own schema) with the DB-only columns migration 0008
 * added on top. */
export interface ScenarioPredictionRow extends ScenarioBranch {
  id: number;
  signal_source_table: string;
  region: string;
  predicted_at: string; // ISO timestamptz
  target_resolution_date: string; // ISO date
  resolution_metric: string;
  status: string;
}

export interface ScenarioBatch {
  predictedAt: string;
  signalSourceTable: string;
  region: string;
  resolutionMetric: string;
  targetResolutionDate: string;
  /** Always the four SCENARIO_BRANCHES tiers, in conservative-to-bullish
   * order — unless a batch was written before migration 0013 (the old
   * 3-branch do_nothing/act_a/act_b pilot), in which case it holds
   * whatever branches that batch actually has. */
  branches: ScenarioPredictionRow[];
}

/**
 * Groups rows sharing one generation event into a batch. Rows from the
 * same POST to either scenario route (commodity-prices or
 * production-conditions, under src/app/api/scenarios/) share an identical
 * predicted_at: both routes insert all of a set's branches in a single
 * multi-row INSERT (`admin.from("scenario_predictions").insert(branches.map(...))`),
 * and predicted_at's `default now()` is evaluated once per SQL statement —
 * so every row from one INSERT gets the same timestamp. No dedicated
 * batch-id column exists (migration 0008 never added one), so this is the
 * grouping key rather than a stored identifier.
 *
 * Grouped on (predicted_at, signal_source_table, region), not predicted_at
 * alone: one commodity can have a production_conditions batch (region
 * always "National") AND one or more commodity_prices batches (one per
 * priceType/unit/currency/region group a user generated a scenario for),
 * and these must never collapse into one confused "batch" even if two
 * happened to be generated in the same second.
 */
export function groupIntoBatches(rows: ScenarioPredictionRow[]): ScenarioBatch[] {
  const byKey = new Map<string, ScenarioPredictionRow[]>();
  for (const row of rows) {
    const key = [row.predicted_at, row.signal_source_table, row.region].join("::");
    const list = byKey.get(key) ?? [];
    list.push(row);
    byKey.set(key, list);
  }

  const batches: ScenarioBatch[] = [];
  for (const batchRows of byKey.values()) {
    const sorted = [...batchRows].sort(
      (a, b) => SCENARIO_BRANCHES.indexOf(a.branch) - SCENARIO_BRANCHES.indexOf(b.branch)
    );
    const first = sorted[0];
    batches.push({
      predictedAt: first.predicted_at,
      signalSourceTable: first.signal_source_table,
      region: first.region,
      resolutionMetric: first.resolution_metric,
      targetResolutionDate: first.target_resolution_date,
      branches: sorted,
    });
  }

  // Newest generation first — the whole point of the page is "here's the
  // current picture, and here's how it's evolved."
  return batches.sort((a, b) => (a.predictedAt < b.predictedAt ? 1 : a.predictedAt > b.predictedAt ? -1 : 0));
}

// Friendlier reader-facing labels for the two signal sources that exist
// today than a naive title-case of the raw table name would give (e.g.
// "commodity_price_observations" -> "Commodity Price Observations" reads
// like a database table, not a sentence about where a scenario came from).
const SIGNAL_SOURCE_LABEL: Record<string, string> = {
  production_conditions: "Production conditions",
  commodity_price_observations: "Commodity prices",
  // Added for the redesign round starting 2026-12-04's unified scenario
  // route (see claude/gic-phase-1-build-plan.md) — historical rows under
  // the two labels above keep showing correctly; this is additive only.
  commodity_overview: "Production & pricing overview",
};

/** Human-readable label for a batch's signal_source_table. Falls back to a
 * title-cased rendering of the raw table name for any future signal source
 * not yet in SIGNAL_SOURCE_LABEL, rather than silently showing nothing. */
export function describeSignalSource(signalSourceTable: string): string {
  if (signalSourceTable in SIGNAL_SOURCE_LABEL) {
    return SIGNAL_SOURCE_LABEL[signalSourceTable];
  }
  return signalSourceTable
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}
