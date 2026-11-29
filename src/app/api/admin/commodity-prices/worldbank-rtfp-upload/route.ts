import { NextResponse, type NextRequest } from "next/server";
import { getCurrentUserRole } from "@/lib/supabase/server";
import { writeAuditLog } from "@/lib/auth/audit";
import { writeWorldBankRtfpBackfillChunk } from "@/lib/domains/commodity-prices/worldbank-rtfp-backfill";

/**
 * ADDED 2026-11-29: super-admin manual upload for World Bank RTFP —
 * confirmed in production that the automated weekly cron
 * (src/app/api/ingest/commodity-prices-worldbank-rtfp/route.ts) can no
 * longer reach the file at all: the catalog's download link now serves an
 * HTML sign-in page instead of the CSV (fetchCsvText()'s own HTML-wall
 * check in worldbank-rtfp-backfill.ts catches this and refuses to parse
 * it, rather than silently writing nothing — see that file's header
 * comment, which anticipated exactly this outcome). Same shape and same
 * reasoning as
 * src/app/api/admin/production-conditions/bulk-upload/route.ts, which
 * solved the identical problem for FAOSTAT: when an automated source goes
 * login-gated from Vercel/GitHub Actions' infrastructure but a human's own
 * browser can still reach it directly, this route lets a super_admin who
 * has downloaded the real file by hand feed it through the exact same
 * parsing/aggregation/upsert path the cron itself uses.
 *
 * Deliberately calls writeWorldBankRtfpBackfillChunk(csvText) directly —
 * not a new parser, not the generic commodity_prices manual-entry schema
 * (bulk-entry-upload.ts). The uploaded file is the real, raw
 * NGA_RTFP_mkt_*.csv export (73 markets, Nigeria's whole RTFP history),
 * not a staffer-curated few-row extract — it needs the market-averaging
 * and column-matching logic worldbank-rtfp-ingest-logic.ts already has,
 * fully built and tested, not a second implementation of it. Writing to
 * commodity_price_observations (the automated table), not
 * manual_data_entries, is deliberate for the same reason: this is a
 * manually-triggered run of the automated pipeline, not a human-asserted
 * observation that needs its own review/publish step.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// RTFP's whole-history CSV (2007–present, 73 markets) is far smaller than
// FAOSTAT's bulk export — 20MB is generous headroom, not a measured size
// (this build environment's network allowlist blocks worldbank.org, so the
// real file's size couldn't be confirmed directly; see SECURITY.md §19).
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export async function POST(request: NextRequest) {
  const role = await getCurrentUserRole();
  if (!role || role.role !== "super_admin") {
    return NextResponse.json({ error: "Super admin only" }, { status: 403 });
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json({ error: "Expected multipart/form-data with a file field" }, { status: 400 });
  }

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: 'No file provided (expected form field "file")' }, { status: 400 });
  }
  if (file.size === 0) {
    return NextResponse.json({ error: "Uploaded file is empty" }, { status: 400 });
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      { error: `File too large (${Math.round(file.size / 1024 / 1024)}MB) — limit is 20MB` },
      { status: 413 }
    );
  }

  const csvText = await file.text();

  let rowsWritten: number;
  try {
    rowsWritten = await writeWorldBankRtfpBackfillChunk(csvText);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to parse/ingest uploaded file";
    await writeAuditLog({
      actorId: role.userId,
      action: "upload_worldbank_rtfp_csv",
      targetTable: "commodity_price_observations",
      outcome: "failure",
      changedFields: { error: message, fileName: file.name, fileSize: file.size },
    });
    return NextResponse.json({ error: message }, { status: 422 });
  }

  await writeAuditLog({
    actorId: role.userId,
    action: "upload_worldbank_rtfp_csv",
    targetTable: "commodity_price_observations",
    outcome: "success",
    changedFields: { fileName: file.name, fileSize: file.size, rowsWritten },
  });

  return NextResponse.json({
    status: "success",
    rows_written: rowsWritten,
  });
}
