import { describe, expect, it } from "vitest";
import {
  gradePrediction,
  normalizeUnit,
  unitsMatch,
} from "@/lib/scenarios/resolution-logic";

describe("normalizeUnit", () => {
  it("collapses naira-per-kg spellings to a single canonical form", () => {
    const forms = ["NGN/kg", "ngn / kg", "Naira per kg", "NGN per kilogram", "₦/kg", "naira/kg"];
    for (const f of forms) expect(normalizeUnit(f)).toBe("ngn/kg");
  });

  it("collapses tonne spellings", () => {
    for (const f of ["t", "tonne", "Tonnes", "metric tons", "METRIC TONNE"]) {
      expect(normalizeUnit(f)).toBe("tonnes");
    }
  });

  it("maps null/empty to empty string", () => {
    expect(normalizeUnit(null)).toBe("");
    expect(normalizeUnit(undefined)).toBe("");
    expect(normalizeUnit("  ")).toBe("");
  });

  it("leaves an unknown unit as its trimmed lowercase form", () => {
    expect(normalizeUnit("  NGN/tonne ")).toBe("ngn/tonne");
  });
});

describe("unitsMatch", () => {
  it("matches equivalent spellings", () => {
    expect(unitsMatch("NGN/kg", "naira per kg")).toBe(true);
    expect(unitsMatch("tonnes", "t")).toBe(true);
  });

  it("does not match different units", () => {
    expect(unitsMatch("NGN/kg", "NGN/tonne")).toBe(false);
    expect(unitsMatch("tonnes", "NGN/kg")).toBe(false);
  });

  it("never matches when either side is empty (no unit = cannot grade)", () => {
    expect(unitsMatch("", "NGN/kg")).toBe(false);
    expect(unitsMatch("NGN/kg", null)).toBe(false);
    expect(unitsMatch(null, null)).toBe(false);
  });
});

describe("gradePrediction", () => {
  it("marks within-range with zero divergence", () => {
    expect(gradePrediction(100, 200, 150)).toEqual({ within_range: true, divergence_pct: 0 });
    expect(gradePrediction(100, 200, 100)).toEqual({ within_range: true, divergence_pct: 0 });
    expect(gradePrediction(100, 200, 200)).toEqual({ within_range: true, divergence_pct: 0 });
  });

  it("computes negative divergence below the low bound", () => {
    // 80 is 20% below a low bound of 100.
    expect(gradePrediction(100, 200, 80)).toEqual({ within_range: false, divergence_pct: -20 });
  });

  it("computes positive divergence above the high bound", () => {
    // 250 is 25% above a high bound of 200.
    expect(gradePrediction(100, 200, 250)).toEqual({ within_range: false, divergence_pct: 25 });
  });

  it("returns null (hand to human) when a bound is null", () => {
    expect(gradePrediction(null, 200, 150)).toBeNull();
    expect(gradePrediction(100, null, 150)).toBeNull();
    expect(gradePrediction(null, null, 150)).toBeNull();
  });

  it("returns null for inverted bounds", () => {
    expect(gradePrediction(200, 100, 150)).toBeNull();
  });

  it("returns null when the relevant bound is zero (percentage undefined)", () => {
    expect(gradePrediction(0, 0, 5)).toBeNull();
    expect(gradePrediction(0, 10, -5)).toBeNull();
  });

  it("returns null for non-finite inputs", () => {
    expect(gradePrediction(100, 200, Number.NaN)).toBeNull();
    expect(gradePrediction(100, Number.POSITIVE_INFINITY, 150)).toBeNull();
  });
});
