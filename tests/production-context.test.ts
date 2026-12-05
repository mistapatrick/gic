import { describe, expect, it } from "vitest";
import { summarizeProductionContext } from "@/lib/domains/production-conditions/production-context";
import type { ProductionBriefRow } from "@/lib/domains/production-conditions/brief-logic";

describe("summarizeProductionContext", () => {
  it("returns a no-data message for an empty row list", () => {
    const text = summarizeProductionContext([], "Maize");
    expect(text.toLowerCase()).toContain("no recorded production-conditions data");
    expect(text).toContain("Maize");
  });

  it("renders the commodity's full production history via the shared formatter", () => {
    const rows: ProductionBriefRow[] = [
      { commodity: "Maize", metric: "production_quantity", value: 12_000_000, unit: "t", year: 2024 },
      { commodity: "Maize", metric: "production_quantity", value: 11_000_000, unit: "t", year: 2023 },
      { commodity: "Maize", metric: "yield", value: 1.9, unit: "t/ha", year: 2024 },
    ];
    const text = summarizeProductionContext(rows, "Maize");
    expect(text).toContain("Maize");
    expect(text).toContain("production 12,000,000 t (2024), 11,000,000 t (2023)");
    expect(text).toContain("yield 1.9 t/ha (2024)");
    expect(text).toContain("National");
  });
});
