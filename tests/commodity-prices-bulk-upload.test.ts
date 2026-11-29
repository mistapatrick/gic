import { describe, expect, it } from "vitest";
import { parseCommodityPriceBulkCsv } from "@/lib/domains/commodity-prices/bulk-entry-upload";

// A trimmed version of the real AFEX extract this feature was built
// against (the user's own "c9f548fe-afex-2026-wet-season-prices-extract.csv")
// — kept here rather than importing a fixture file so this test has no
// external dependency. Deliberately keeps the embedded comma inside a
// quoted source_note field (row 2 below), since that's exactly the case a
// naive split(",") parser would get wrong and csv-parse should not. Row 4
// is the file's own genuine authoring slip — an UNQUOTED comma inside the
// commodity name ("Paddy Rice (local short-grain, retail)") — kept
// verbatim (not "fixed" in this fixture) because it's exactly the case
// that drove this parser's raw-array, check-field-count-first design; see
// the malformed-row test below.
const REAL_SHAPE_CSV = `entry_date,commodity,market,price,unit,currency,source,source_note
2025-12-01,Maize,National average,348143,tonne,NGN,AFEX,"AFEX 2026 Wet Season Crop Production Report p.28 - domestic price, down 40.6% y/y"
2026-01-01,Maize (import parity),National average,487228,tonne,NGN,AFEX,"AFEX 2026 Wet Season Crop Production Report p.28 - import parity price"
2025-12-01,Paddy Rice (local short-grain, retail),National average,1845,kg,NGN,AFEX,"AFEX 2026 Wet Season Crop Production Report p.12 (citing NBS Selected Food Prices Watch)"
2025-05-01,Soybean,National average,1001452,tonne,NGN,AFEX,"AFEX 2026 Wet Season Crop Production Report p.30"
`;

describe("parseCommodityPriceBulkCsv", () => {
  it("parses the well-formed rows of the real AFEX extract, including a quoted source_note with an embedded comma", () => {
    const { rows } = parseCommodityPriceBulkCsv(REAL_SHAPE_CSV);
    expect(rows).toHaveLength(3); // the 4th row (unquoted comma) is skipped — see below

    const maize = rows[0];
    expect(maize.entryDate).toBe("2025-12-01");
    expect(maize.payload.commodity).toBe("Maize");
    expect(maize.payload.price).toBe(348143);
    expect(maize.payload.source).toBe("AFEX");
    expect(maize.sourceNote).toBe(
      "AFEX 2026 Wet Season Crop Production Report p.28 - domestic price, down 40.6% y/y"
    );
  });

  // This is the real bug this parser's raw-array design exists to catch:
  // "Paddy Rice (local short-grain, retail)" has an unquoted comma, so the
  // row has 9 raw fields against an 8-column header. Confirmed directly
  // (before this fix existed) that csv-parse's columns:true convenience
  // mode does NOT error on this — it silently shifts every value from
  // "market" onward one column to the right and drops the row's real
  // source_note entirely, with nothing in the parse result signaling a
  // problem. This must be caught and skipped, never silently written with
  // shifted values in the wrong columns.
  it("detects and skips a row with an unquoted comma instead of silently shifting its columns", () => {
    const { rows, skipped } = parseCommodityPriceBulkCsv(REAL_SHAPE_CSV);
    expect(rows.find((r) => r.payload.commodity?.toString().includes("Paddy Rice"))).toBeUndefined();
    const paddyRiceSkip = skipped.find((s) => s.rowNumber === 4);
    expect(paddyRiceSkip).toBeDefined();
    expect(paddyRiceSkip?.reason).toMatch(/field|comma/i);
  });

  it("treats an import-parity variant as its own distinct commodity string, not a duplicate", () => {
    const { rows } = parseCommodityPriceBulkCsv(REAL_SHAPE_CSV);
    const commodities = rows.map((r) => r.payload.commodity);
    expect(commodities).toContain("Maize");
    expect(commodities).toContain("Maize (import parity)");
  });

  it("1-based row numbers count the header as row 1, so the first data row is row 2 (and keep counting correctly across a skipped row)", () => {
    const { rows } = parseCommodityPriceBulkCsv(REAL_SHAPE_CSV);
    expect(rows[0].rowNumber).toBe(2); // Maize
    expect(rows[1].rowNumber).toBe(3); // Maize (import parity)
    expect(rows[2].rowNumber).toBe(5); // Soybean — row 4 (Paddy Rice) was skipped
  });

  it("applies the payload schema's own defaults when market/currency are blank", () => {
    const csv =
      "entry_date,commodity,market,price,unit,currency,source,source_note\n" +
      "2026-01-01,Sesame,,950000,tonne,,AFEX,\n";
    const { rows, skipped } = parseCommodityPriceBulkCsv(csv);
    expect(skipped).toHaveLength(0);
    expect(rows[0].payload.market).toBe("National average");
    expect(rows[0].payload.currency).toBe("NGN");
    expect(rows[0].sourceNote).toBeUndefined();
  });

  it("uppercases a lowercase/mixed-case source before validating against the enum", () => {
    const csv =
      "entry_date,commodity,market,price,unit,currency,source,source_note\n" +
      "2026-01-01,Sorghum,National average,400000,tonne,NGN,afex,\n";
    const { rows, skipped } = parseCommodityPriceBulkCsv(csv);
    expect(skipped).toHaveLength(0);
    expect(rows[0].payload.source).toBe("AFEX");
  });

  it("skips a row with a non-numeric price and gives a clear reason", () => {
    const csv =
      "entry_date,commodity,market,price,unit,currency,source,source_note\n" +
      "2026-01-01,Cocoa,National average,not-a-number,tonne,NGN,AFEX,\n";
    const { rows, skipped } = parseCommodityPriceBulkCsv(csv);
    expect(rows).toHaveLength(0);
    expect(skipped).toHaveLength(1);
    expect(skipped[0].rowNumber).toBe(2);
    expect(skipped[0].reason.toLowerCase()).toContain("number");
  });

  it("skips a row with a negative price", () => {
    const csv =
      "entry_date,commodity,market,price,unit,currency,source,source_note\n" +
      "2026-01-01,Cocoa,National average,-5,tonne,NGN,AFEX,\n";
    const { skipped } = parseCommodityPriceBulkCsv(csv);
    expect(skipped).toHaveLength(1);
  });

  it("skips a row with an unrecognized source", () => {
    const csv =
      "entry_date,commodity,market,price,unit,currency,source,source_note\n" +
      "2026-01-01,Cocoa,National average,500000,tonne,NGN,MADE_UP_SOURCE,\n";
    const { skipped } = parseCommodityPriceBulkCsv(csv);
    expect(skipped).toHaveLength(1);
  });

  it("skips a row with a malformed entry_date", () => {
    const csv =
      "entry_date,commodity,market,price,unit,currency,source,source_note\n" +
      "01-01-2026,Cocoa,National average,500000,tonne,NGN,AFEX,\n";
    const { skipped } = parseCommodityPriceBulkCsv(csv);
    expect(skipped).toHaveLength(1);
  });

  it("skips a row with a missing commodity", () => {
    const csv =
      "entry_date,commodity,market,price,unit,currency,source,source_note\n" +
      "2026-01-01,,National average,500000,tonne,NGN,AFEX,\n";
    const { skipped } = parseCommodityPriceBulkCsv(csv);
    expect(skipped).toHaveLength(1);
  });

  it("processes valid rows even when other rows in the same file are invalid", () => {
    const csv =
      "entry_date,commodity,market,price,unit,currency,source,source_note\n" +
      "2026-01-01,Cocoa,National average,500000,tonne,NGN,AFEX,\n" +
      "2026-01-01,BadRow,National average,not-a-number,tonne,NGN,AFEX,\n" +
      "2026-02-01,Sesame,National average,950000,tonne,NGN,AFEX,\n";
    const { rows, skipped } = parseCommodityPriceBulkCsv(csv);
    expect(rows).toHaveLength(2);
    expect(skipped).toHaveLength(1);
    expect(skipped[0].rowNumber).toBe(3);
  });

  it("throws a clear error when a required header is missing (the FAOSTAT-shape mismatch this was built for)", () => {
    const wrongShapeCsv = "Y2020,Y2021,Y2022\n100,200,300\n";
    expect(() => parseCommodityPriceBulkCsv(wrongShapeCsv)).toThrow(/missing required column/i);
  });

  it("throws a clear error for a file with no data rows", () => {
    const headerOnly = "entry_date,commodity,market,price,unit,currency,source,source_note\n";
    expect(() => parseCommodityPriceBulkCsv(headerOnly)).toThrow(/no data rows/i);
  });
});
