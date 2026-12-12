import { describe, expect, it } from "vitest";
import { summarizeTrackRecord, type ResolvedOutcome } from "@/lib/scenarios/track-record-logic";
import { SCENARIO_BRANCHES } from "@/lib/scenarios/scenario-logic";

function outcome(partial: Partial<ResolvedOutcome>): ResolvedOutcome {
  return {
    within_range: false,
    divergence_pct: null,
    branch: "cautious",
    commodity: "Maize",
    ...partial,
  };
}

describe("summarizeTrackRecord", () => {
  it("reports zeros and nulls for an empty set, still listing every branch", () => {
    const s = summarizeTrackRecord([]);
    expect(s.total).toBe(0);
    expect(s.hits).toBe(0);
    expect(s.hitRatePct).toBeNull();
    expect(s.meanAbsDivergencePct).toBeNull();
    expect(s.byBranch).toHaveLength(SCENARIO_BRANCHES.length);
    expect(s.byBranch.every((b) => b.hitRatePct === null)).toBe(true);
    expect(s.byCommodity).toEqual([]);
  });

  it("computes overall hit rate rounded to one decimal", () => {
    const s = summarizeTrackRecord([
      outcome({ within_range: true }),
      outcome({ within_range: true }),
      outcome({ within_range: false }),
    ]);
    expect(s.total).toBe(3);
    expect(s.hits).toBe(2);
    expect(s.hitRatePct).toBe(66.7);
  });

  it("averages absolute divergence across graded misses, ignoring nulls", () => {
    const s = summarizeTrackRecord([
      outcome({ within_range: true, divergence_pct: 0 }),
      outcome({ within_range: false, divergence_pct: -20 }),
      outcome({ within_range: false, divergence_pct: 40 }),
      outcome({ within_range: false, divergence_pct: null }),
    ]);
    // |0| + |−20| + |40| over 3 finite values = 20.
    expect(s.meanAbsDivergencePct).toBe(20);
  });

  it("keeps branches in the fixed conservative-to-bullish order", () => {
    const s = summarizeTrackRecord([outcome({ branch: "bullish", within_range: true })]);
    expect(s.byBranch.map((b) => b.key)).toEqual([...SCENARIO_BRANCHES]);
    const bullish = s.byBranch.find((b) => b.key === "bullish");
    expect(bullish).toMatchObject({ total: 1, hits: 1, hitRatePct: 100 });
  });

  it("sorts commodities by most-resolved then alphabetical", () => {
    const s = summarizeTrackRecord([
      outcome({ commodity: "Rice", within_range: true }),
      outcome({ commodity: "Yams", within_range: false }),
      outcome({ commodity: "Yams", within_range: true }),
      outcome({ commodity: "Cassava", within_range: true }),
    ]);
    expect(s.byCommodity.map((c) => c.key)).toEqual(["Yams", "Cassava", "Rice"]);
    expect(s.byCommodity[0]).toMatchObject({ key: "Yams", total: 2, hits: 1, hitRatePct: 50 });
  });
});
