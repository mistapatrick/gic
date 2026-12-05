import { describe, expect, it } from "vitest";
import { summarizeCommodityPriceContext } from "@/lib/domains/commodity-prices/price-context";
import type { NormalizedPriceObservation } from "@/lib/domains/commodity-prices/price-types";

function obs(
  partial: Partial<NormalizedPriceObservation> & { commodity: string }
): NormalizedPriceObservation {
  return {
    source: "NBS",
    priceType: "retail",
    value: 0,
    unit: "NGN per kg",
    currency: "NGN",
    periodDate: "2026-01-01",
    region: "National",
    ...partial,
  };
}

describe("summarizeCommodityPriceContext", () => {
  it("returns a no-data message for an empty observation list", () => {
    const text = summarizeCommodityPriceContext([], "Maize");
    expect(text.toLowerCase()).toContain("no recorded price observations");
    expect(text).toContain("Maize");
  });

  it("groups by priceType and renders each group via the shared per-source formatter", () => {
    const text = summarizeCommodityPriceContext(
      [
        obs({ commodity: "Maize", priceType: "retail", source: "NBS", value: 500, region: "North-West" }),
        obs({ commodity: "Maize", priceType: "retail", source: "NBS", value: 520, region: "South-East" }),
        obs({ commodity: "Maize", priceType: "exchange_spot", source: "AFEX", value: 600000, unit: "NGN per tonne" }),
      ],
      "Maize"
    );
    expect(text).toContain("retail price, all regions/sources:");
    expect(text).toContain("exchange_spot price, all regions/sources:");
    expect(text).toContain("NBS:");
    expect(text).toContain("AFEX:");
  });

  // The whole reason this groups by priceType rather than flattening
  // everything under one undifferentiated list: retail and exchange_spot
  // are structurally different measurements (see price-types.ts's
  // priceTypeForSource comment) and must never be blended the way regions
  // safely can be.
  it("keeps retail and exchange_spot in separate sections rather than merging their figures", () => {
    const text = summarizeCommodityPriceContext(
      [
        obs({ commodity: "Rice", priceType: "retail", source: "NBS", value: 450 }),
        obs({ commodity: "Rice", priceType: "exchange_spot", source: "AFEX", value: 520000, unit: "NGN per tonne" }),
      ],
      "Rice"
    );
    const retailSectionIndex = text.indexOf("retail price");
    const exchangeSectionIndex = text.indexOf("exchange_spot price");
    expect(retailSectionIndex).toBeGreaterThanOrEqual(0);
    expect(exchangeSectionIndex).toBeGreaterThanOrEqual(0);
    // Each section's own NBS:/AFEX: line should not spill the other
    // priceType's source into it.
    const retailSection = text.slice(retailSectionIndex, exchangeSectionIndex);
    expect(retailSection).toContain("NBS:");
    expect(retailSection).not.toContain("AFEX:");
  });

  it("rolls multiple regions up together within one priceType section", () => {
    const text = summarizeCommodityPriceContext(
      [
        obs({ commodity: "Sorghum", source: "NBS", region: "North-West", periodDate: "2026-02-01", value: 300 }),
        obs({ commodity: "Sorghum", source: "NBS", region: "North-East", periodDate: "2026-01-01", value: 310 }),
      ],
      "Sorghum"
    );
    // Both observations fold into the same "NBS:" line (region is not used
    // to split sections) — matching national-weather-context.ts's own
    // national rollup approach.
    const nbsLineCount = (text.match(/NBS:/g) ?? []).length;
    expect(nbsLineCount).toBe(1);
  });
});
