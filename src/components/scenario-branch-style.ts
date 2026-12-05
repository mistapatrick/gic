import type { ScenarioBranch } from "@/lib/scenarios/scenario-logic";

/**
 * Shared style maps for rendering one scenario branch — extracted
 * 2026-12-04 (Task #107) out of ScenarioPanel.tsx so the new per-crop
 * briefing-card page (BriefingView.tsx via ScenarioBranchCard.tsx) renders
 * branches identically to the inline "Model scenarios" panel, rather than
 * maintaining a second, silently-drifting copy of these maps.
 */

// CHANGED 2026-12-04 (migration 0013): the original do_nothing/act_a/act_b
// action branches are replaced with a 4-tier conservative-to-bullish
// risk-posture spectrum — see scenario-logic.ts's SCENARIO_BRANCHES comment.
export const BRANCH_LABEL: Record<ScenarioBranch["branch"], string> = {
  conservative: "Conservative",
  cautious: "Cautious",
  constructive: "Constructive",
  bullish: "Bullish",
};

// A short sub-label under each tier's main name, naming the end of the
// spectrum it sits toward — purely descriptive, kept separate from
// BRANCH_LABEL so the card header stays short.
export const BRANCH_SUBLABEL: Record<ScenarioBranch["branch"], string> = {
  conservative: "Bearish · precautionary",
  cautious: "Leans bearish",
  constructive: "Leans bullish",
  bullish: "Optimistic · cavalier",
};

// Left-edge accent carrying the spectrum visually, cautious-red through
// bullish-green, so the four cards read as one ordered line rather than
// four arbitrary options even before the reader reaches the text.
export const BRANCH_ACCENT: Record<ScenarioBranch["branch"], string> = {
  conservative: "border-l-4 border-l-rose-400",
  cautious: "border-l-4 border-l-amber-400",
  constructive: "border-l-4 border-l-lime-500",
  bullish: "border-l-4 border-l-emerald-500",
};

export const CONFIDENCE_STYLE: Record<ScenarioBranch["confidence_label"], string> = {
  low: "bg-amber-50 text-amber-700 border-amber-200",
  moderate: "bg-brand-mint-pale text-brand-teal-dark border-brand-teal/30",
  high: "bg-emerald-50 text-emerald-700 border-emerald-200",
};
