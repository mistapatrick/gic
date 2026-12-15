import { z } from "zod";
import type { FoodSecuritySummary } from "./summary-logic";

/**
 * Read-only AI synthesis for the food_security card — the same shape and
 * discipline as production-conditions/brief-logic.ts: a compact telemetry
 * string built from already-public figures, plus a prompt that tells the model
 * to ground every claim in those figures and never invent drivers or numbers.
 * Kept pure (no I/O) so the telemetry builder is unit-tested.
 */

export const FoodSecurityBriefSchema = z.object({
  national_summary: z.string(),
  standout_insights: z.array(z.string()),
});
export type FoodSecurityBrief = z.infer<typeof FoodSecurityBriefSchema>;

function fmt(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return n.toLocaleString();
}

export function buildFoodSecurityTelemetry(summary: FoodSecuritySummary): string {
  const lines: string[] = [];

  if (summary.national) {
    const n = summary.national;
    lines.push(
      `National: ${n.phase3plus.toLocaleString()} people in Phase 3+ (Crisis or worse), ` +
        `${Math.round(n.fraction3plus * 100)}% of ${fmt(n.total)} classified. Breakdown — ` +
        `P1 Minimal ${fmt(n.byPhase["1"])}, P2 Stressed ${fmt(n.byPhase["2"])}, ` +
        `P3 Crisis ${fmt(n.byPhase["3"])}, P4 Emergency ${fmt(n.byPhase["4"])}, ` +
        `P5 Famine ${fmt(n.byPhase["5"])}.`
    );
  }

  const top = summary.states.slice(0, 12);
  if (top.length > 0) {
    lines.push("States by share of population in Phase 3+ (Crisis or worse), most affected first:");
    for (const s of top) {
      const emergencyPlus = s.byPhase["4"] + s.byPhase["5"];
      lines.push(
        `- ${s.name}: ${Math.round(s.fraction3plus * 100)}% in P3+ ` +
          `(${fmt(s.phase3plus)} of ${fmt(s.total)})` +
          (emergencyPlus > 0 ? `, incl. ${fmt(emergencyPlus)} in Emergency/Famine` : "") +
          "."
      );
    }
  }

  return lines.join("\n");
}

export function buildFoodSecurityBriefPrompt(telemetry: string): string {
  return (
    "You are an agricultural and humanitarian data analyst for Nigeria. Below is the current " +
    "IPC / Cadre Harmonisé acute food insecurity classification, by state. Write a concise, " +
    "factual synthesis for a business, investment and policy audience.\n\n" +
    telemetry +
    "\n\nInstructions:\n" +
    "- national_summary: 2 to 4 sentences. Lead with the headline number of people in Phase 3+ " +
    "(Crisis or worse). Name the geographic concentration (which zones or states carry the most " +
    "burden) and anything notable, such as states with Emergency-level populations. Ground every " +
    "claim strictly in the figures above; do not invent drivers, causes, or numbers that are not " +
    "in the data.\n" +
    "- standout_insights: 3 to 5 very short phrases (a few words each), each a specific, " +
    'data-grounded takeaway (for example "Borno: 34% in Crisis+", "North-East most affected"). ' +
    "Not full sentences.\n" +
    "Return only the structured object."
  );
}
