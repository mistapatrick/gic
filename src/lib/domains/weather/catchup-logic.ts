/**
 * Pure logic for the self-healing weather catch-up (/api/ingest/weather-catchup).
 *
 * Why this exists: the nightly /api/ingest only closes out today and self-heals
 * the one day behind it (Open-Meteo past_days=1). That is enough when the
 * nightly job fires every night, but GitHub Actions' scheduled trigger is
 * best-effort and in practice drops runs for days at a time — observed
 * 2026-12-12, when no nightly run fired on the 11th or 12th and the dashboard
 * sat stuck on the 9th. A one-day self-heal cannot climb out of a multi-day
 * hole. This catch-up, hit by a reliable external cron (and a backup GitHub
 * schedule), looks back over a window of recent days and repairs any that are
 * missing or incomplete from Open-Meteo's archive API, so a gap closes itself
 * instead of needing a manual backfill.
 *
 * Kept pure and separate from the route so the window math and the
 * which-days-to-repair decision are unit-tested, matching this codebase's
 * discipline of testing logic rather than route handlers or live-fetch code.
 */

/** The `days` calendar dates immediately before `today` (exclusive of today,
 * which the nightly job owns because it is still in progress), oldest first,
 * as YYYY-MM-DD. Uses UTC arithmetic on the date components only, so it is
 * free of any local-timezone/DST drift — the caller passes the Africa/Lagos
 * calendar date it already computed via getLagosDateParts. */
export function recentWindowDates(today: string, days: number): string[] {
  const [y, m, d] = today.split("-").map(Number);
  const base = Date.UTC(y, m - 1, d);
  const out: string[] = [];
  for (let i = days; i >= 1; i--) {
    const dt = new Date(base - i * 86_400_000);
    out.push(dt.toISOString().slice(0, 10));
  }
  return out;
}

export interface ExistingReport {
  obs_date: string;
  cutoff_hour_wat: number;
}

/**
 * Of the window dates, the ones that need repair — missing entirely, or
 * present but not a full day (cutoff_hour_wat < 23) — oldest first, capped at
 * maxRepair so a single invocation stays well inside the serverless time
 * budget. A multi-day gap is closed over several daily runs rather than one
 * oversized request; the reliable external cron means "several runs" is a few
 * days at most, and the admin archive backfill remains available for a large
 * historical hole.
 */
export function selectDaysToRepair(
  windowDates: string[],
  existing: ExistingReport[],
  maxRepair: number
): string[] {
  const completeDates = new Set(
    existing.filter((r) => r.cutoff_hour_wat >= 23).map((r) => r.obs_date)
  );
  const needsRepair = windowDates.filter((d) => !completeDates.has(d));
  return needsRepair.slice(0, Math.max(0, maxRepair));
}

/** True when a stored national_summary is a genuine AI synthesis worth
 * preserving, rather than one of the placeholders various paths write when
 * telemetry is present but prose is not. The catch-up must never overwrite a
 * real summary when it upgrades a partial day to complete. */
export function isRealSummary(
  summary: string | null | undefined,
  placeholders: readonly string[]
): boolean {
  if (!summary) return false;
  const s = summary.trim();
  return s.length > 0 && !placeholders.includes(s);
}
