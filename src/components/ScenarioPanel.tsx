"use client";

import Link from "next/link";
import { Lightbulb } from "lucide-react";
import type { ScenarioSet } from "@/lib/scenarios/scenario-logic";
import { ScenarioBranchCard } from "./ScenarioBranchCard";

/**
 * Shared rendering for one generated scenario set (Sub-phase 6 Step 2) —
 * used by both ProductionConditionsCard.tsx and CommodityPricesCard.tsx so
 * the four-tier (conservative / cautious / constructive / bullish)
 * risk-posture spectrum layout, confidence badge, and force-majeure caveat
 * styling stay identical across both pilot domains rather than drifting
 * apart as two near-duplicate copies.
 *
 * Purely presentational — owns no fetch logic or state; the calling card
 * manages its own `loading`/`scenario`/`error` state per commodity and
 * passes the current one down here.
 *
 * CHANGED 2026-12-04 (Task #107): the per-branch card markup and its style
 * maps (BRANCH_LABEL/BRANCH_SUBLABEL/BRANCH_ACCENT/CONFIDENCE_STYLE) moved
 * out to ScenarioBranchCard.tsx/scenario-branch-style.ts, unchanged, so the
 * new per-crop briefing-card page can render a branch identically to this
 * inline panel instead of growing a second, drifting copy.
 */

export interface ScenarioPanelProps {
  commodity: string;
  loading: boolean;
  error: string | null;
  scenario: ScenarioSet | null;
}

export function ScenarioPanel({ commodity, loading, error, scenario }: ScenarioPanelProps) {
  return (
    <section className="mt-4 rounded-xl border border-brand-grey-green bg-brand-mint-pale/40 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Lightbulb className="h-4 w-4 text-brand-teal" aria-hidden="true" />
          <span className="text-xs font-bold uppercase tracking-wider text-brand-teal">
            Business scenarios — {commodity}
          </span>
        </div>
        {/* Task #108, added 2026-12-04: once a scenario exists, point
            straight at the dated/printable/downloadable briefing page for
            this commodity rather than leaving this inline preview as the
            only place to see it. */}
        {!loading && !error && scenario && (
          <Link
            href={`/briefing/${encodeURIComponent(commodity)}`}
            className="shrink-0 text-[11px] font-semibold text-brand-teal hover:underline"
          >
            View full briefing →
          </Link>
        )}
      </div>

      {loading && (
        <p className="mt-2 text-sm text-brand-ink-soft">Modeling business scenarios…</p>
      )}

      {!loading && error && (
        <p className="mt-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      )}

      {!loading && !error && scenario && (
        <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {scenario.branches.map((branch) => (
            <ScenarioBranchCard key={branch.branch} branch={branch} />
          ))}
        </div>
      )}
    </section>
  );
}
