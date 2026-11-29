"use client";

import { useRef, useState } from "react";

/**
 * ADDED 2026-11-29: super-admin manual upload for the World Bank RTFP raw
 * CSV — the UI half of
 * src/app/api/admin/commodity-prices/worldbank-rtfp-upload/route.ts. See
 * that route for why this exists: the automated weekly cron is confirmed
 * blocked by a sign-in wall on the catalog's download link, so this is the
 * fallback — a super_admin downloads the real file by hand (their own
 * browser can click through what a cron can't) and feeds it through here.
 * Mirrors CommodityPricesBulkUploadPanel.tsx's shape, simplified: this
 * route re-runs the automated parser/upsert directly rather than
 * validating a staffer-typed row format, so there's no per-row skip list
 * to show — just a row count.
 */
interface UploadResult {
  fileName: string;
  rowsWritten: number;
}

export function WorldBankRtfpUploadPanel() {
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
      const res = await fetch("/api/admin/commodity-prices/worldbank-rtfp-upload", {
        method: "POST",
        body: formData,
      });
      const body = await res.json();
      if (!res.ok) {
        setError(body.error ?? "Upload failed");
        return;
      }
      setResult({ fileName: file.name, rowsWritten: body.rows_written });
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
        World Bank RTFP — manual CSV upload
      </h2>
      <p className="mt-1 text-sm text-brand-muted">
        The automated weekly pull is blocked by a sign-in wall on the catalog&apos;s download link.
        Until that&apos;s resolved: download the real{" "}
        <code>NGA_RTFP_mkt_*.csv</code> file yourself from the World Bank microdata catalog
        (<a
          href="https://microdata.worldbank.org/catalog/4503/data-dictionary"
          target="_blank"
          rel="noreferrer"
          className="underline"
        >
          data dictionary page
        </a>), then upload the raw file here — it goes through the exact same parser the
        automated cron uses, no reformatting needed.
      </p>

      <form onSubmit={handleSubmit} className="mt-4 flex flex-wrap items-end gap-3">
        <div>
          <label className="block text-sm font-medium text-brand-ink-soft" htmlFor="worldbank-rtfp-file">
            File (.csv)
          </label>
          <input
            id="worldbank-rtfp-file"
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
        </div>
      )}
    </div>
  );
}
