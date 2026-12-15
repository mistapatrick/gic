import { describe, expect, it } from "vitest";
import {
  summarizeFoodSecurity,
  type FoodSecurityRowInput,
} from "@/lib/domains/food-security/summary-logic";

function row(
  admin1_name: string,
  admin_level: string,
  ipc_phase: string,
  population_in_phase: number | null
): FoodSecurityRowInput {
  return { admin1_name, admin_level, ipc_phase, population_in_phase };
}

describe("summarizeFoodSecurity", () => {
  it("groups rows per area and sums phases 1-5 into the total", () => {
    const { states } = summarizeFoodSecurity([
      row("Kano", "1", "1", 100),
      row("Kano", "1", "2", 50),
      row("Kano", "1", "3", 30),
      row("Kano", "1", "4", 15),
      row("Kano", "1", "5", 5),
    ]);
    expect(states).toHaveLength(1);
    expect(states[0].total).toBe(200);
    expect(states[0].byPhase).toEqual({ "1": 100, "2": 50, "3": 30, "4": 15, "5": 5 });
  });

  it("prefers the explicit 3+ roll-up for phase3plus, falling back to 3+4+5", () => {
    const withAggregate = summarizeFoodSecurity([
      row("Borno", "1", "3", 10),
      row("Borno", "1", "4", 5),
      row("Borno", "1", "5", 1),
      row("Borno", "1", "3+", 999), // explicit roll-up wins over 10+5+1
    ]);
    expect(withAggregate.states[0].phase3plus).toBe(999);

    const withoutAggregate = summarizeFoodSecurity([
      row("Yobe", "1", "3", 10),
      row("Yobe", "1", "4", 5),
      row("Yobe", "1", "5", 1),
    ]);
    expect(withoutAggregate.states[0].phase3plus).toBe(16);
  });

  it("separates the national row (admin_level 0) from the states", () => {
    const { national, states } = summarizeFoodSecurity([
      row("", "0", "1", 1000),
      row("", "0", "3", 200),
      row("Kano", "1", "1", 100),
      row("Kano", "1", "3", 40),
    ]);
    expect(national?.name).toBe("Nigeria");
    expect(national?.isNational).toBe(true);
    expect(states.map((s) => s.name)).toEqual(["Kano"]);
  });

  it("orders states by Phase 3+ share, most affected first", () => {
    const { states } = summarizeFoodSecurity([
      // Low-burden state: 10% in P3+
      row("Lagos", "1", "1", 90),
      row("Lagos", "1", "3", 10),
      // High-burden state: 50% in P3+
      row("Zamfara", "1", "1", 50),
      row("Zamfara", "1", "3", 50),
    ]);
    expect(states.map((s) => s.name)).toEqual(["Zamfara", "Lagos"]);
    expect(states[0].fraction3plus).toBeCloseTo(0.5);
  });

  it("handles an area with zero population without dividing by zero", () => {
    const { states } = summarizeFoodSecurity([row("Ondo", "1", "1", 0), row("Ondo", "1", "3", 0)]);
    expect(states[0].total).toBe(0);
    expect(states[0].fraction3plus).toBe(0);
  });
});
