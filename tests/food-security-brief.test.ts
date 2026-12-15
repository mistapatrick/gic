import { describe, expect, it } from "vitest";
import { buildFoodSecurityTelemetry } from "@/lib/domains/food-security/brief-logic";
import { summarizeFoodSecurity, type FoodSecurityRowInput } from "@/lib/domains/food-security/summary-logic";

function row(name: string, level: string, phase: string, pop: number): FoodSecurityRowInput {
  return { admin1_name: name, admin_level: level, ipc_phase: phase, population_in_phase: pop };
}

describe("buildFoodSecurityTelemetry", () => {
  const summary = summarizeFoodSecurity([
    row("", "0", "1", 100_000_000),
    row("", "0", "3", 20_000_000),
    row("Borno", "1", "1", 1_000_000),
    row("Borno", "1", "3", 1_000_000),
    row("Borno", "1", "4", 500_000),
    row("Lagos", "1", "1", 9_000_000),
    row("Lagos", "1", "3", 1_000_000),
  ]);

  it("leads with the national Phase 3+ headline", () => {
    const text = buildFoodSecurityTelemetry(summary);
    expect(text).toContain("National:");
    expect(text).toContain("Phase 3+");
    expect(text).toContain("20,000,000");
  });

  it("lists states most-affected first and flags Emergency/Famine", () => {
    const text = buildFoodSecurityTelemetry(summary);
    const bornoIdx = text.indexOf("Borno");
    const lagosIdx = text.indexOf("Lagos");
    expect(bornoIdx).toBeGreaterThan(-1);
    expect(lagosIdx).toBeGreaterThan(-1);
    // Borno (60% in P3+) must appear before Lagos (10%).
    expect(bornoIdx).toBeLessThan(lagosIdx);
    // Borno has Emergency population, so the Emergency/Famine note appears.
    expect(text).toContain("Emergency/Famine");
  });

  it("returns an empty string when there is nothing to describe", () => {
    expect(buildFoodSecurityTelemetry({ national: null, states: [] })).toBe("");
  });
});
