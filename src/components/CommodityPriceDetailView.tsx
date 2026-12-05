"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Sparkles } from "lucide-react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import {
  reconcileCommodityPrices,
  normalizeManualCommodityEntry,
  groupReconciledByCommodity,
  describeVariant,
  type NormalizedPriceObservation,
  type CommodityPriceCardData,
  type ReconciledCommodityPrice,
} from "@/lib/domains/commodity-prices/price-types";
import type { CommodityPriceEntryPayload } from "@/lib/domains/commodity-prices/entry-schema";
import { getCropEmoji } from "@/lib/domains/production-conditions/crop-emoji";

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

const RECENT_OBSERVATIONS_LIMIT = 100;
const RECENT_MANUAL_ENTRIES_LIMIT = 40;

/**
 * Detail page for one commodity under /commodity-prices/[commodity] — the
 * "detail" half of the drill-down architecture CommodityPricesCard.tsx's
 * list row links to (see that file's own comment). Shows every price
 * source/variant for this one crop (per-source figures, full recent
 * history, cross-source average where at least two sources agree) and
 * links out to the per-crop briefing page for the AI-generated business
 * scenario, rather than duplicating scenario generation here — the
 * briefing page (and its "Generate new scenario" button, BriefingView.tsx)
 * already owns that flow via the unified /api/scenarios/commodity route.
 */
export function CommodityPriceDetailView({ commodity }: { commodity: string }) {
  const [card, setCard] = useState<CommodityPriceCardData | null>(null);
  const [selectedVariantKey, setSelectedVariantKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const supabase = getSupabaseBrowserClient();
        const [observationsRes, manualRes] = await Promise.all([
          supabase
            .from("commodity_price_observations")
            .select("commodity, source, price_type, value, unit, currency, period_date, region, raw_item_label")
            .eq("commodity", commodity)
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
          setError("Could not load this crop's price data.");
          return;
        }

        const automated: NormalizedPriceObservation[] = ((observationsRes.data as ObservationRow[]) ?? []).map(
          (row) => ({
            commodity: row.commodity,
            source: row.source,
            priceType: row.price_type as NormalizedPriceObservation["priceType"],
            value: row.value,
            unit: row.unit,
            currency: row.currency,
            periodDate: row.period_date,
            region: row.region,
            rawItemLabel: row.raw_item_label,
          })
        );
        const manual: NormalizedPriceObservation[] = ((manualRes.data as PublishedManualEntry[]) ?? [])
          .map((entry) =>
            normalizeManualCommodityEntry({
              entryDate: entry.entry_date,
              payload: entry.payload,
              sourceNote: entry.source_note,
            })
          )
          .filter((obs) => obs.commodity === commodity);

        const reconciled = reconcileCommodityPrices([...automated, ...manual]);
        const [cardData] = groupReconciledByCommodity(reconciled);
        setCard(cardData ?? { commodity, variants: [] });
      } catch {
        if (!cancelled) setError("Could not load this crop's price data.");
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

  if (!card || card.variants.length === 0) {
    return <p className="text-sm text-brand-muted">No price data for {commodity} yet.</p>;
  }

  const variantKey = (v: ReconciledCommodityPrice) =>
    [v.priceType, v.unit, v.currency, v.region].join("::");
  const selected =
    card.variants.find((v) => variantKey(v) === selectedVariantKey) ?? card.variants[0];

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2">
        <span className="text-2xl" aria-hidden="true">
          {getCropEmoji(commodity)}
        </span>
        <h1 className="text-xl font-semibold text-brand-ink">{commodity}</h1>
      </div>

      {card.variants.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {card.variants.map((v) => {
            const key = variantKey(v);
            const isSelected = key === variantKey(selected);
            return (
              <button
                key={key}
                type="button"
                onClick={() => setSelectedVariantKey(key)}
                className={`rounded-full px-3 py-1.5 text-xs font-semibold ${
                  isSelected
                    ? "bg-brand-teal text-white"
                    : "bg-brand-grey-green/50 text-brand-ink-soft hover:bg-brand-grey-green"
                }`}
              >
                {describeVariant(v)}
              </button>
            );
          })}
        </div>
      )}

      <div className="rounded-xl border border-brand-grey-green bg-brand-white p-5 shadow-sm">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-sm font-semibold text-brand-teal-dark">{describeVariant(selected)}</h2>
          {selected.average !== null && (
            <span className="text-lg font-bold text-brand-ink">
              {selected.currency} {selected.average.toFixed(2)}
              <span className="ml-1 text-xs font-medium text-brand-muted">
                /{selected.unit.replace("NGN per ", "")} avg
              </span>
            </span>
          )}
        </div>
        <p className="mt-1 text-xs text-brand-muted">Most recent period: {selected.periodDate}</p>

        <ul className="mt-4 divide-y divide-brand-grey-green/40">
          {selected.observations.map((obs) => (
            <li key={`${obs.source}-${obs.periodDate}`} className="flex items-center justify-between gap-2 py-2 text-sm">
              <span className="font-medium text-brand-ink-soft">{obs.source}</span>
              <span className="text-brand-ink">
                {obs.currency} {obs.value.toLocaleString()}/{obs.unit.replace("NGN per ", "")}
              </span>
              <span className="text-xs text-brand-muted">{obs.periodDate}</span>
            </li>
          ))}
        </ul>
        {selected.observations.some((o) => o.sourceNote) && (
          <ul className="mt-3 space-y-1 text-xs text-brand-ink-soft">
            {selected.observations
              .filter((o) => o.sourceNote)
              .map((o) => (
                <li key={`${o.source}-note`}>
                  <span className="font-semibold">{o.source}:</span> {o.sourceNote}
                </li>
              ))}
          </ul>
        )}
      </div>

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
