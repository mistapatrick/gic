/**
 * Pure aggregation for the public track-record page (Sub-phase 7 / Step 4) —
 * turning resolved prediction_outcomes rows into the accuracy summary that is
 * GIC's actual differentiator: not "the AI made a forecast" but "the AI's
 * forecasts have landed in range X% of the time." Kept pure and separate from
 * the page so the arithmetic is unit-tested, matching this codebase's
 * discipline of testing logic, not React components.
 */

import { SCENARIO_BRANCHES, type ScenarioBranchId } from "./scenario-logic";

export interface ResolvedOutcome {
  within_range: boolean;
  divergence_pct: number | null;
  branch: string;
  commodity: string;
}

export interface GroupAccuracy {
  key: string;
  total: number;
  hits: number;
  /** Percentage of predictions whose observed value landed inside the
   * predicted range, 0-100, rounded to 1 decimal. Null when total is 0. */
  hitRatePct: number | null;
}

export interface TrackRecordSummary {
  total: number;
  hits: number;
  hitRatePct: number | null;
  /** Mean absolute divergence percentage across graded outcomes, as a rough
   * "when it missed, by how much" figure. Null when nothing is graded. */
  meanAbsDivergencePct: number | null;
  /** One row per risk posture, in the fixed conservative-to-bullish order, so
   * a reader can see which postures tend to be right — a posture with no
   * resolved outcomes yet still appears, with a null rate. */
  byBranch: GroupAccuracy[];
  /** One row per commodity, most-resolved first then alphabetical, so the
   * commodities with the most track record surface at the top. */
  byCommodity: GroupAccuracy[];
}

function rate(hits: number, total: number): number | null {
  if (total === 0) return null;
  return Math.round((hits / total) * 1000) / 10;
}

export function summarizeTrackRecord(outcomes: ResolvedOutcome[]): TrackRecordSummary {
  const total = outcomes.length;
  const hits = outcomes.filter((o) => o.within_range).length;

  const divergences = outcomes
    .map((o) => o.divergence_pct)
    .filter((d): d is number => d !== null && Number.isFinite(d))
    .map((d) => Math.abs(d));
  const meanAbsDivergencePct =
    divergences.length > 0
      ? Math.round((divergences.reduce((a, b) => a + b, 0) / divergences.length) * 10) / 10
      : null;

  // Branches: fixed spectrum order, every posture always shown.
  const byBranch: GroupAccuracy[] = (SCENARIO_BRANCHES as readonly ScenarioBranchId[]).map(
    (branch) => {
      const rows = outcomes.filter((o) => o.branch === branch);
      const h = rows.filter((o) => o.within_range).length;
      return { key: branch, total: rows.length, hits: h, hitRatePct: rate(h, rows.length) };
    }
  );

  // Commodities: group, then sort by most-resolved, then alphabetical.
  const byCommodityMap = new Map<string, ResolvedOutcome[]>();
  for (const o of outcomes) {
    const list = byCommodityMap.get(o.commodity) ?? [];
    list.push(o);
    byCommodityMap.set(o.commodity, list);
  }
  const byCommodity: GroupAccuracy[] = [...byCommodityMap.entries()]
    .map(([commodity, rows]) => {
      const h = rows.filter((o) => o.within_range).length;
      return { key: commodity, total: rows.length, hits: h, hitRatePct: rate(h, rows.length) };
    })
    .sort((a, b) => b.total - a.total || a.key.localeCompare(b.key));

  return { total, hits, hitRatePct: rate(hits, total), meanAbsDivergencePct, byBranch, byCommodity };
}
