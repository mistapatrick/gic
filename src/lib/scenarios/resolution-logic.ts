/**
 * Pure grading logic for Sub-phase 7 / Sub-phase 6 Step 4 — turning a due
 * scenario_predictions row plus a real observed value into a
 * prediction_outcomes grade (within_range + divergence_pct). No I/O: the
 * resolver script (scripts/resolve-due-scenarios.ts) and the human-confirm
 * admin route both call these, so the actual math lives in one tested place
 * rather than being reimplemented per caller — the same discipline this
 * codebase applies to getPreviousLagosDate, the resolution-horizon
 * functions, and every other date/number helper.
 *
 * The honesty rule baked in here: never guess a unit conversion. A
 * prediction is auto-gradable only when the observed value is already in the
 * same unit the prediction was expressed in (unitsMatch). When they differ,
 * the resolver defers to a human rather than inventing a conversion factor —
 * grading against the wrong quantity would record a confidently wrong
 * accuracy number, the exact failure a track record exists to avoid.
 */

/** Canonicalises a free-text unit so trivially-different spellings of the
 * same unit compare equal, while genuinely different units stay distinct.
 * Deliberately conservative: it only collapses variants it is sure about
 * (whitespace, case, the common naira-per-kg and tonne spellings the two
 * observed-value tables actually use), and maps anything else to its own
 * trimmed lowercase form so two unknown-but-identical strings still match
 * and two unknown-different ones still differ. */
export function normalizeUnit(raw: string | null | undefined): string {
  if (!raw) return "";
  const u = raw.trim().toLowerCase().replace(/\s+/g, " ");
  // Naira per kilogram, the canonical price unit the commodity scenario
  // routes denominate in.
  if (
    /^(ngn|naira|₦)\s*(\/|per)\s*(kg|kilogram|kilogramme)s?$/.test(u) ||
    u === "ngn/kg" ||
    u === "naira/kg"
  ) {
    return "ngn/kg";
  }
  // Tonnes, the canonical FAOSTAT production-quantity unit.
  if (/^(t|tonne|tonnes|metric ton|metric tons|metric tonne|metric tonnes)$/.test(u)) {
    return "tonnes";
  }
  return u;
}

/** True when an observed value's unit is the same quantity the prediction
 * was expressed in, so grading one against the other is meaningful. */
export function unitsMatch(
  predictionUnit: string | null | undefined,
  observedUnit: string | null | undefined
): boolean {
  const a = normalizeUnit(predictionUnit);
  const b = normalizeUnit(observedUnit);
  return a !== "" && a === b;
}

export interface GradeResult {
  within_range: boolean;
  /** 0 when the observed value fell inside the predicted range. Otherwise the
   * signed percentage it fell outside the nearest bound, relative to that
   * bound: negative when below the low bound, positive when above the high
   * bound. Rounded to 2 decimals. */
  divergence_pct: number;
}

/**
 * Grades an observed value against a predicted [low, high] range. Returns
 * null — meaning "not auto-gradable, hand to a human" — when the prediction
 * carries no usable numeric range (one or both bounds null), when the bounds
 * are inverted, or when a bound needed for the divergence calculation is
 * zero (a percentage relative to zero is undefined, and silently returning
 * a huge or zero figure would be misleading).
 */
export function gradePrediction(
  predictedLow: number | null,
  predictedHigh: number | null,
  observedValue: number
): GradeResult | null {
  if (predictedLow === null || predictedHigh === null) return null;
  if (!Number.isFinite(predictedLow) || !Number.isFinite(predictedHigh) || !Number.isFinite(observedValue)) {
    return null;
  }
  if (predictedLow > predictedHigh) return null;

  if (observedValue >= predictedLow && observedValue <= predictedHigh) {
    return { within_range: true, divergence_pct: 0 };
  }

  if (observedValue < predictedLow) {
    if (predictedLow === 0) return null;
    const pct = ((observedValue - predictedLow) / Math.abs(predictedLow)) * 100;
    return { within_range: false, divergence_pct: round2(pct) };
  }

  // observedValue > predictedHigh
  if (predictedHigh === 0) return null;
  const pct = ((observedValue - predictedHigh) / Math.abs(predictedHigh)) * 100;
  return { within_range: false, divergence_pct: round2(pct) };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
