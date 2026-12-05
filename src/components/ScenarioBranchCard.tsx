import type { ScenarioBranch } from "@/lib/scenarios/scenario-logic";
import { BRANCH_LABEL, BRANCH_SUBLABEL, BRANCH_ACCENT, CONFIDENCE_STYLE } from "./scenario-branch-style";

/**
 * One scenario branch's card — extracted 2026-12-04 (Task #107) out of
 * ScenarioPanel.tsx's inline per-branch markup, unchanged, so the new
 * per-crop briefing-card page (BriefingView.tsx) can render a branch
 * exactly as the inline "Model scenarios" panel already does, rather than
 * growing a second, drifting copy of the same card.
 */
export interface ScenarioBranchCardProps {
  branch: ScenarioBranch;
  /** Extra classes appended to the card's own — used by BriefingView to add
   * print:break-inside-avoid so a card never splits across a page break. */
  className?: string;
}

export function ScenarioBranchCard({ branch, className = "" }: ScenarioBranchCardProps) {
  return (
    <div
      className={`rounded-lg border border-brand-grey-green bg-brand-white p-3 ${BRANCH_ACCENT[branch.branch]} ${className}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-brand-ink">
          {BRANCH_LABEL[branch.branch]}
          <span className="block text-[10px] font-normal text-brand-ink-soft">
            {BRANCH_SUBLABEL[branch.branch]}
          </span>
        </span>
        <span
          className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${CONFIDENCE_STYLE[branch.confidence_label]}`}
        >
          {branch.confidence_label} confidence
        </span>
      </div>
      <p className="mt-1.5 text-xs leading-relaxed text-brand-ink-soft">{branch.narrative}</p>
      {branch.predicted_range_low !== null && branch.predicted_range_high !== null && (
        <p className="mt-1.5 text-xs font-medium text-brand-teal-dark">
          {branch.predicted_range_low.toLocaleString()}–
          {branch.predicted_range_high.toLocaleString()} {branch.unit}
        </p>
      )}
      <p className="mt-1.5 text-[11px] italic text-brand-ink-soft">
        Caveat: {branch.force_majeure_caveat}
      </p>
    </div>
  );
}
