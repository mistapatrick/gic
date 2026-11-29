import "server-only";
import { parse } from "csv-parse/sync";
import { validateManualEntrySubmission } from "@/lib/domains/manual-entries/submission";
import { writeManualEntry, type ManualEntryRole } from "@/lib/domains/manual-entries/submit";
import type { getSupabaseServerClient } from "@/lib/supabase/server";

/**
 * ADDED 2026-11-28: super-admin bulk CSV upload for commodity_prices manual
 * entries — the second manual-entry domain to get a bulk path, mirroring
 * production_conditions' existing one (bulk-ingest-logic.ts,
 * bulk-backfill.ts, the admin bulk-upload route/panel). Built directly in
 * response to the user trying to upload a real AFEX price extract through
 * the FAOSTAT bulk uploader and getting "no Y#### year columns and no
 * Year column found" — a genuinely different domain's parser rejecting a
 * genuinely different domain's file, not a bug in either parser. Before
 * this, commodity_prices only had a single-row manual-entry form
 * (CommodityPriceEntryForm.tsx), which is fine for one observation at a
 * time but not for a 20+ row extract pulled from a report.
 *
 * Deliberately a plain CSV (not a .zip like production_conditions' bulk
 * path) — these are manually curated extracts a staffer builds from a
 * published report, not a large automated export, so there's no download
 * step and no realistic size that would need compressing.
 *
 * Expected header: entry_date, commodity, market, price, unit, currency,
 * source, source_note — exactly the shape of the AFEX price extract this
 * was built against. entry_date, commodity, price, unit, and source are
 * required; market, currency, and source_note are optional and, when a
 * row leaves the cell blank, fall back to CommodityPriceEntryPayloadSchema's
 * own defaults (market: "National average", currency: "NGN") exactly as
 * an empty field on the single-row form would. Every row is independently
 * validated through the same validateManualEntrySubmission() the single-row
 * form's own API route uses — a row this module accepts is, by
 * construction, a row the form would also have accepted.
 */

export interface ParsedBulkPriceRow {
  /** 1-based row number counting the header as row 1, so a data row's
   * number matches the line a human would count in a spreadsheet or text
   * editor — makes a skip message directly actionable ("row 5 ..."). */
  rowNumber: number;
  entryDate: string;
  sourceNote?: string;
  payload: Record<string, unknown>;
}

export interface SkippedBulkPriceRow {
  rowNumber: number;
  reason: string;
  raw: Record<string, string>;
}

export interface ParsedBulkPriceCsv {
  rows: ParsedBulkPriceRow[];
  skipped: SkippedBulkPriceRow[];
}

const REQUIRED_HEADERS = ["entry_date", "commodity", "price", "unit", "source"] as const;

/**
 * Pure, side-effect-free CSV parsing + per-row validation — no Supabase, no
 * NextRequest, same discipline as every other "parse*"/"validate*" pure
 * function in this codebase (see tests/commodity-prices-bulk-upload.test.ts).
 * Does not write anything; see writeCommodityPriceBulkEntries below for the
 * I/O half.
 *
 * Deliberately parses in RAW ARRAY mode (columns: false) rather than
 * csv-parse's columns:true convenience mode, found necessary against the
 * exact real file this was built against: one of its rows has an unquoted
 * comma inside a free-text value ("Paddy Rice (local short-grain, retail)"
 * — a genuine authoring slip in a manually curated extract, not something
 * to assume won't happen again). With columns:true + relax_column_count,
 * csv-parse SILENTLY shifts every value after the malformed field one
 * column to the right and truncates whatever falls off the end, rather
 * than reporting a problem — confirmed directly: that one row's "market"
 * field ended up holding "National average" rightfully header to "price",
 * and the genuine source_note value was dropped entirely, with nothing
 * about the parse result signaling that anything had gone wrong. Reading
 * raw arrays lets this function check each row's actual field count
 * against the header's before ever naming the columns, so a misaligned
 * row is always caught and skipped with a clear reason rather than risking
 * a shifted-but-still-technically-valid row being silently written with
 * wrong values in the wrong fields.
 */
export function parseCommodityPriceBulkCsv(csvText: string): ParsedBulkPriceCsv {
  const rawRows = parse(csvText, {
    columns: false,
    skip_empty_lines: true,
    relax_column_count: true,
  }) as string[][];

  if (rawRows.length === 0) {
    throw new Error("CSV file has no data rows (only a header, or the file is empty).");
  }

  const header = rawRows[0].map((h) => h.trim());
  const missingHeaders = REQUIRED_HEADERS.filter((h) => !header.includes(h));
  if (missingHeaders.length > 0) {
    throw new Error(
      `Commodity-price bulk CSV is missing required column${missingHeaders.length === 1 ? "" : "s"} ` +
        `${missingHeaders.map((h) => `"${h}"`).join(", ")} — columns present: ${header.join(", ")}. ` +
        'Expected header: entry_date, commodity, market, price, unit, currency, source, source_note ' +
        "(market, currency, and source_note are optional)."
    );
  }

  const dataRows = rawRows.slice(1);
  if (dataRows.length === 0) {
    throw new Error("CSV file has no data rows (only a header, or the file is empty).");
  }

  const rows: ParsedBulkPriceRow[] = [];
  const skipped: SkippedBulkPriceRow[] = [];

  dataRows.forEach((fields, index) => {
    const rowNumber = index + 2; // +1 for 0-based index, +1 for the header row

    if (fields.length !== header.length) {
      skipped.push({
        rowNumber,
        reason:
          `Row has ${fields.length} field${fields.length === 1 ? "" : "s"}, but the header has ` +
          `${header.length} — check for an unquoted comma or an unescaped quote inside a value ` +
          "on this row (commodity names with a comma, like \"Paddy Rice (local, retail)\", must " +
          'be wrapped in double quotes: "Paddy Rice (local, retail)").',
        raw: {},
      });
      return;
    }

    const record: Record<string, string> = {};
    header.forEach((key, i) => {
      record[key] = fields[i];
    });

    const entryDate = record.entry_date?.trim() ?? "";
    const sourceNoteRaw = record.source_note?.trim();
    const sourceNote = sourceNoteRaw ? sourceNoteRaw : undefined;

    // Coerce what a CSV can only give us as strings into the types the
    // payload schema actually expects. An empty optional field is omitted
    // entirely (not passed as "") so the schema's own .default(...) kicks
    // in, exactly like leaving a field blank on the single-row form.
    const rawPayload: Record<string, unknown> = {
      commodity: record.commodity?.trim(),
      unit: record.unit?.trim(),
      source: record.source?.trim().toUpperCase(),
      price: record.price?.trim() === "" || record.price === undefined ? NaN : Number(record.price),
    };
    const market = record.market?.trim();
    if (market) rawPayload.market = market;
    const currency = record.currency?.trim();
    if (currency) rawPayload.currency = currency;

    const validation = validateManualEntrySubmission({
      domain: "commodity_prices",
      entryDate,
      sourceNote,
      payload: rawPayload,
    });

    if (!validation.ok || !validation.data) {
      skipped.push({ rowNumber, reason: validation.error ?? "Invalid row", raw: record });
      return;
    }

    rows.push({
      rowNumber,
      entryDate: validation.data.entryDate,
      sourceNote: validation.data.sourceNote,
      payload: validation.data.payload,
    });
  });

  return { rows, skipped };
}

export interface BulkPriceWriteResult {
  rowsWritten: number;
  rowsSkipped: SkippedBulkPriceRow[];
}

/**
 * The I/O half: parses, then writes every valid row via the same
 * writeManualEntry() the single-row form's route calls, in sequence (these
 * files are tens to low hundreds of rows at most — a manually curated
 * extract, not a FAOSTAT-scale export — so no batching/concurrency
 * complexity is needed). A row that fails to insert (a genuine DB error,
 * not a validation failure — those were already filtered out by
 * parseCommodityPriceBulkCsv) is added to rowsSkipped with the DB error as
 * its reason, same shape as a parse-time skip, so the admin sees one
 * unified list regardless of which stage rejected a row.
 */
export async function writeCommodityPriceBulkEntries(
  supabase: Awaited<ReturnType<typeof getSupabaseServerClient>>,
  role: ManualEntryRole,
  csvText: string
): Promise<BulkPriceWriteResult> {
  const { rows, skipped } = parseCommodityPriceBulkCsv(csvText);
  const rowsSkipped: SkippedBulkPriceRow[] = [...skipped];
  let rowsWritten = 0;

  for (const row of rows) {
    const result = await writeManualEntry(supabase, role, {
      domain: "commodity_prices",
      entryDate: row.entryDate,
      sourceNote: row.sourceNote,
      payload: row.payload,
    });

    if (!result.ok) {
      rowsSkipped.push({
        rowNumber: row.rowNumber,
        reason: result.dbError ?? "Database insert failed",
        raw: {},
      });
      continue;
    }

    rowsWritten += 1;
    // Counted as written even if publishAttemptFailed — the row is still
    // saved (just left pending instead of self-published), the same
    // framing the single-row route already uses for that same edge case.
  }

  return { rowsWritten, rowsSkipped };
}
