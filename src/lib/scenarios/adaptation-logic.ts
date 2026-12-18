/**
 * Pure logic for Sub-phase 6 Step 3 (Adaptation) — assessing how a still-active
 * prediction is tracking against the latest observed figure, and deciding
 * whether that standing has shifted enough since the last note to be worth
 * recording. No I/O: the adaptation script calls these, so the thresholds and
 * wording live in one tested place, same as resolution-logic.ts.
 */

import { gradePrediction } from "./resolution-logic";

/** How much the divergence must move (percentage points) since the last logged
 * note before a new one is worth writing — the gate that keeps the adaptation
 * log a trail of meaningful shifts rather than a daily duplicate. */
export const MATERIAL_SHIFT_PCT = 5;

export interface AdaptationAssessment {
  within_range: boolean;
  divergence_pct: number;
}

/** The current standing of a prediction's range against an observed value, or
 * null when the prediction has no gradable numeric range. */
export function assessAdaptation(
  predictedLow: number | null,
  predictedHigh: number | null,
  observedValue: number
): AdaptationAssessment | null {
  return gradePrediction(predictedLow, predictedHigh, observedValue);
}

/** Whether the new standing differs enough from the previous logged one to
 * record. True on the first observation, when the in/out-of-range verdict
 * flips, or when the divergence moved by at least MATERIAL_SHIFT_PCT. */
export function isMaterialChange(
  prev: AdaptationAssessment | null,
  next: AdaptationAssessment
): boolean {
  if (!prev) return true;
  if (prev.within_range !== next.within_range) return true;
  return Math.abs(next.divergence_pct - prev.divergence_pct) >= MATERIAL_SHIFT_PCT;
}

export function buildAdaptationNote(opts: {
  observedValue: number;
  observedDate: string;
  unit: string | null;
  assessment: AdaptationAssessment;
  daysToResolution: number;
}): string {
  const { observedValue, observedDate, unit, assessment, daysToResolution } = opts;
  const standing = assessment.within_range
    ? "tracking within the predicted range"
    : `${Math.abs(assessment.divergence_pct)}% ${
        assessment.divergence_pct < 0 ? "below the low bound" : "above the high bound"
      }`;
  const unitSuffix = unit ? ` ${unit}` : "";
  return (
    `Latest observed ${observedValue.toLocaleString()}${unitSuffix} (${observedDate}) is ${standing}, ` +
    `${daysToResolution} day${daysToResolution === 1 ? "" : "s"} before resolution.`
  );
}
