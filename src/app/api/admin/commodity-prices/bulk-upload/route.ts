import { NextResponse, type NextRequest } from "next/server";
import { getCurrentUserRole, getSupabaseServerClient } from "@/lib/supabase/server";
import { writeAuditLog } from "@/lib/auth/audit";
import { writeCommodityPriceBulkEntries } from "@/lib/domains/commodity-prices/bulk-entry-upload";

/**
 * ADDED 2026-11-28: super-admin bulk CSV upload for commodity_prices manual
 * entries — see bulk-entry-upload.ts for the parsing/writing logic and why
 * this exists. Mirrors
 * src/app/api/admin/production-conditions/bulk-upload/route.ts's shape
 * (super-admin-only, multipart/form-data, one summary audit log entry
 * covering the whole upload rather than one per row) with two differences
 * that follow directly from this being a different kind of file: a plain
 * .csv only (no .zip — see bulk-entry-upload.ts's own comment on why), and
 * a much smaller size ceiling, since this is a manually curated extract a
 * staffer builds from a report rather than a large automated export.
 *
 * Writes through getSupabaseServerClient() (the signed-in super_admin's own
 * RLS-scoped client), not the service-role admin client — same reasoning
 * as src/app/api/manual-entries/route.ts: manual_data_entries has real
 * per-role RLS policies built for exactly this insert-then-self-publish
 * shape, so Postgres is the actual enforcer here too, not just this
 * route's role check.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5MB — generous for a manually curated price extract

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
      { error: `File too large (${Math.round(file.size / 1024 / 1024)}MB) — limit is 5MB` },
      { status: 413 }
    );
  }

  const csvText = await file.text();
  const supabase = await getSupabaseServerClient();

  let rowsWritten: number;
  let rowsSkipped: { rowNumber: number; reason: string }[];
  try {
    const result = await writeCommodityPriceBulkEntries(
      supabase,
      { userId: role.userId, role: role.role },
      csvText
    );
    rowsWritten = result.rowsWritten;
    rowsSkipped = result.rowsSkipped.map(({ rowNumber, reason }) => ({ rowNumber, reason }));
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to parse/ingest uploaded file";
    await writeAuditLog({
      actorId: role.userId,
      action: "upload_commodity_prices_bulk",
      targetTable: "manual_data_entries",
      outcome: "failure",
      changedFields: { error: message, fileName: file.name, fileSize: file.size },
    });
    return NextResponse.json({ error: message }, { status: 422 });
  }

  await writeAuditLog({
    actorId: role.userId,
    action: "upload_commodity_prices_bulk",
    targetTable: "manual_data_entries",
    outcome: "success",
    changedFields: { fileName: file.name, fileSize: file.size, rowsWritten, rowsSkipped },
  });

  return NextResponse.json({
    status: "success",
    rows_written: rowsWritten,
    rows_skipped: rowsSkipped,
  });
}
