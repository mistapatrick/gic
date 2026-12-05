"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Sparkles } from "lucide-react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { getCropEmoji } from "@/lib/domains/production-conditions/crop-emoji";
import type { ProductionMetric } from "@/lib/domains/production-conditions/ingest-logic";

interface ProductionRow {
  metric: ProductionMetric;
  value: number;
  unit: string;
  year: number;
}

interface PublishedManualEntry {
  payload: {
    commodity: string;
    metric: ProductionMetric;
    value: number;
    unit: string;
    year: number;
    region: string;
  };
}

const RECENT_MANUAL_ENTRIES_LIMIT = 200;

// Same reader-facing labels as brief-logic.ts's own (private) METRIC_LABEL
// — kept as a small local copy here rather than exporting that one, since
// this is the only other place in the codebase that needs it.
const METRIC_LABEL: Record<ProductionMetric, string> = {
  production_quantity: "Production",
  yield: "Yield",
  area_harvested: "Area harvested",
  stocks: "Stocks",
  producing_animals_slaughtered: "Producing animals / slaughtered",
};

const METRIC_ORDER: ProductionMetric[] = [
  "production_quantity",
  "yield",
  "area_harvested",
  "stocks",
  "producing_animals_slaughtered",
];

/**
 * Detail page for one commodity under /production-conditions/[commodity] —
 * the "detail" half of the drill-down architecture
 * ProductionConditionsCard.tsx's list row links to (see that file's own
 * comment). Shows every tracked metric's full year-by-year history for this
 * one crop (production, yield, area harvested, stocks,
 * producing-animals/slaughtered — whichever this commodity actually has
 * data for) and links out to the per-crop briefing page for the
 * AI-generated business scenario, rather than duplicating scenario
 * generation here — see CommodityPriceDetailView.tsx's own comment for why.
 */
export function ProductionConditionDetailView({ commodity }: { commodity: string }) {
  const [rows, setRows] = useState<ProductionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const supabase = getSupabaseBrowserClient();
        const [automatedRes, manualRes] = await Promise.all([
          supabase
            .from("production_conditions")
            .select("metric, value, unit, year")
            .eq("region", "National")
            .eq("commodity", commodity)
            .order("year", { ascending: false }),
          supabase
            .from("manual_data_entries")
            .select("payload")
            .eq("domain", "production_conditions")
            .eq("status", "published")
            .limit(RECENT_MANUAL_ENTRIES_LIMIT),
        ]);

        if (cancelled) return;
        if (automatedRes.error || manualRes.error) {
          setError("Could not load this crop's production data.");
          return;
        }

        const automated = (automatedRes.data as ProductionRow[]) ?? [];
        const manual: ProductionRow[] = ((manualRes.data as PublishedManualEntry[]) ?? [])
          .filter((entry) => entry.payload.region === "National" && entry.payload.commodity === commodity)
          .map((entry) => ({
            metric: entry.payload.metric,
            value: entry.payload.value,
            unit: entry.payload.unit,
            year: entry.payload.year,
          }));

        setRows([...automated, ...manual].sort((a, b) => b.year - a.year));
      } catch {
        if (!cancelled) setError("Could not load this crop's production data.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [commodity]);

  if (loading) {
    return <p className="text-sm text-brand-muted">Loading {commodity}…</p>;
  }

  if (error) {
    return <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>;
  }

  if (rows.length === 0) {
    return <p className="text-sm text-brand-muted">No production data for {commodity} yet.</p>;
  }

  const byMetric = new Map<ProductionMetric, ProductionRow[]>();
  for (const row of rows) {
    const list = byMetric.get(row.metric) ?? [];
    list.push(row);
    byMetric.set(row.metric, list);
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2">
        <span className="text-2xl" aria-hidden="true">
          {getCropEmoji(commodity)}
        </span>
        <h1 className="text-xl font-semibold text-brand-ink">{commodity}</h1>
      </div>

      {METRIC_ORDER.map((metric) => {
        const metricRows = byMetric.get(metric);
        if (!metricRows || metricRows.length === 0) return null;
        const latest = metricRows[0];
        return (
          <div key={metric} className="rounded-xl border border-brand-grey-green bg-brand-white p-5 shadow-sm">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="text-sm font-semibold text-brand-teal-dark">{METRIC_LABEL[metric]}</h2>
              <span className="text-lg font-bold text-brand-ink">
                {latest.value.toLocaleString()} {latest.unit}
                <span className="ml-1 text-xs font-medium text-brand-muted">({latest.year})</span>
              </span>
            </div>
            {metricRows.length > 1 && (
              <ul className="mt-3 divide-y divide-brand-grey-green/40">
                {metricRows.slice(1, 11).map((row) => (
                  <li key={row.year} className="flex items-center justify-between gap-2 py-1.5 text-sm">
                    <span className="text-brand-ink-soft">{row.year}</span>
                    <span className="text-brand-ink">
                      {row.value.toLocaleString()} {row.unit}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}

      <Link
        href={`/briefing/${encodeURIComponent(commodity)}?generate=1`}
        className="flex items-center justify-center gap-2 rounded-xl border border-brand-teal bg-brand-mint-pale/40 px-4 py-3 text-sm font-semibold text-brand-teal-dark hover:bg-brand-mint-pale"
      >
        <Sparkles className="h-4 w-4" aria-hidden="true" />
        Model business scenarios for {commodity}
        <ArrowRight className="h-4 w-4" aria-hidden="true" />
      </Link>
    </div>
  );
}
