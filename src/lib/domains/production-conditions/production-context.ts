import type { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { buildCompactProductionTelemetry, type ProductionBriefRow } from "./brief-logic";

/**
 * Recent production-conditions context for scenario generation FROM a
 * domain other than production_conditions itself (currently: commodity-
 * prices' scenario route) — the production-conditions equivalent of
 * weather/national-weather-context.ts and
 * commodity-prices/price-context.ts, added 2026-12-04 per the user's
 * explicit request that scenario generation be grounded in "Production
 * (current & historical)" alongside whichever domain's own data triggered
 * the scenario.
 *
 * Deliberately fetches full available history with no date window, matching
 * production_conditions' OWN scenario route and brief-logic.ts's
 * buildCompactProductionTelemetry() (see that file's 2026-11-28 fix
 * comment) — this is annual FAOSTAT data, not a daily/weekly series, so
 * "recent" and "historical" are the same full-history query here.
 */

interface ProductionManualEntry {
  payload: ProductionBriefRow & { region: string };
}

/**
 * Pure aggregation over already-fetched rows — the part worth unit testing
 * directly (see fetchRecentProductionContext for the Supabase-calling
 * wrapper).
 */
export function summarizeProductionContext(
  rows: ProductionBriefRow[],
  commodity: string
): string {
  if (rows.length === 0) {
    return `No recorded production-conditions data for ${commodity}.`;
  }
  return (
    `Recent production-conditions history for ${commodity} (National):\n` +
    buildCompactProductionTelemetry(rows)
  );
}

export async function fetchRecentProductionContext(
  supabase: ReturnType<typeof getSupabaseBrowserClient>,
  commodity: string
): Promise<string> {
  const [automatedRes, manualRes] = await Promise.all([
    supabase
      .from("production_conditions")
      .select("id, commodity, metric, value, unit, year")
      .eq("region", "National")
      .eq("commodity", commodity)
      .order("year", { ascending: false }),
    supabase
      .from("manual_data_entries")
      .select("payload")
      .eq("domain", "production_conditions")
      .eq("status", "published"),
  ]);

  if (automatedRes.error || manualRes.error) {
    return `Recent production context for ${commodity} could not be loaded for this scenario.`;
  }

  const automated = (automatedRes.data as ProductionBriefRow[]) ?? [];
  const manual: ProductionBriefRow[] = (
    (manualRes.data as ProductionManualEntry[]) ?? []
  )
    .filter(
      (entry) => entry.payload.region === "National" && entry.payload.commodity === commodity
    )
    .map((entry) => entry.payload);

  return summarizeProductionContext([...automated, ...manual], commodity);
}
