import { describe, expect, it } from "vitest";
import {
  reconcileCommodityPrices,
  priceTypeForSource,
  normalizeManualCommodityEntry,
  buildCompactPriceTelemetry,
  groupReconciledByCommodity,
  describeVariant,
  type NormalizedPriceObservation,
  type ReconciledCommodityPrice,
} from "@/lib/domains/commodity-prices/price-types";

function reconciled(
  partial: Partial<ReconciledCommodityPrice> & { commodity: string }
): ReconciledCommodityPrice {
  return {
    priceType: "retail",
    unit: "NGN per kg",
    currency: "NGN",
    region: "National",
    periodDate: "2026-01-01",
    observations: [],
    average: null,
    ...partial,
  };
}

function obs(partial: Partial<NormalizedPriceObservation> & { commodity: string }): NormalizedPriceObservation {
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

describe("priceTypeForSource", () => {
  it("treats NBS and World Bank RTFP as retail", () => {
    expect(priceTypeForSource("NBS")).toBe("retail");
    expect(priceTypeForSource("WORLD_BANK_RTFP")).toBe("retail");
  });
  it("treats AFEX as exchange_spot", () => {
    expect(priceTypeForSource("AFEX")).toBe("exchange_spot");
  });
  it("defaults an unrecognized/OTHER source to retail rather than dropping it", () => {
    expect(priceTypeForSource("OTHER")).toBe("retail");
  });
});

describe("normalizeManualCommodityEntry", () => {
  it("maps a manual AFEX entry's price_type via priceTypeForSource", () => {
    const normalized = normalizeManualCommodityEntry({
      entryDate: "2026-03-01",
      payload: {
        commodity: "Rice (paddy)",
        market: "National average",
        price: 345.32,
        unit: "kg",
        currency: "NGN",
        source: "AFEX",
      },
    });
    expect(normalized.priceType).toBe("exchange_spot");
    expect(normalized.value).toBe(345.32);
    expect(normalized.region).toBe("National average");
    expect(normalized.sourceNote).toBeNull();
  });

  it("carries a manual entry's sourceNote through (added 2026-11-28)", () => {
    const normalized = normalizeManualCommodityEntry({
      entryDate: "2026-01-01",
      payload: {
        commodity: "Ginger",
        market: "National average",
        price: 12_070_000,
        unit: "tonne",
        currency: "NGN",
        source: "AFEX",
      },
      sourceNote: "AFEX 2026 Wet Season Crop Production Report p.32 - 2025/2026 season peak",
    });
    expect(normalized.sourceNote).toBe(
      "AFEX 2026 Wet Season Crop Production Report p.32 - 2025/2026 season peak"
    );
  });
});

describe("reconcileCommodityPrices", () => {
  it("averages two retail sources reporting the same commodity/unit/region", () => {
    const result = reconcileCommodityPrices([
      obs({ commodity: "Rice (paddy)", source: "NBS", value: 1200, periodDate: "2026-04-01" }),
      obs({ commodity: "Rice (paddy)", source: "WORLD_BANK_RTFP", value: 1300, periodDate: "2026-04-01" }),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].average).toBeCloseTo(1250);
    expect(result[0].observations).toHaveLength(2);
  });

  it("never averages a retail observation with an exchange_spot one, even for the same commodity", () => {
    const result = reconcileCommodityPrices([
      obs({ commodity: "Rice (paddy)", source: "NBS", priceType: "retail", value: 1200 }),
      obs({ commodity: "Rice (paddy)", source: "AFEX", priceType: "exchange_spot", value: 345, region: "National average" }),
    ]);
    expect(result).toHaveLength(2);
    for (const group of result) {
      expect(group.average).toBeNull();
      expect(group.observations).toHaveLength(1);
    }
  });

  it("leaves average null when only one source reports a commodity", () => {
    const result = reconcileCommodityPrices([obs({ commodity: "Yams", source: "NBS", value: 500 })]);
    expect(result).toHaveLength(1);
    expect(result[0].average).toBeNull();
  });

  it("keeps only the most recent observation per source within a group", () => {
    const result = reconcileCommodityPrices([
      obs({ commodity: "Maize", source: "NBS", value: 100, periodDate: "2026-01-01" }),
      obs({ commodity: "Maize", source: "NBS", value: 200, periodDate: "2026-03-01" }),
      obs({ commodity: "Maize", source: "WORLD_BANK_RTFP", value: 300, periodDate: "2026-02-01" }),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].observations).toHaveLength(2);
    const nbsObs = result[0].observations.find((o) => o.source === "NBS");
    expect(nbsObs?.value).toBe(200); // the March observation, not January's
    expect(result[0].average).toBeCloseTo(250); // (200 + 300) / 2
    expect(result[0].periodDate).toBe("2026-03-01");
  });

  it("never groups observations with different units together", () => {
    const result = reconcileCommodityPrices([
      obs({ commodity: "Sorghum", source: "NBS", value: 100, unit: "NGN per kg" }),
      obs({ commodity: "Sorghum", source: "WORLD_BANK_RTFP", value: 50000, unit: "NGN per tonne" }),
    ]);
    expect(result).toHaveLength(2);
    expect(result.every((g) => g.average === null)).toBe(true);
  });

  it("returns results sorted by commodity name", () => {
    const result = reconcileCommodityPrices([
      obs({ commodity: "Yams", source: "NBS", value: 500 }),
      obs({ commodity: "Cowpeas", source: "NBS", value: 700 }),
    ]);
    expect(result.map((g) => g.commodity)).toEqual(["Cowpeas", "Yams"]);
  });
});

describe("buildCompactPriceTelemetry", () => {
  it("groups observations by source, sorted alphabetically", () => {
    const text = buildCompactPriceTelemetry([
      obs({ commodity: "Maize", source: "WORLD_BANK_RTFP", value: 500, periodDate: "2026-11-01" }),
      obs({ commodity: "Maize", source: "NBS", value: 480, periodDate: "2026-11-01" }),
    ]);
    const nbsLine = text.split("\n").findIndex((l) => l.startsWith("NBS:"));
    const wbLine = text.split("\n").findIndex((l) => l.startsWith("WORLD_BANK_RTFP:"));
    expect(nbsLine).toBeGreaterThanOrEqual(0);
    expect(wbLine).toBeGreaterThan(nbsLine);
  });

  it("sorts each source's own periods newest-first", () => {
    const text = buildCompactPriceTelemetry([
      obs({ commodity: "Maize", source: "NBS", value: 100, periodDate: "2026-07-01" }),
      obs({ commodity: "Maize", source: "NBS", value: 200, periodDate: "2026-09-01" }),
      obs({ commodity: "Maize", source: "NBS", value: 300, periodDate: "2026-08-01" }),
      obs({ commodity: "Maize", source: "NBS", value: 400, periodDate: "2026-10-01" }),
      obs({ commodity: "Maize", source: "NBS", value: 500, periodDate: "2026-11-01" }),
    ]);
    const nbsLine = text.split("\n").find((l) => l.startsWith("NBS:"))!;
    expect(nbsLine.indexOf("2026-11-01")).toBeLessThan(nbsLine.indexOf("2026-10-01"));
  });

  // RETUNED 2026-11-28 alongside the MAX_PERIODS_PER_SOURCE fix: this used
  // to assert the old hard 4-period cap. A real AFEX extract routinely has
  // 5-7 dated points per commodity (season opening/peak/closing across two
  // seasons), so this now proves the full history survives instead.
  it("keeps every period for a source, not just the latest few", () => {
    const text = buildCompactPriceTelemetry([
      obs({ commodity: "Ginger", source: "AFEX", value: 6_890_000, periodDate: "2024-10-01" }),
      obs({ commodity: "Ginger", source: "AFEX", value: 14_880_000, periodDate: "2025-06-01" }),
      obs({ commodity: "Ginger", source: "AFEX", value: 8_840_000, periodDate: "2025-09-01" }),
      obs({ commodity: "Ginger", source: "AFEX", value: 7_670_000, periodDate: "2025-10-01" }),
      obs({ commodity: "Ginger", source: "AFEX", value: 12_070_000, periodDate: "2026-01-01" }),
      obs({ commodity: "Ginger", source: "AFEX", value: 8_140_000, periodDate: "2026-09-01" }),
    ]);
    const afexLine = text.split("\n").find((l) => l.startsWith("AFEX:"))!;
    for (const date of [
      "2024-10-01",
      "2025-06-01",
      "2025-09-01",
      "2025-10-01",
      "2026-01-01",
      "2026-09-01",
    ]) {
      expect(afexLine).toContain(date);
    }
  });

  it("appends a period's sourceNote when present, truncating an unusually long one", () => {
    const short = buildCompactPriceTelemetry([
      obs({
        commodity: "Maize",
        source: "AFEX",
        value: 348_143,
        unit: "tonne",
        periodDate: "2025-12-01",
        sourceNote: "AFEX 2026 Wet Season Crop Production Report p.28 - domestic price, down 40.6% y/y",
      }),
    ]);
    expect(short).toContain(
      "— AFEX 2026 Wet Season Crop Production Report p.28 - domestic price, down 40.6% y/y"
    );

    const long = buildCompactPriceTelemetry([
      obs({
        commodity: "Maize",
        source: "AFEX",
        value: 348_143,
        periodDate: "2025-12-01",
        sourceNote: "x".repeat(200),
      }),
    ]);
    const afexLine = long.split("\n").find((l) => l.startsWith("AFEX:"))!;
    expect(afexLine).toContain("…");
    expect(afexLine.length).toBeLessThan(300);
  });

  it("omits the dash-note suffix entirely when sourceNote is absent", () => {
    const text = buildCompactPriceTelemetry([
      obs({ commodity: "Maize", source: "NBS", value: 500, periodDate: "2026-11-01" }),
    ]);
    expect(text).not.toContain("—");
  });

  it("includes currency, value and unit per period", () => {
    const text = buildCompactPriceTelemetry([
      obs({ commodity: "Rice", source: "NBS", value: 1234.5, unit: "NGN per kg", currency: "NGN", periodDate: "2026-11-01" }),
    ]);
    expect(text).toContain("NGN 1,234.5/NGN per kg (2026-11-01)");
  });

  it("returns an empty string for no observations", () => {
    expect(buildCompactPriceTelemetry([])).toBe("");
  });
});

// Task #109 (added 2026-12-04): redesigning the commodity-prices listing
// from one row per reconciled group into one card per commodity with a
// source/variant selector.
describe("groupReconciledByCommodity", () => {
  it("groups multiple reconciled variants of the same commodity under one card", () => {
    const cards = groupReconciledByCommodity([
      reconciled({ commodity: "Maize", priceType: "retail" }),
      reconciled({ commodity: "Maize", priceType: "exchange_spot" }),
      reconciled({ commodity: "Rice", priceType: "retail" }),
    ]);
    expect(cards).toHaveLength(2);
    const maizeCard = cards.find((c) => c.commodity === "Maize")!;
    expect(maizeCard.variants).toHaveLength(2);
  });

  it("orders variants with retail (National) first, exchange_spot last", () => {
    const cards = groupReconciledByCommodity([
      reconciled({ commodity: "Maize", priceType: "exchange_spot", region: "National average" }),
      reconciled({ commodity: "Maize", priceType: "farmgate" }),
      reconciled({ commodity: "Maize", priceType: "retail" }),
    ]);
    const [maizeCard] = cards;
    expect(maizeCard.variants.map((v) => v.priceType)).toEqual([
      "retail",
      "farmgate",
      "exchange_spot",
    ]);
  });

  it("prefers a National-region variant over a same-priceType non-National one", () => {
    const cards = groupReconciledByCommodity([
      reconciled({ commodity: "Yams", priceType: "retail", region: "Lagos" }),
      reconciled({ commodity: "Yams", priceType: "retail", region: "National" }),
    ]);
    expect(cards[0].variants[0].region).toBe("National");
  });

  it("returns cards sorted by commodity name", () => {
    const cards = groupReconciledByCommodity([
      reconciled({ commodity: "Yams" }),
      reconciled({ commodity: "Cowpeas" }),
    ]);
    expect(cards.map((c) => c.commodity)).toEqual(["Cowpeas", "Yams"]);
  });

  it("returns an empty array for no reconciled groups", () => {
    expect(groupReconciledByCommodity([])).toEqual([]);
  });
});

describe("describeVariant", () => {
  it("labels a National retail variant as just 'Retail'", () => {
    expect(describeVariant(reconciled({ commodity: "Maize", priceType: "retail", region: "National" }))).toBe(
      "Retail"
    );
  });

  it("labels exchange_spot as 'Exchange spot'", () => {
    expect(
      describeVariant(
        reconciled({ commodity: "Maize", priceType: "exchange_spot", region: "National average" })
      )
    ).toBe("Exchange spot · National average");
  });

  it("appends a non-National region", () => {
    expect(
      describeVariant(reconciled({ commodity: "Yams", priceType: "wholesale", region: "Lagos" }))
    ).toBe("Wholesale · Lagos");
  });
});
