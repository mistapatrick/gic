"use client";

import { useRef, useState } from "react";

/**
 * ADDED 2026-11-28: super-admin manual CSV upload for commodity_prices
 * manual entries — the UI half of
 * src/app/api/admin/commodity-prices/bulk-upload/route.ts. Mirrors
 * ProductionConditionsBulkUploadPanel.tsx's shape; see that route and
 * src/lib/domains/commodity-prices/bulk-entry-upload.ts for why this
 * exists and the exact CSV shape it expects.
 */
interface SkippedRow {
  rowNumber: number;
  reason: string;
}

interface UploadResult {
  fileName: string;
  rowsWritten: number;
  rowsSkipped: SkippedRow[];
}

export function CommodityPricesBulkUploadPanel() {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<UploadResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const file = fileInputRef.current?.files?.[0];
    if (!file) {
      setError("Choose a file first");
      return;
    }

    setUploading(true);
    setError(null);
    setResult(null);

    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/admin/commodity-prices/bulk-upload", {
        method: "POST",
        body: formData,
      });
      const body = await res.json();
      if (!res.ok) {
        setError(body.error ?? "Upload failed");
        return;
      }
      setResult({
        fileName: file.name,
        rowsWritten: body.rows_written,
        rowsSkipped: body.rows_skipped ?? [],
      });
      if (fileInputRef.current) fileInputRef.current.value = "";
    } catch {
      setError("Upload failed — check your connection and try again");
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="rounded-xl border border-brand-grey-green bg-brand-white p-6 shadow-sm">
      <h2 className="text-base font-semibold text-brand-teal-dark">
        Commodity prices — manual CSV upload
      </h2>
      <p className="mt-1 text-sm text-brand-muted">
        Upload a CSV of price observations keyed in from a report (AFEX, or any other source) —
        a faster alternative to the single-row form for more than a few entries at once. Expected
        header: <code>entry_date, commodity, market, price, unit, currency, source, source_note</code>{" "}
        (<code>entry_date</code> as YYYY-MM-DD; <code>market</code>, <code>currency</code>, and{" "}
        <code>source_note</code> are optional). Every row self-publishes immediately, same as the
        single-row form.
      </p>

      <form onSubmit={handleSubmit} className="mt-4 flex flex-wrap items-end gap-3">
        <div>
          <label className="block text-sm font-medium text-brand-ink-soft" htmlFor="commodity-bulk-file">
            File (.csv)
          </label>
          <input
            id="commodity-bulk-file"
            type="file"
            accept=".csv"
            ref={fileInputRef}
            disabled={uploading}
            className="mt-1 text-sm text-brand-ink-soft file:mr-3 file:rounded-md file:border-0 file:bg-brand-teal-soft file:px-3 file:py-2 file:text-sm file:font-medium file:text-brand-teal-dark"
          />
        </div>
        <button
          type="submit"
          disabled={uploading}
          className="rounded-md bg-brand-teal px-4 py-2 text-sm font-medium text-brand-white transition hover:bg-brand-teal-dark disabled:opacity-60"
        >
          {uploading ? "Uploading…" : "Upload and ingest"}
        </button>
      </form>

      {error && (
        <p className="mt-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      )}

      {result && (
        <div
          className={`mt-4 rounded-md px-4 py-3 text-sm ${
            result.rowsWritten === 0
              ? "bg-amber-50 text-amber-800"
              : "bg-brand-mint-pale text-brand-ink"
          }`}
        >
          <p>
            <span className="font-medium">{result.fileName}</span>{" "}
            {result.rowsWritten === 0 ? "processed, but wrote 0 rows" : "ingested"} ·{" "}
            {result.rowsWritten.toLocaleString()} row{result.rowsWritten === 1 ? "" : "s"} written
          </p>
          {result.rowsSkipped.length > 0 && (
            <div className="mt-2">
              <p className="font-medium">
                {result.rowsSkipped.length} row{result.rowsSkipped.length === 1 ? "" : "s"} skipped:
              </p>
              <ul className="mt-1 list-inside list-disc">
                {result.rowsSkipped.map((s) => (
                  <li key={s.rowNumber}>
                    Row {s.rowNumber}: {s.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
