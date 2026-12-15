/**
 * Pure aggregation for the Food Security page. The raw HDX HAPI rows are one
 * record per (area, phase), which — listed flat — scatters each state across
 * every phase band and buries the one number that matters (people in Crisis
 * or worse). This reshapes them into one summary per area: the population in
 * each of phases 1-5, the total, and the Phase 3+ roll-up (Crisis or worse),
 * so the card can show a per-state severity breakdown instead of a flat list.
 *
 * Kept pure and separate from the card so the reshaping is unit-tested, per
 * this codebase's test-the-logic discipline.
 */

export const IPC_PHASES = ["1", "2", "3", "4", "5"] as const;
export type IpcPhaseKey = (typeof IPC_PHASES)[number];

export interface FoodSecurityRowInput {
  admin1_name: string;
  admin_level: string;
  ipc_phase: string;
  population_in_phase: number | null;
}

export interface AreaFoodSecurity {
  name: string;
  isNational: boolean;
  /** Population in phases 1-5 (the distribution), summed. */
  total: number;
  byPhase: Record<IpcPhaseKey, number>;
  /** People in Phase 3 or worse — the headline humanitarian figure. Taken from
   * the explicit "3+" roll-up row when present, else summed from phases 3-5. */
  phase3plus: number;
  /** phase3plus / total, 0 when total is 0. */
  fraction3plus: number;
}

export interface FoodSecuritySummary {
  national: AreaFoodSecurity | null;
  /** States, most food-insecure first (highest Phase 3+ share, then largest
   * affected population). */
  states: AreaFoodSecurity[];
}

function emptyByPhase(): Record<IpcPhaseKey, number> {
  return { "1": 0, "2": 0, "3": 0, "4": 0, "5": 0 };
}

export function summarizeFoodSecurity(rows: FoodSecurityRowInput[]): FoodSecuritySummary {
  const groups = new Map<string, { isNational: boolean; phases: Map<string, number> }>();

  for (const row of rows) {
    const isNational = row.admin_level === "0" || row.admin1_name.trim() === "";
    const name = isNational ? "Nigeria" : row.admin1_name.trim();
    if (!name) continue;
    const group = groups.get(name) ?? { isNational, phases: new Map<string, number>() };
    const pop = row.population_in_phase ?? 0;
    group.phases.set(row.ipc_phase, (group.phases.get(row.ipc_phase) ?? 0) + pop);
    groups.set(name, group);
  }

  const areas: AreaFoodSecurity[] = [...groups.entries()].map(([name, group]) => {
    const byPhase = emptyByPhase();
    for (const p of IPC_PHASES) byPhase[p] = group.phases.get(p) ?? 0;
    const total = IPC_PHASES.reduce((sum, p) => sum + byPhase[p], 0);
    const aggregate = group.phases.get("3+");
    const phase3plus = aggregate != null ? aggregate : byPhase["3"] + byPhase["4"] + byPhase["5"];
    const fraction3plus = total > 0 ? phase3plus / total : 0;
    return { name, isNational: group.isNational, total, byPhase, phase3plus, fraction3plus };
  });

  const national = areas.find((a) => a.isNational) ?? null;
  const states = areas
    .filter((a) => !a.isNational)
    .sort((a, b) => b.fraction3plus - a.fraction3plus || b.total - a.total);

  return { national, states };
}
