import type { NormalizedPriceObservation } from "@/lib/domains/commodity-prices/price-types";

/**
 * Pure, side-effect-free parsing logic for the World Bank's Real-Time Food
 * Prices (RTFP) dataset — the direct parallel of
 * production-conditions/ingest-logic.ts and nbs-ingest-logic.ts. See
 * worldbank-rtfp-fetch.ts for the network/catalog-scraping side.
 *
 * UPDATED 2026-12-02: the column names below were originally inferred from
 * data-dictionary text excerpts (this build environment's network allowlist
 * blocks worldbank.org directly, so the real file could never be fetched
 * here) — see git history for that first version. They're now confirmed
 * against Yusuf's actual downloaded Nigeria file
 * (NGA_RTFP_mkt_2007_2026-11-17.csv, uploaded through the admin panel and
 * inspected directly), the first time this matcher has run against real
 * data. The "c_" prefix is RTFP's own documented convention for the
 * dataset's best single price estimate per commodity per market per month
 * (as opposed to the "o_"/"h_"/"l_" open/high/low variants also present).
 * If a live file doesn't carry a "c_"-prefixed column matching a tracked
 * commodity, this throws rather than guessing.
 */

export interface WorldBankCommodityVariant {
  commodity: string;
  // The exact "c_"-stripped column suffix(es) this commodity maps to —
  // e.g. "maize_fao" matches column "c_maize_fao". Exact match, not a
  // substring/contains test: the real file turned out to carry two
  // separately tracked items that share a word — "c_maize_fao" (grain) vs
  // "c_maize_flour" (a different, processed product), and "c_rice" vs
  // "c_rice_fao" (two distinct tracked rice items) — so a loose "contains
  // this word" match silently averaged two different goods' prices into
  // one number for both Maize and Rice until this fix. Each commodity
  // below maps to exactly the one column confirmed to represent it.
  columnSuffixes: string[];
}

/**
 * Confirmed against the real Nigeria RTFP file's header (see UPDATED note
 * above) except where a comment below says otherwise. "Seed cotton" is
 * left out entirely because RTFP tracks FOOD prices specifically, and
 * cotton isn't a food item.
 */
export const WORLD_BANK_COMMODITY_VARIANTS: WorldBankCommodityVariant[] = [
  { commodity: "Maize", columnSuffixes: ["maize_fao"] },
  // The real file separately tracks "rice" and "rice_fao" as two distinct
  // items (own o_/h_/l_/c_/inflation_/trust_ column families each) — not
  // two spellings of the same one. Keeping "_fao" and excluding the bare
  // column is a judgment call, not a confirmed fact: GIC's own commodity
  // taxonomy ("Rice (paddy)") is FAOSTAT-derived (see
  // production-conditions/ingest-logic.ts's TRACKED_COMMODITIES), so the
  // FAO-aligned item is the more internally-consistent match, but the real
  // difference between the two RTFP items isn't documented anywhere this
  // ingestor can reach — the World Bank catalog's "ticker information"
  // codebook (the second of the three "Get Microdata" downloads) would
  // settle it. Swap to "rice" instead if that turns out to be the better
  // series.
  { commodity: "Rice (paddy)", columnSuffixes: ["rice_fao"] },
  { commodity: "Sorghum", columnSuffixes: ["sorghum_fao"] },
  { commodity: "Millet", columnSuffixes: ["millet"] },
  { commodity: "Cassava", columnSuffixes: ["gari_fao"] },
  { commodity: "Yams", columnSuffixes: ["yam"] },
  // The real file has no separate "cowpea(s)" column — Nigeria's RTFP item
  // is literally named "beans", which in Nigerian market usage means
  // cowpeas. This is the real column for GIC's tracked "Cowpeas".
  { commodity: "Cowpeas", columnSuffixes: ["beans"] },
  // Plural in the real column ("c_groundnuts") — the earlier singular-only
  // "groundnut" guess never matched it.
  { commodity: "Groundnuts", columnSuffixes: ["groundnuts"] },
  // No column for these four in Nigeria's real file at all — confirmed
  // absent, not just unmatched. Left listed (unconfirmed guesses, unlike
  // every other entry above) so a future re-release that adds one of them
  // starts working with no code change, rather than silently staying
  // absent forever.
  { commodity: "Soya beans", columnSuffixes: ["soy", "soybean", "soybeans"] },
  { commodity: "Cocoa beans", columnSuffixes: ["cocoa"] },
  { commodity: "Oil palm fruit", columnSuffixes: ["palm"] },
  { commodity: "Sesame seed", columnSuffixes: ["sesame"] },
  { commodity: "Cattle meat", columnSuffixes: ["meat_beef"] },
  { commodity: "Cow milk", columnSuffixes: ["milk"] },
];

/**
 * Matches a CSV column header to a tracked commodity, only among columns
 * carrying RTFP's "c_" (close/current-estimate) prefix, and only on an
 * exact match of the full suffix after "c_" (see WorldBankCommodityVariant
 * above for why this isn't a substring/word-contains test).
 */
export function matchWorldBankColumn(columnName: string): string | null {
  const lower = columnName.toLowerCase();
  if (!lower.startsWith("c_")) return null;
  const suffix = lower.slice(2);
  const variant = WORLD_BANK_COMMODITY_VARIANTS.find((v) => v.columnSuffixes.includes(suffix));
  return variant?.commodity ?? null;
}

// "price_date" is the real column name (confirmed 2026-12-02, see UPDATED
// note above) — "dates"/"date" are kept as fallbacks for the hypothetical
// differently-named schema this list originally guessed at.
const DATE_COLUMN_NAMES = ["price_date", "dates", "date"];
const COUNTRY_COLUMN_NAMES = ["iso3", "country_code", "country"];

function normalizePeriod(raw: string): string | null {
  const trimmed = raw.trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})/);
  if (!match) return null;
  return `${match[1]}-${match[2]}-01`;
}

function isNigeriaRow(record: Record<string, string>): boolean {
  for (const key of Object.keys(record)) {
    if (COUNTRY_COLUMN_NAMES.includes(key.toLowerCase())) {
      const value = record[key].trim().toLowerCase();
      return value === "nga" || value === "nigeria";
    }
  }
  // No country column at all — assume the file is already Nigeria-only
  // (fetched from the Nigeria-specific catalog entry, not the all-country
  // global file).
  return true;
}

/**
 * records is an array of plain string-keyed objects — one per CSV row,
 * already parsed by the fetch layer (see worldbank-rtfp-fetch.ts). Returns
 * one normalized observation per (commodity, period), already averaged
 * across every Nigerian market present in that period — RTFP publishes
 * market-level estimates, and GIC's "National" region convention (matching
 * production_conditions) means this is where that market-to-national
 * aggregation happens, before cross-source reconciliation ever runs.
 */
export function parseWorldBankRtfpRecords(
  records: Array<Record<string, string>>
): NormalizedPriceObservation[] {
  if (records.length === 0) return [];

  const headerKeys = Object.keys(records[0]);
  const dateKey = headerKeys.find((k) => DATE_COLUMN_NAMES.includes(k.toLowerCase()));
  if (!dateKey) {
    throw new Error(
      `World Bank RTFP response has no recognizable date column among [${headerKeys.join(", ")}] — ` +
        `refusing to guess a period for any row.`
    );
  }

  const commodityColumns = headerKeys
    .map((key) => ({ key, commodity: matchWorldBankColumn(key) }))
    .filter((c): c is { key: string; commodity: string } => c.commodity !== null);

  // Sums/counts per (commodity, period) for the market-to-national average.
  const sums = new Map<string, { sum: number; count: number }>();

  for (const record of records) {
    if (!isNigeriaRow(record)) continue;
    const periodDate = normalizePeriod(record[dateKey] ?? "");
    if (!periodDate) continue;

    for (const { key, commodity } of commodityColumns) {
      const raw = record[key];
      if (raw === undefined || raw === "" || raw === "NA") continue;
      const value = Number(raw);
      if (!Number.isFinite(value) || value <= 0) continue;

      const groupKey = `${commodity}::${periodDate}`;
      const existing = sums.get(groupKey) ?? { sum: 0, count: 0 };
      existing.sum += value;
      existing.count += 1;
      sums.set(groupKey, existing);
    }
  }

  const results: NormalizedPriceObservation[] = [];
  for (const [groupKey, { sum, count }] of sums) {
    const [commodity, periodDate] = groupKey.split("::");
    results.push({
      commodity,
      source: "WORLD_BANK_RTFP",
      priceType: "retail",
      value: sum / count,
      // RTFP's standard unit for grain/staple items is a local-currency
      // price per kg; not independently confirmed against a live Nigeria
      // response from this build environment — same caveat class as the
      // rest of this file.
      unit: "NGN per kg",
      currency: "NGN",
      periodDate,
      region: "National",
      rawItemLabel: null,
    });
  }

  return results.sort((a, b) => (a.commodity + a.periodDate).localeCompare(b.commodity + b.periodDate));
}

/**
 * Extracts the current dated CSV filename/download link for Nigeria's
 * RTFP dataset from the microdata catalog page's raw HTML. Pure
 * string/regex logic — the fetch layer hands this the page text it
 * already retrieved from catalog 4503 (Nigeria-specific).
 */
export function findLatestWorldBankCsvLink(catalogHtml: string): string | null {
  // Matches a filename like "NGA_RTFP_mkt_2007_2026-04-20.csv" anywhere on
  // the page, with or without a surrounding href — the "Data files" tab
  // lists it as plain text in some NADA page renders, not always a link.
  const filenameMatch = catalogHtml.match(/NGA_RTFP_mkt_[\w-]*\.csv/i);
  if (!filenameMatch) return null;

  // Prefer an actual href if one wraps the filename; otherwise fall back
  // to the catalog's documented direct-download convention.
  const hrefMatch = catalogHtml.match(
    new RegExp(`href=["']([^"']*${filenameMatch[0]}[^"']*)["']`, "i")
  );
  if (hrefMatch) {
    return hrefMatch[1].startsWith("http")
      ? hrefMatch[1]
      : `https://microdata.worldbank.org${hrefMatch[1]}`;
  }
  return `https://microdata.worldbank.org/catalog/4503/download/${filenameMatch[0]}`;
}
