import { describe, expect, it } from "vitest";
import {
  buildCompactProductionTelemetry,
  buildProductionBriefPrompt,
  type ProductionBriefRow,
} from "@/lib/domains/production-conditions/brief-logic";
import { getCropCategory, getCropEmoji } from "@/lib/domains/production-conditions/crop-emoji";

describe("buildCompactProductionTelemetry", () => {
  it("groups rows by commodity and labels each metric", () => {
    const rows: ProductionBriefRow[] = [
      { commodity: "Maize", metric: "production_quantity", value: 12_000_000, unit: "t", year: 2023 },
      { commodity: "Maize", metric: "yield", value: 1.8, unit: "t/ha", year: 2023 },
    ];
    const text = buildCompactProductionTelemetry(rows);
    expect(text).toContain("Maize:");
    expect(text).toContain("production 12,000,000 t (2023)");
    expect(text).toContain("yield 1.8 t/ha (2023)");
  });

  it("sorts each metric's years newest first", () => {
    const rows: ProductionBriefRow[] = [
      { commodity: "Sorghum", metric: "production_quantity", value: 100, unit: "t", year: 2020 },
      { commodity: "Sorghum", metric: "production_quantity", value: 200, unit: "t", year: 2022 },
      { commodity: "Sorghum", metric: "production_quantity", value: 300, unit: "t", year: 2023 },
    ];
    const text = buildCompactProductionTelemetry(rows);
    expect(text).toContain("300 t (2023), 200 t (2022), 100 t (2020)");
  });

  // FIXED 2026-11-28: this used to assert the opposite — that only the two
  // most recent years survived — which was the exact bug behind scenario
  // and AI-synthesis text citing only "2024 vs 2023" regardless of how
  // much FAOSTAT history (2000-2026) the database actually held. See the
  // MAX_YEARS_PER_METRIC comment in brief-logic.ts.
  it("keeps the full history per metric, not just the latest year or two", () => {
    const rows: ProductionBriefRow[] = Array.from({ length: 20 }, (_, i) => ({
      commodity: "Sorghum",
      metric: "production_quantity" as const,
      value: i,
      unit: "t",
      year: 2000 + i,
    }));
    const text = buildCompactProductionTelemetry(rows);
    expect(text).toContain("19 t (2019)");
    expect(text).toContain("0 t (2000)");
  });

  it("handles multiple commodities independently", () => {
    const rows: ProductionBriefRow[] = [
      { commodity: "Maize", metric: "production_quantity", value: 1, unit: "t", year: 2023 },
      { commodity: "Cassava", metric: "production_quantity", value: 2, unit: "t", year: 2023 },
    ];
    const text = buildCompactProductionTelemetry(rows);
    expect(text).toContain("Maize:");
    expect(text).toContain("Cassava:");
  });

  it("returns an empty string for no rows", () => {
    expect(buildCompactProductionTelemetry([])).toBe("");
  });

  it("labels the livestock-only stocks and producing_animals_slaughtered metrics", () => {
    const rows: ProductionBriefRow[] = [
      { commodity: "Cattle meat", metric: "stocks", value: 20_000_000, unit: "Head", year: 2023 },
      {
        commodity: "Cattle meat",
        metric: "producing_animals_slaughtered",
        value: 1_200_000,
        unit: "Head",
        year: 2023,
      },
    ];
    const text = buildCompactProductionTelemetry(rows);
    expect(text).toContain("stocks 20,000,000 Head (2023)");
    expect(text).toContain("producing animals/slaughtered 1,200,000 Head (2023)");
  });
});

describe("buildProductionBriefPrompt", () => {
  it("embeds the compact telemetry text in the prompt", () => {
    const prompt = buildProductionBriefPrompt("Maize: production 1 t (2023)");
    expect(prompt).toContain("Maize: production 1 t (2023)");
    expect(prompt.toLowerCase()).toContain("never invent");
  });
});

describe("getCropEmoji", () => {
  it("returns a mapped emoji for a tracked commodity", () => {
    expect(getCropEmoji("Maize")).toBe("\u{1F33D}");
  });
  it("falls back to a default emoji for an unmapped commodity", () => {
    expect(getCropEmoji("Quinoa")).toBe("\u{1F331}");
  });
});

describe("getCropCategory", () => {
  it("categorizes known commodities", () => {
    expect(getCropCategory("Maize")).toBe("Cereals");
    expect(getCropCategory("Cassava")).toBe("Roots & tubers");
    expect(getCropCategory("Cattle meat")).toBe("Livestock products");
  });
  it("falls back to Other for an unmapped commodity", () => {
    expect(getCropCategory("Quinoa")).toBe("Other");
  });
});
