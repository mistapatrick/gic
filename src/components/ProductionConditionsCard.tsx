"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight, Sparkles, Sprout } from "lucide-react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { isFeatureEnabled } from "@/lib/feature-flags";
import {
  CROP_CATEGORIES,
  getCropCategory,
  getCropEmoji,
} from "@/lib/domains/production-conditions/crop-emoji";

type ProductionMetric =
  | "production_quantity"
  | "yield"
  | "area_harvested"
  | "stocks"
  | "producing_animals_slaughtered";

interface ProductionRow {
  commodity: string;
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

// Generous enough to cover every published manual correction/backstop
// entry without needing a "latest per group" database view — the merge
// logic below narrows this down the same way the automated rows already
// are (latest year per commodity+metric wins).
const RECENT_MANUAL_ENTRIES_LIMIT = 200;

interface ProductionBrief {
  national_summary: string;
  standout_insights: string[];
}

interface CommodityCardData {
  commodity: string;
  value: number;
  unit: string;
  year: number;
}

/**
 * Public dashboard card for the production_conditions domain (FAOSTAT) —
 * REWORKED for the redesign round starting 2026-12-04 (see
 * claude/gic-phase-1-build-plan.md) into a lightweight, scannable LIST per
 * the user's confirmed "drill-down list + detail page" decision, matching
 * CommodityPricesCard.tsx's own rework. The full per-commodity breakdown
 * (all five metrics, plus the scenario entry point) moved to the dedicated
 * detail page (/production-conditions/[commodity], see
 * ProductionConditionDetailView.tsx).
 *
 * The AI synthesis panel stays here on the list (it's a national-level
 * summary across every tracked commodity, not a per-crop detail) and reads
 * directly via the anon browser client against the public "Public read
 * production conditions" RLS policy, same as before this rework — see
 * /api/production-conditions-brief for why this is a read-time, hourly-
 * cached synthesis.
 *
 * Hidden entirely (renders null) while feature_flags.production_conditions
 * is false.
 *
 * Merges in any published manual_data_entries row for this domain the same
 * way as before this rework — see ProductionConditionEntryForm.tsx.
 */
export function ProductionConditionsCard() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [rows, setRows] = useState<ProductionRow[]>([]);
  const [brief, setBrief] = useState<ProductionBrief | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Collapsed-by-default category sections (Task #110), carried over
  // unchanged by this rework.
  const [expandedCategories, setExpandedCategories] = useState<Set<string>>(
    () => new Set([CROP_CATEGORIES[0]])
  );

  function toggleCategory(category: string) {
    setExpandedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(category)) next.delete(category);
      else next.add(category);
      return next;
    });
  }

  useEffect(() => {
    let cancelled = false;

    async function load() {
      const flagOn = await isFeatureEnabled("production_conditions");
      if (cancelled) return;
      setEnabled(flagOn);
      if (!flagOn) return;

      try {
        const supabase = getSupabaseBrowserClient();
        const [automatedRes, manualRes] = await Promise.all([
          supabase
            .from("production_conditions")
            .select("commodity, metric, value, unit, year")
            .eq("metric", "production_quantity")
            .eq("region", "National")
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
          setError("Could not load production conditions data.");
          return;
        }

        const automated = (automatedRes.data as ProductionRow[]) ?? [];
        const manual: ProductionRow[] = ((manualRes.data as PublishedManualEntry[]) ?? [])
          .filter((entry) => entry.payload.region === "National" && entry.payload.metric === "production_quantity")
          .map((entry) => ({
            commodity: entry.payload.commodity,
            metric: entry.payload.metric,
            value: entry.payload.value,
            unit: entry.payload.unit,
            year: entry.payload.year,
          }));

        setRows([...automated, ...manual].sort((a, b) => b.year - a.year));
      } catch {
        if (!cancelled) setError("Could not load production conditions data.");
      }

      // The AI synthesis is a non-critical enhancement on top of the figures
      // above: a slow or failed fetch here never blocks or errors the
      // per-commodity list, it just leaves the synthesis panel showing its
      // "generating" placeholder.
      try {
        const res = await fetch("/api/production-conditions-brief");
        if (cancelled) return;
        if (res.ok) {
          setBrief((await res.json()) as ProductionBrief);
        }
      } catch {
        // Figures still render without a synthesis — nothing to surface here.
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, []);

  if (enabled === null || enabled === false) return null;

  // Keep only each commodity's most recent year for the headline figure.
  const latestByCommodity = new Map<string, ProductionRow>();
  for (const row of rows) {
    const existing = latestByCommodity.get(row.commodity);
    if (!existing || row.year > existing.year) latestByCommodity.set(row.commodity, row);
  }

  const cardList: CommodityCardData[] = Array.from(latestByCommodity.values())
    .map((row) => ({ commodity: row.commodity, value: row.value, unit: row.unit, year: row.year }))
    .sort((a, b) => b.value - a.value);

  const byCategory = new Map<string, CommodityCardData[]>();
  for (const card of cardList) {
    const category = getCropCategory(card.commodity);
    const list = byCategory.get(category) ?? [];
    list.push(card);
    byCategory.set(category, list);
  }

  return (
    <div className="rounded-xl border border-brand-grey-green bg-brand-white p-6 shadow-sm">
      <div className="flex items-center gap-2">
        <Sprout className="h-5 w-5 text-brand-teal" aria-hidden="true" />
        <h2 className="text-base font-semibold text-brand-teal-dark">Production conditions</h2>
      </div>
      <p className="mt-1 text-sm text-brand-muted">
        Tap a crop to see yield, area harvested, and a scenario briefing (source: FAOSTAT, plus
        any manually entered figures once published).
      </p>

      {error && <p className="mt-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      {!error && cardList.length === 0 ? (
        <p className="mt-4 text-sm text-brand-muted">No production data ingested yet.</p>
      ) : (
        !error && (
          <>
            {/* AI synthesis panel — unchanged by this rework. */}
            <section className="mt-4 rounded-xl border border-brand-grey-green bg-brand-mint-pale/40 p-4">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-brand-teal" aria-hidden="true" />
                <span className="text-xs font-bold uppercase tracking-wider text-brand-teal">
                  AI Production Synthesis
                </span>
              </div>
              <p className="mt-2 text-sm leading-relaxed text-brand-ink">
                {brief?.national_summary ?? "Generating the latest production synthesis…"}
              </p>
              {brief && brief.standout_insights.length > 0 && (
                <ul className="mt-3 flex flex-wrap gap-1.5">
                  {brief.standout_insights.map((insight, i) => (
                    <li
                      key={i}
                      className="rounded-full border border-brand-teal/30 bg-brand-white px-2.5 py-1 text-[11px] font-medium text-brand-ink-soft"
                    >
                      {insight}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {CROP_CATEGORIES.map((category) => {
              const items = byCategory.get(category);
              if (!items || items.length === 0) return null;
              const expanded = expandedCategories.has(category);
              return (
                <section key={category} className="mt-5">
                  <button
                    type="button"
                    onClick={() => toggleCategory(category)}
                    aria-expanded={expanded}
                    className="flex w-full items-center justify-between gap-2 py-1 text-left"
                  >
                    <h3 className="text-[11px] font-bold uppercase tracking-wider text-brand-muted">
                      {category}{" "}
                      <span className="font-medium normal-case text-brand-ink-soft">
                        ({items.length})
                      </span>
                    </h3>
                    <ChevronDown
                      className={`h-3.5 w-3.5 shrink-0 text-brand-muted transition-transform ${
                        expanded ? "rotate-180" : ""
                      }`}
                      aria-hidden="true"
                    />
                  </button>
                  <ul className={`mt-1 divide-y divide-brand-grey-green/40 ${expanded ? "" : "hidden print:block"}`}>
                    {items.map((card) => (
                      <ProductionConditionListRow key={card.commodity} card={card} />
                    ))}
                  </ul>
                </section>
              );
            })}
          </>
        )
      )}
    </div>
  );
}

/**
 * One tappable row per commodity — the "list" half of the drill-down
 * architecture, matching CommodityPricesCard.tsx's CommodityPriceListRow.
 * Shows just the headline production figure; yield, area harvested,
 * stocks/slaughtered counts, and the scenario briefing link all live on
 * the detail page this row links to.
 */
function ProductionConditionListRow({ card }: { card: CommodityCardData }) {
  return (
    <li>
      <Link
        href={`/production-conditions/${encodeURIComponent(card.commodity)}`}
        className="flex items-center justify-between gap-2 py-2.5 hover:bg-brand-mint-pale/40"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="text-lg shrink-0" aria-hidden="true">
            {getCropEmoji(card.commodity)}
          </span>
          <span className="truncate text-sm font-medium text-brand-ink">{card.commodity}</span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <span className="text-xs font-semibold text-brand-teal-dark">
            {card.value.toLocaleString()} {card.unit}
          </span>
          <span className="text-[11px] text-brand-ink-soft">{card.year}</span>
          <ChevronRight className="h-4 w-4 text-brand-muted" aria-hidden="true" />
        </span>
      </Link>
    </li>
  );
}
