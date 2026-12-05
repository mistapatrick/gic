"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight } from "lucide-react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { isFeatureEnabled } from "@/lib/feature-flags";
import {
  reconcileCommodityPrices,
  normalizeManualCommodityEntry,
  groupReconciledByCommodity,
  type NormalizedPriceObservation,
  type CommodityPriceCardData,
} from "@/lib/domains/commodity-prices/price-types";
import type { CommodityPriceEntryPayload } from "@/lib/domains/commodity-prices/entry-schema";
import {
  getCropEmoji,
  getCropCategory,
  CROP_CATEGORIES,
} from "@/lib/domains/production-conditions/crop-emoji";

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

interface PublishedManualEntry {
  entry_date: string;
  payload: CommodityPriceEntryPayload;
  source_note: string | null;
}

// Generous enough to cover the latest period for every (commodity, source)
// combination this domain tracks (15+ commodities x up to 2 automated
// sources), without needing a "latest per group" database view —
// reconcileCommodityPrices itself narrows this down to one observation per
// source per group.
const RECENT_OBSERVATIONS_LIMIT = 500;
const RECENT_MANUAL_ENTRIES_LIMIT = 100;

/**
 * Public dashboard card for commodity_prices — REWORKED for the redesign
 * round starting 2026-12-04 (see claude/gic-phase-1-build-plan.md) into a
 * lightweight, scannable LIST per the user's confirmed "drill-down list +
 * detail page" decision. This card no longer renders per-source pills,
 * observation history, or a "Model scenarios" button inline — all of that
 * moved to the dedicated detail page (/commodity-prices/[commodity], see
 * CommodityPriceDetailView.tsx), which is exactly what fixed the user's
 * "jumbled up with too much info" complaint about the old single-page
 * accordion layout.
 *
 * Still a mix of automated sources (NBS, World Bank RTFP, FEWS NET —
 * commodity_price_observations) and a manual one (AFEX, and any ad hoc
 * "OTHER" entry — manual_data_entries, status='published' only), both
 * fetched via the anon browser client against their respective public-read
 * RLS policies, normalized into one shape, and reconciled — see
 * reconcileCommodityPrices' own comment for why AFEX's exchange-spot price
 * is never blended into the cross-agency retail average. Hidden entirely
 * while feature_flags.commodity_prices is false.
 *
 * FEWS_NET rows get a SECOND, independent gate
 * (feature_flags.commodity_prices_fewsnet) on top of the domain-wide flag
 * above, same as before this rework.
 */
export function CommodityPricesCard() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [reconciled, setReconciled] = useState<ReturnType<typeof reconcileCommodityPrices>>([]);
  const [error, setError] = useState<string | null>(null);

  // Collapsed-by-default category sections (Task #110), carried over
  // unchanged by this rework — same reasoning as ProductionConditionsCard.tsx's
  // identical pattern: a short menu of category names beats scrolling past
  // every category to reach the one you want.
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
      const [flagOn, fewsNetOn] = await Promise.all([
        isFeatureEnabled("commodity_prices"),
        isFeatureEnabled("commodity_prices_fewsnet"),
      ]);
      if (cancelled) return;
      setEnabled(flagOn);
      if (!flagOn) return;

      try {
        const supabase = getSupabaseBrowserClient();

        const [observationsRes, manualRes] = await Promise.all([
          supabase
            .from("commodity_price_observations")
            .select("commodity, source, price_type, value, unit, currency, period_date, region, raw_item_label")
            .order("period_date", { ascending: false })
            .limit(RECENT_OBSERVATIONS_LIMIT),
          supabase
            .from("manual_data_entries")
            .select("entry_date, payload, source_note")
            .eq("domain", "commodity_prices")
            .eq("status", "published")
            .order("entry_date", { ascending: false })
            .limit(RECENT_MANUAL_ENTRIES_LIMIT),
        ]);

        if (cancelled) return;
        if (observationsRes.error || manualRes.error) {
          setError("Could not load commodity prices.");
          return;
        }

        const automated: NormalizedPriceObservation[] = ((observationsRes.data as ObservationRow[]) ?? [])
          .filter((row) => fewsNetOn || row.source !== "FEWS_NET")
          .map((row) => ({
            commodity: row.commodity,
            source: row.source,
            priceType: row.price_type as NormalizedPriceObservation["priceType"],
            value: row.value,
            unit: row.unit,
            currency: row.currency,
            periodDate: row.period_date,
            region: row.region,
            rawItemLabel: row.raw_item_label,
          }));

        const manual: NormalizedPriceObservation[] = ((manualRes.data as PublishedManualEntry[]) ?? []).map(
          (entry) =>
            normalizeManualCommodityEntry({
              entryDate: entry.entry_date,
              payload: entry.payload,
              sourceNote: entry.source_note,
            })
        );

        setReconciled(reconcileCommodityPrices([...automated, ...manual]));
      } catch {
        if (!cancelled) setError("Could not load commodity prices.");
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, []);

  if (enabled === null || enabled === false) return null;

  const byCategory = new Map<string, CommodityPriceCardData[]>();
  for (const cardData of groupReconciledByCommodity(reconciled)) {
    const category = getCropCategory(cardData.commodity);
    const list = byCategory.get(category) ?? [];
    list.push(cardData);
    byCategory.set(category, list);
  }

  return (
    <div className="rounded-xl border border-brand-grey-green bg-brand-white p-6 shadow-sm">
      <h2 className="text-base font-semibold text-brand-teal-dark">Commodity prices</h2>
      <p className="mt-1 text-sm text-brand-muted">
        Tap a crop to see every price source and a scenario briefing. NBS and World Bank RTFP
        update automatically; AFEX is entered manually once reviewed.
      </p>

      {error && <p className="mt-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      {!error && reconciled.length === 0 ? (
        <p className="mt-4 text-sm text-brand-muted">No commodity price data yet.</p>
      ) : (
        CROP_CATEGORIES.map((category) => {
          const items = byCategory.get(category);
          if (!items || items.length === 0) return null;
          const expanded = expandedCategories.has(category);
          return (
            <section key={category} className="mt-5 first:mt-4">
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
                {items.map((cardData) => (
                  <CommodityPriceListRow key={cardData.commodity} cardData={cardData} />
                ))}
              </ul>
            </section>
          );
        })
      )}
    </div>
  );
}

/**
 * One tappable row per commodity — the "list" half of the drill-down
 * architecture. Shows just enough to scan (emoji, name, one headline
 * figure, a source-count badge when there's more than one) and nothing
 * else; every other detail (per-source pills, full observation history,
 * the scenario briefing link) lives on the detail page this row links to.
 */
function CommodityPriceListRow({ cardData }: { cardData: CommodityPriceCardData }) {
  // The first variant is already the most broadly useful one
  // (groupReconciledByCommodity sorts retail/National first) — good enough
  // for a one-line headline figure; the detail page lets the user switch.
  const headline = cardData.variants[0];
  const hasMultipleVariants = cardData.variants.length > 1;

  return (
    <li>
      <Link
        href={`/commodity-prices/${encodeURIComponent(cardData.commodity)}`}
        className="flex items-center justify-between gap-2 py-2.5 hover:bg-brand-mint-pale/40"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="text-lg shrink-0" aria-hidden="true">
            {getCropEmoji(cardData.commodity)}
          </span>
          <span className="truncate text-sm font-medium text-brand-ink">{cardData.commodity}</span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {headline?.average !== null && headline !== undefined && (
            <span className="text-xs font-semibold text-brand-teal-dark">
              {headline.currency} {headline.average.toFixed(2)}/{headline.unit.replace("NGN per ", "")}
            </span>
          )}
          {hasMultipleVariants && (
            <span className="rounded-full bg-brand-grey-green/60 px-1.5 py-0.5 text-[10px] font-semibold text-brand-ink-soft">
              {cardData.variants.length} sources
            </span>
          )}
          <ChevronRight className="h-4 w-4 text-brand-muted" aria-hidden="true" />
        </span>
      </Link>
    </li>
  );
}
