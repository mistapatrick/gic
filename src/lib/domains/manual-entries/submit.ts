import "server-only";
import type { getSupabaseServerClient } from "@/lib/supabase/server";

/**
 * ADDED 2026-11-28: the database half of a manual-entry submission
 * (insert-as-pending, then self-publish immediately if the submitter is a
 * super_admin), extracted out of src/app/api/manual-entries/route.ts's POST
 * handler so the same logic can be reused by a bulk upload path
 * (src/lib/domains/commodity-prices/bulk-entry-upload.ts) without
 * duplicating it row by row. The single-row route still does its own audit
 * logging around this call, exactly as before — this function only touches
 * manual_data_entries, it never calls writeAuditLog itself, so a caller
 * that wants one summary audit event per batch (the bulk uploader) and a
 * caller that wants one per submission (the existing form route) can each
 * decide that for themselves.
 *
 * Behavior is unchanged from the original inline version: insert lands the
 * row as 'pending' (the insert RLS policy's WITH CHECK enforces this
 * independently of whatever this function does), and only a super_admin's
 * own submission is then immediately updated to 'published' — a
 * data_entry account's submission is always left pending for a
 * super_admin's separate review.
 */

export interface ManualEntryRole {
  userId: string;
  role: "super_admin" | "data_entry";
}

export interface ManualEntrySubmission {
  domain: string;
  entryDate: string;
  sourceNote?: string;
  payload: Record<string, unknown>;
}

interface ManualEntryRow {
  id: number;
  domain: string;
  entry_date: string;
  status: string;
  created_at: string;
}

export interface ManualEntryWriteResult {
  ok: boolean;
  /** The row as it stands after this call — published if self-publish
   * happened, pending otherwise (including when self-publish was attempted
   * but failed; see publishAttemptFailed). Undefined only when the initial
   * insert itself failed (see dbError). */
  entry?: ManualEntryRow;
  /** Set when the initial insert failed; `ok` is false in that case. */
  dbError?: string;
  /** True only when a super_admin's submission was inserted AND the
   * follow-up publish update both succeeded. */
  selfPublished: boolean;
  /** True when the insert succeeded but the super_admin self-publish
   * update did not — the entry is still saved, just left pending instead
   * of published, same as the original inline behavior. */
  publishAttemptFailed: boolean;
  publishError?: string;
}

export async function writeManualEntry(
  supabase: Awaited<ReturnType<typeof getSupabaseServerClient>>,
  role: ManualEntryRole,
  submission: ManualEntrySubmission
): Promise<ManualEntryWriteResult> {
  const { data, error } = await supabase
    .from("manual_data_entries")
    .insert({
      domain: submission.domain,
      entry_date: submission.entryDate,
      entered_by: role.userId,
      source_note: submission.sourceNote ?? null,
      payload: submission.payload,
      // status is NOT set here — see the route's own original comment:
      // it defaults to 'pending' at the column level, and the insert RLS
      // policy's WITH CHECK independently requires status = 'pending' too.
    })
    .select("id, domain, entry_date, status, created_at")
    .single();

  if (error || !data) {
    return {
      ok: false,
      dbError: error?.message ?? "Insert failed",
      selfPublished: false,
      publishAttemptFailed: false,
    };
  }

  const pending = data as ManualEntryRow;

  if (role.role !== "super_admin") {
    return { ok: true, entry: pending, selfPublished: false, publishAttemptFailed: false };
  }

  const { data: published, error: publishError } = await supabase
    .from("manual_data_entries")
    .update({ status: "published", reviewed_by: role.userId, reviewed_at: new Date().toISOString() })
    .eq("id", pending.id)
    .eq("status", "pending")
    .select("id, domain, entry_date, status, created_at")
    .maybeSingle();

  if (publishError || !published) {
    return {
      ok: true,
      entry: pending,
      selfPublished: false,
      publishAttemptFailed: true,
      publishError: publishError?.message ?? "No row updated",
    };
  }

  return { ok: true, entry: published as ManualEntryRow, selfPublished: true, publishAttemptFailed: false };
}
