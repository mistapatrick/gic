import { z } from "zod";
import type { ProductionMetric } from "@/lib/domains/production-conditions/ingest-logic";

/**
 * AI synthesis for the production_conditions public card — same pattern as
 * the weather domain's national_summary (see src/app/api/ingest/route.ts
 * and src/components/AgentBriefPanel.tsx), adapted to a domain that updates
 * by occasional FAOSTAT backfill/bulk-upload rather than a nightly cron.
 *
 * Deliberately a *read-time* synthesis (built in the API route each time
 * it's requested, not stored in the database at ingestion time): unlike
 * weather, there is no single "ingestion run" moment to hang generation off
 * — data arrives from three different entry points (the weekly
 * production-conditions cron, the production-conditions-bulk cron, and the
 * super-admin manual CSV upload panel) and could change from any of them.
 * The API route bounds the resulting Gemini usage with
 * `export const revalidate`, not by moving generation into each ingestion
 * path.
 */
export const ProductionBriefSchema = z.object({
  national_summary: z
    .string()
    .describe(
      "Concise 2-3 sentence factual synthesis of Nigeria's most recent tracked-commodity " +
        "production figures (FAOSTAT). State which commodities lead in volume and note any " +
        "year-over-year change ONLY for a commodity where at least two years of production " +
        "data are given below — otherwise describe its latest level only. No speculation " +
        "about future seasons or prices."
    ),
  standout_insights: z
    .array(z.string())
    .max(4)
    .describe(
      "0-4 short, punchy one-sentence highlights, each about a single commodity (e.g. a " +
        "notable production level, a year-over-year change where the data supports one, or a " +
        "high yield-per-hectare figure). Grounded only in the figures given below."
    ),
});

export type ProductionBrief = z.infer<typeof ProductionBriefSchema>;

export interface ProductionBriefRow {
  commodity: string;
  metric: ProductionMetric;
  value: number;
  unit: string;
  year: number;
}

const METRIC_LABEL: Record<ProductionMetric, string> = {
  production_quantity: "production",
  yield: "yield",
  area_harvested: "area harvested",
  stocks: "stocks",
  producing_animals_slaughtered: "producing animals/slaughtered",
};

// Defensive upper bound only — NOT a design truncation. GIC's own FAOSTAT
// backfill spans 2000 to date (at most ~26 points per metric), so this cap
// exists purely so a single malformed/duplicate-heavy upload can't blow up
// the prompt; real data should never come close to hitting it.
//
// FIXED 2026-11-28: this used to be a hard `.slice(0, 2)` — latest two
// years only, regardless of how much history the database actually held.
// That is exactly why the AI synthesis and every scenario generated from
// this telemetry only ever cited the most recent year against the one
// before it (e.g. "2024 production... compared to 2023 figures"), even
// after the user's full 2000-2026 FAOSTAT backfill was loaded — per the
// user's 2026-11-28 report that the AI agent should "analyse the entire
// historical data," not just the latest year or two.
const MAX_YEARS_PER_METRIC = 60;

/**
 * Groups rows by commodity, then by metric, sorting each metric's years
 * newest-first and including the full available history per metric (see
 * MAX_YEARS_PER_METRIC above for why there's still a defensive cap). Pure
 * and order-independent on input.
 */
export function buildCompactProductionTelemetry(rows: ProductionBriefRow[]): string {
  const byCommodity = new Map<string, ProductionBriefRow[]>();
  for (const row of rows) {
    const list = byCommodity.get(row.commodity) ?? [];
    list.push(row);
    byCommodity.set(row.commodity, list);
  }

  const lines: string[] = [];
  for (const [commodity, commodityRows] of byCommodity) {
    const byMetric = new Map<ProductionMetric, ProductionBriefRow[]>();
    for (const row of commodityRows) {
      const list = byMetric.get(row.metric) ?? [];
      list.push(row);
      byMetric.set(row.metric, list);
    }

    const parts: string[] = [];
    for (const [metric, metricRows] of byMetric) {
      const sorted = [...metricRows].sort((a, b) => b.year - a.year).slice(0, MAX_YEARS_PER_METRIC);
      const figs = sorted.map((r) => `${r.value.toLocaleString()} ${r.unit} (${r.year})`).join(", ");
      parts.push(`${METRIC_LABEL[metric]} ${figs}`);
    }

    lines.push(`${commodity}: ${parts.join("; ")}`);
  }

  return lines.join("\n");
}

export function buildProductionBriefPrompt(compactTelemetry: string): string {
  return (
    "You are an agricultural data analyst for Growthly Intelligence Centre, a Nigeria-focused " +
    "agricultural data product. Below are the FAOSTAT-sourced national production figures for " +
    "Nigeria's tracked commodities (each line: commodity, then its full available year-by-year " +
    "history of production/yield/area-harvested figures, newest first).\n\n" +
    `${compactTelemetry}\n\n` +
    "Write the synthesis and standout insights described in the schema. Use the full history " +
    "given above (not just the latest year) wherever it supports a meaningful multi-year or " +
    "long-run trend observation — never invent a year, a figure, or a trend the data doesn't " +
    "support."
  );
}
