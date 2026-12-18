import { describe, expect, it } from "vitest";
import {
  assessAdaptation,
  buildAdaptationNote,
  isMaterialChange,
  MATERIAL_SHIFT_PCT,
} from "@/lib/scenarios/adaptation-logic";

describe("assessAdaptation", () => {
  it("reports within-range standing", () => {
    expect(assessAdaptation(100, 200, 150)).toEqual({ within_range: true, divergence_pct: 0 });
  });
  it("reports out-of-range divergence", () => {
    expect(assessAdaptation(100, 200, 80)).toEqual({ within_range: false, divergence_pct: -20 });
  });
  it("returns null with no numeric range", () => {
    expect(assessAdaptation(null, 200, 150)).toBeNull();
  });
});

describe("isMaterialChange", () => {
  it("is always material on the first observation", () => {
    expect(isMaterialChange(null, { within_range: true, divergence_pct: 0 })).toBe(true);
  });
  it("is material when the in/out-of-range verdict flips", () => {
    expect(
      isMaterialChange({ within_range: true, divergence_pct: 0 }, { within_range: false, divergence_pct: -2 })
    ).toBe(true);
  });
  it("is material when divergence moves at least the threshold", () => {
    const prev = { within_range: false, divergence_pct: -10 };
    expect(isMaterialChange(prev, { within_range: false, divergence_pct: -10 - MATERIAL_SHIFT_PCT })).toBe(true);
  });
  it("is not material for a small same-verdict drift", () => {
    expect(
      isMaterialChange({ within_range: false, divergence_pct: -10 }, { within_range: false, divergence_pct: -12 })
    ).toBe(false);
  });
});

describe("buildAdaptationNote", () => {
  it("describes a within-range standing", () => {
    const note = buildAdaptationNote({
      observedValue: 410,
      observedDate: "2026-12-20",
      unit: "NGN/kg",
      assessment: { within_range: true, divergence_pct: 0 },
      daysToResolution: 7,
    });
    expect(note).toContain("410 NGN/kg");
    expect(note).toContain("tracking within the predicted range");
    expect(note).toContain("7 days");
  });

  it("describes an out-of-range standing with direction and singular day", () => {
    const note = buildAdaptationNote({
      observedValue: 90,
      observedDate: "2026-12-20",
      unit: "NGN/kg",
      assessment: { within_range: false, divergence_pct: -15 },
      daysToResolution: 1,
    });
    expect(note).toContain("15% below the low bound");
    expect(note).toContain("1 day ");
  });
});
