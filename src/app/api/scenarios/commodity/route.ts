import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { checkRateLimit, getClientKey } from "@/lib/rate-limit";
import { generateScenario } from "@/lib/scenarios/generate-scenario";
import type { AgricultureType, ScenarioGenerationInput } from "@/lib/scenarios/scenario-logic";
import { getCommodityOverviewResolutionHorizon } from "@/lib/scenarios/resolution-horizon";
import { fetchWebResearchContext } from "@/lib/scenarios/web-research-context";
import {
  buildCompactProductionTelemetry,
  type ProductionBriefRow,
} from "@/lib/domains/production-conditions/brief-logic";
import {
  buildCompactPriceTelemetry,
  normalizeManualCommodityEntry,
  type NormalizedPriceObservation,
  type PriceType,
} from "@/lib/domains/commodity-prices/price-types";
import type { CommodityPriceEntryPayload } from "@/lib/domains/commodity-prices/entry-schema";
import { getCropCategory } from "@/lib/domains/production-conditions/crop-emoji";
import {
  getNigeriaSeasonCalendarNote,
  getCommoditySeasonCalendarContext,
} from "@/lib/domains/crop-calendar/season-context";
import { fetchRecentNationalWeatherContext } from "@/lib/domains/weather/national-weather-context";

/**
 * Unified commodity-scenario route (redesign round starting 2026-12-04 —
 * see claude/gic-phase-1-build-plan.md and migration
 * 0014_unified_commodity_scenario_flag.sql). Replaces the two per-domain
 * "model scenarios" actions (/api/scenarios/production-conditions and
 * /api/scenarios/commodity-prices, both still present and still reachable
 * from their own list cards' old inline flow) with a single generation
 * action keyed on commodity alone — reachable identically from the Produce
 * Stats detail page, the Produce Prices detail page, and the per-crop
 * briefing page's "Generate new scenario" button (BriefingView.tsx), which
 * already POSTs here.
 *
 * Unlike either per-domain route, this one treats BOTH production_conditions
 * AND commodity_price_observations as primary telemetry (not one as primary
 * and the other as supporting context) — the whole point of unifying is one
 * combined, crop-level picture rather than two scenarios that can quietly
 * disagree with each other. Writes signal_source_table='commodity_overview'
 * (see briefing-logic.ts's SIGNAL_SOURCE_LABEL) so these rows are visually
 * distinct from the two legacy per-domain batches on the briefing page.
 *
 * signal_source_id is left null: unlike either per-domain route (which
 * points at that domain's own most-recent row), a combined scenario has no
 * single source row to point at, and the column is nullable for exactly
 * this reason (see migration 0008's own comment on signal_source_id).
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const RATE_LIMIT = { limit: 5, windowMs: 10 * 60_000 };

// The canonical unit this route's scenarios are graded against (migration
// 0015). The *_PROMPT form is the human-readable instruction handed to the
// model so it denominates every predicted range in this exact unit; the
// *_CANONICAL form is what's stored in scenario_predictions.resolution_unit
// and compared (via normalizeUnit) against the observed price row's own unit
// by the resolution job. Both describe the same quantity: retail NGN per kg.
const COMMODITY_OVERVIEW_RESOLUTION_UNIT_PROMPT = "Nigerian naira per kilogram (NGN/kg), retail";
const COMMODITY_OVERVIEW_RESOLUTION_UNIT_CANONICAL = "NGN/kg";

const RequestSchema = z.object({
  commodity: z.string().min(1).max(200),
});

interface ProductionRow {
  commodity: string;
  metric: ProductionBriefRow["metric"];
  value: number;
  unit: string;
  year: number;
}

interface PublishedProductionManualEntry {
  payload: ProductionRow & { region: string };
}

interface PriceObservationRow {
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

interface PublishedPriceManualEntry {
  entry_date: string;
  payload: CommodityPriceEntryPayload;
  source_note: string | null;
}

export async function POST(req: NextRequest) {
  const clientKey = getClientKey(req);
  const rl = checkRateLimit(`scenarios:commodity:${clientKey}`, RATE_LIMIT);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many scenario requests. Please slow down." },
      {
        status: 429,
        headers: { "Retry-After": Math.ceil((rl.resetAt - Date.now()) / 1000).toString() },
      }
    );
  }

  const enabled = await isFeatureEnabled("commodity_scenarios");
  if (!enabled) {
    return NextResponse.json({ error: "Business scenarios are not enabled." }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = RequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request", issues: parsed.error.issues.map((i) => i.message) },
      { status: 400 }
    );
  }
  const { commodity } = parsed.data;

  const supabase = getSupabaseBrowserClient();

  const [productionAutomatedRes, productionManualRes, priceAutomatedRes, priceManualRes] =
    await Promise.all([
      supabase
        .from("production_conditions")
        .select("commodity, metric, value, unit, year")
        .eq("region", "National")
        .eq("commodity", commodity)
        .order("year", { ascending: false }),
      supabase
        .from("manual_data_entries")
        .select("payload")
        .eq("domain", "production_conditions")
        .eq("status", "published"),
      supabase
        .from("commodity_price_observations")
        .select("commodity, source, price_type, value, unit, currency, period_date, region, raw_item_label")
        .eq("commodity", commodity)
        .order("period_date", { ascending: false })
        .limit(200),
      supabase
        .from("manual_data_entries")
        .select("entry_date, payload, source_note")
        .eq("domain", "commodity_prices")
        .eq("status", "published"),
    ]);

  if (
    productionAutomatedRes.error ||
    productionManualRes.error ||
    priceAutomatedRes.error ||
    priceManualRes.error
  ) {
    console.error(
      "[scenarios/commodity] query failed:",
      productionAutomatedRes.error ?? productionManualRes.error ?? priceAutomatedRes.error ?? priceManualRes.error
    );
    return NextResponse.json({ error: `Could not load data for "${commodity}".` }, { status: 500 });
  }

  const productionAutomated = (productionAutomatedRes.data as ProductionRow[]) ?? [];
  const productionManual: ProductionRow[] = ((productionManualRes.data as PublishedProductionManualEntry[]) ?? [])
    .filter((entry) => entry.payload.region === "National" && entry.payload.commodity === commodity)
    .map((entry) => ({
      commodity: entry.payload.commodity,
      metric: entry.payload.metric,
      value: entry.payload.value,
      unit: entry.payload.unit,
      year: entry.payload.year,
    }));
  const productionRows: ProductionBriefRow[] = [...productionAutomated, ...productionManual];

  const priceAutomated = (priceAutomatedRes.data as PriceObservationRow[]) ?? [];
  const priceManual: NormalizedPriceObservation[] = ((priceManualRes.data as PublishedPriceManualEntry[]) ?? [])
    .map((entry) =>
      normalizeManualCommodityEntry({
        entryDate: entry.entry_date,
        payload: entry.payload,
        sourceNote: entry.source_note,
      })
    )
    .filter((obs) => obs.commodity === commodity);
  const priceAutomatedNormalized: NormalizedPriceObservation[] = priceAutomated.map((row) => ({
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
  const priceObservations = [...priceAutomatedNormalized, ...priceManual];

  if (productionRows.length === 0 && priceObservations.length === 0) {
    return NextResponse.json(
      { error: `No production or price data for "${commodity}" yet — nothing to model scenarios from.` },
      { status: 404 }
    );
  }

  const productionTelemetry =
    productionRows.length > 0
      ? `Production conditions (FAOSTAT):\n${buildCompactProductionTelemetry(productionRows)}`
      : "Production conditions (FAOSTAT): no data yet for this crop.";
  const priceTelemetry =
    priceObservations.length > 0
      ? `Commodity prices:\n${buildCompactPriceTelemetry(priceObservations)}`
      : "Commodity prices: no data yet for this crop.";
  const compactTelemetry = `${productionTelemetry}\n\n${priceTelemetry}`;

  const now = new Date();
  const horizon = getCommodityOverviewResolutionHorizon(now);
  const seasonalContext = `${getNigeriaSeasonCalendarNote(now)}\n${getCommoditySeasonCalendarContext(commodity)}`;
  const agricultureType: AgricultureType =
    getCropCategory(commodity) === "Livestock products" ? "livestock" : "crop";

  const [weatherContext, webResearchContext] = await Promise.all([
    fetchRecentNationalWeatherContext(supabase, now),
    fetchWebResearchContext(commodity, agricultureType),
  ]);

  const input: ScenarioGenerationInput = {
    domain: "commodity_overview",
    commodity,
    agricultureType,
    region: "National",
    compactTelemetry,
    resolutionHorizonDescription: horizon.description,
    resolutionUnit: COMMODITY_OVERVIEW_RESOLUTION_UNIT_PROMPT,
    seasonalContext,
    weatherContext,
    webResearchContext,
  };

  let scenario;
  try {
    scenario = await generateScenario(input);
  } catch (err) {
    console.error("[scenarios/commodity] AI generation failed:", err);
    return NextResponse.json(
      { error: "Scenario modeling is temporarily unavailable. Please try again shortly." },
      { status: 502 }
    );
  }

  const admin = getSupabaseAdminClient();
  const { error: insertError } = await admin.from("scenario_predictions").insert(
    scenario.branches.map((branch) => ({
      signal_source_table: "commodity_overview",
      signal_source_id: null,
      commodity,
      region: "National",
      agriculture_type: agricultureType,
      branch: branch.branch,
      narrative: branch.narrative,
      predicted_range_low: branch.predicted_range_low,
      predicted_range_high: branch.predicted_range_high,
      unit: branch.unit,
      confidence_label: branch.confidence_label,
      force_majeure_caveat: branch.force_majeure_caveat,
      target_resolution_date: horizon.targetResolutionDate,
      resolution_metric: `Combined production & price outlook for ${commodity}, National, ${horizon.description}`,
      // Machine-resolvable target (migration 0015): this fused outlook's
      // horizon is pegged to the next price print (see
      // getCommodityOverviewResolutionHorizon), so price is the signal the
      // resolution job grades it against, in the canonical NGN/kg retail unit
      // the prompt denominated the range in.
      resolution_signal: "price",
      resolution_unit: COMMODITY_OVERVIEW_RESOLUTION_UNIT_CANONICAL,
    }))
  );

  if (insertError) {
    console.error("[scenarios/commodity] persisting scenario_predictions failed:", insertError);
    return NextResponse.json(
      { error: "Scenario was generated but could not be recorded. Please try again." },
      { status: 500 }
    );
  }

  return NextResponse.json(scenario);
}
