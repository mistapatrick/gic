import type { getSupabaseBrowserClient } from "@/lib/supabase/client";
import {
  buildCompactPriceTelemetry,
  normalizeManualCommodityEntry,
  type NormalizedPriceObservation,
  type PriceType,
} from "./price-types";
import type { CommodityPriceEntryPayload } from "./entry-schema";

/**
 * Recent commodity-price context for scenario generation FROM a domain
 * other than commodity_prices itself (currently: production_conditions'
 * scenario route) — the commodity-prices equivalent of
 * weather/national-weather-context.ts, added 2026-12-04 per the user's
 * explicit request that scenario generation be grounded in "pricing
 * (current & historical)" alongside whichever domain's own data triggered
 * the scenario, not just that one domain's own telemetry.
 *
 * Deliberately broader than the single (priceType, unit, currency, region)
 * group commodity-prices' OWN scenario route models against (see that
 * route's own comment on why it scopes that tightly) — this is supporting
 * context for a scenario generated from a DIFFERENT domain's primary
 * signal, so every price observation this commodity has across sources and
 * regions is worth surfacing, not just the one group a caller would have
 * had to guess at.
 *
 * Rolls regions up together (mirroring national-weather-context.ts's own
 * national rollup) but keeps each priceType in its own section — retail,
 * wholesale, exchange_spot and farmgate are structurally different
 * measurements (see price-types.ts's priceTypeForSource comment) and must
 * never be blended into one undifferentiated list the way regions safely
 * can be.
 */

const DEFAULT_WINDOW_DAYS = 365;
// Defensive upper bound on the raw DB fetch only (not a design truncation —
// buildCompactPriceTelemetry's own MAX_PERIODS_PER_SOURCE already keeps the
// final prompt text short per source within each priceType section below).
// A full year of observations across every region/source for one commodity
// should never come close to this.
const MAX_ROWS = 600;

interface ObservationRow {
  commodity: string;
  source: string;
  price_type: string;
  value: number;
  unit: string;
  currency: string;
  period_date: string;
  region: string;
  raw_item_label: string | null;
}

/**
 * Pure aggregation over already-fetched observations — the part worth unit
 * testing directly (see fetchRecentCommodityPriceContext for the
 * Supabase-calling wrapper).
 */
export function summarizeCommodityPriceContext(
  observations: NormalizedPriceObservation[],
  commodity: string
): string {
  if (observations.length === 0) {
    return `No recorded price observations for ${commodity} in the recent window.`;
  }

  const byPriceType = new Map<PriceType, NormalizedPriceObservation[]>();
  for (const obs of observations) {
    const list = byPriceType.get(obs.priceType) ?? [];
    list.push(obs);
    byPriceType.set(obs.priceType, list);
  }

  const sections: string[] = [];
  for (const [priceType, obsForType] of byPriceType) {
    sections.push(
      `${priceType} price, all regions/sources:\n${buildCompactPriceTelemetry(obsForType)}`
    );
  }

  return `Recent price observations for ${commodity}:\n${sections.join("\n\n")}`;
}

export async function fetchRecentCommodityPriceContext(
  supabase: ReturnType<typeof getSupabaseBrowserClient>,
  commodity: string,
  now: Date,
  windowDays: number = DEFAULT_WINDOW_DAYS
): Promise<string> {
  const since = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000);
  const sinceDate = since.toISOString().slice(0, 10);

  const [observationsRes, manualRes] = await Promise.all([
    supabase
      .from("commodity_price_observations")
      .select(
        "commodity, source, price_type, value, unit, currency, period_date, region, raw_item_label"
      )
      .eq("commodity", commodity)
      .gte("period_date", sinceDate)
      .order("period_date", { ascending: false })
      .limit(MAX_ROWS),
    supabase
      .from("manual_data_entries")
      .select("entry_date, payload, source_note")
      .eq("domain", "commodity_prices")
      .eq("status", "published"),
  ]);

  if (observationsRes.error || manualRes.error) {
    return `Recent price context for ${commodity} could not be loaded for this scenario.`;
  }

  const automated: NormalizedPriceObservation[] = (
    (observationsRes.data as ObservationRow[]) ?? []
  ).map((row) => ({
    commodity: row.commodity,
    source: row.source,
    priceType: row.price_type as PriceType,
    value: row.value,
    unit: row.unit,
    currency: row.currency,
    periodDate: row.period_date,
    region: row.region,
    rawItemLabel: row.raw_item_label,
  }));

  const manual: NormalizedPriceObservation[] = (
    (manualRes.data as Array<{
      entry_date: string;
      payload: CommodityPriceEntryPayload;
      source_note: string | null;
    }>) ?? []
  )
    .map((entry) =>
      normalizeManualCommodityEntry({
        entryDate: entry.entry_date,
        payload: entry.payload,
        sourceNote: entry.source_note,
      })
    )
    .filter((obs) => obs.commodity === commodity);

  return summarizeCommodityPriceContext([...automated, ...manual], commodity);
}
