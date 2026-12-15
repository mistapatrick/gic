import "server-only";
import {
  OpenMeteoResponseSchema,
  parseIngestionResults,
  type ClusterRow,
  type OpenMeteoLocation,
} from "@/lib/domains/weather/ingest-logic";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * Weather domain's plug-in for the generic backfill framework
 * (src/lib/ingestion/backfill-framework.ts). Reuses parseIngestionResults
 * from the live steady-state ingest path unchanged — the per-day parsing,
 * rounding, and deterministic risk-flag logic is exactly the already-tested
 * code in ingest-logic.ts, called once per date in the chunk, rather than a
 * re-derived copy.
 *
 * Deliberately does NOT call the Gemini AI brief for backfilled dates: a
 * multi-year historical pull could mean hundreds of AI calls just to fill
 * in narrative text nobody asked for, against a free-tier daily quota the
 * steady-state nightly job also depends on. Each backfilled day instead
 * gets cluster_metrics (real, computed) and a plain placeholder
 * national_summary explaining why. If an AI-authored report already exists
 * for a date (i.e. it was already live-ingested), the backfill write step
 * never overwrites it — see writeWeatherBackfillChunk's `ignoreDuplicates`.
 */

export function enumerateDates(startDate: string, endDate: string): string[] {
  const dates: string[] = [];
  const cursor = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  while (cursor.getTime() <= end.getTime()) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

export function buildArchiveUrl(
  clusters: ClusterRow[],
  startDate: string,
  endDate: string
): string {
  const lats = clusters.map((c) => c.latitude).join(",");
  const lons = clusters.map((c) => c.longitude).join(",");
  // archive-api.open-meteo.com is Open-Meteo's historical endpoint — distinct
  // from api.open-meteo.com/v1/forecast (used for steady-state ingestion),
  // which only exposes a short rolling window of past days. Same free tier,
  // same hourly variable names, so parseIngestionResults needs no changes.
  return (
    `https://archive-api.open-meteo.com/v1/archive?latitude=${lats}&longitude=${lons}` +
    `&start_date=${startDate}&end_date=${endDate}` +
    `&hourly=temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m,sunshine_duration` +
    `&timezone=Africa%2FLagos`
  );
}

// FIXED 2026-11-28: a 20-year/29-cluster backfill makes hundreds of chunk
// requests over a job's lifetime, run back-to-back with only a 1s pacing
// gap between chunks (runBackfillTick's own delayBetweenChunksMs) — well
// under Open-Meteo's documented free-tier caps (600/min, 5,000/hour,
// 10,000/day) on its own, but GitHub Actions runners share outbound IP
// pools with every other job on the same host, so a 429 can originate from
// *other* projects' traffic hitting the same shared IP, not just this job's
// own request rate — a real risk this codebase has no control over. Before
// this fix, any single HTTP 429 (or any other non-OK status) killed the
// whole tick immediately via runBackfillTick's catch block, marking the job
// "failed" even though a 429 is often a few-seconds-transient condition.
// This adds a short, bounded retry for 429 specifically (not other
// statuses, which usually indicate a real problem worth surfacing to a
// human immediately per runBackfillTick's own "never throws on a single
// chunk failure... a human decides whether to retry" design) — honoring
// the upstream Retry-After header when present, capped so the total retry
// time stays comfortably inside runBackfillTick's 45s default time budget
// even for the last chunk of a tick. If it's still 429 after the retries,
// this still throws and the job still goes "failed" as before — a
// persistent 429 (e.g. a genuinely exhausted daily quota) should surface,
// not be silently retried forever burning more of that same quota.
//
// RETUNED 2026-11-28 (same day, second pass): a real run against this exact
// retry logic still failed with HTTP 429 after exhausting 3 retries, at
// cursor 2002-07-20 with 1,549,296 rows already safely written — the retry
// logic worked exactly as designed (it retried, then failed fast rather
// than hammering Open-Meteo further), it simply wasn't patient enough for
// this particular rate-limit window. Widened from 3 retries/8s cap to 5
// retries/15s cap (worst-case total sleep: 2s+4s+8s+15s+15s = 44s across 5
// attempts) — deliberately NOT pushed further than this, because
// runBackfillTick's 45s timeBudgetMs is itself sized to leave headroom
// under Vercel's own ~60s Hobby-tier request ceiling (see that constant's
// own history); a single chunk's retries eating the *entire* 45s budget
// would leave no room for the fetch's own latency or the DB write, and
// risks the request being killed by Vercel's platform timeout instead of
// failing cleanly with a recorded "failed" status. This still won't
// out-wait a block that outlasts ~45 seconds (a genuinely exhausted quota,
// or a long-lived shared-IP-pool block) — that case is expected to still
// surface as a clean failure, same as before, since the job is idempotent
// and resumable: re-submitting the same domain/date-range backfill request
// resumes cleanly from wherever cursor_date stopped, with no duplicate
// rows and no data lost from what already wrote successfully.
const MAX_429_RETRIES = 5;
const MAX_RETRY_DELAY_MS = 15_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(res: Response): number | null {
  const header = res.headers.get("retry-after");
  if (!header) return null;
  const asSeconds = Number(header);
  if (Number.isFinite(asSeconds)) return asSeconds * 1000;
  const asDate = Date.parse(header);
  return Number.isFinite(asDate) ? Math.max(0, asDate - Date.now()) : null;
}

export async function fetchWeatherBackfillChunk(
  clusters: ClusterRow[],
  startDate: string,
  endDate: string
): Promise<OpenMeteoLocation[]> {
  const url = buildArchiveUrl(clusters, startDate, endDate);

  let res: Response;
  let attempt = 0;
  for (;;) {
    res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
    if (res.ok || res.status !== 429 || attempt >= MAX_429_RETRIES) break;
    const retryAfterMs = parseRetryAfterMs(res);
    const backoffMs = Math.min(retryAfterMs ?? 2_000 * 2 ** attempt, MAX_RETRY_DELAY_MS);
    await sleep(backoffMs);
    attempt += 1;
  }
  if (!res.ok) {
    throw new Error(
      `Open-Meteo archive request failed: HTTP ${res.status}` +
        (res.status === 429 ? ` (after ${attempt} retr${attempt === 1 ? "y" : "ies"})` : "")
    );
  }
  const raw: unknown = await res.json();
  const parsed = OpenMeteoResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Open-Meteo archive response failed validation: ${parsed.error.message}`);
  }
  return parsed.data;
}

export interface ParsedBackfillChunk {
  hourlyRows: ReturnType<typeof parseIngestionResults>["hourlyRows"];
  dailyReports: Array<{
    obs_date: string;
    cutoff_hour_wat: number;
    national_summary: string;
    regional_insights: unknown[];
    cluster_metrics: ReturnType<typeof parseIngestionResults>["clusterMetrics"];
  }>;
}

export const BACKFILL_PLACEHOLDER_SUMMARY =
  "Backfilled historical telemetry. This date was ingested ahead of GIC's launch, " +
  "before any personnel were reviewing live data, so no AI synthesis was generated " +
  "for it — the cluster metrics and risk flags below are computed directly from the " +
  "observed readings and are fully reliable; only the narrative national summary is skipped.";

export function parseWeatherBackfillChunk(
  omData: OpenMeteoLocation[],
  clusters: ClusterRow[],
  chunkStart: string,
  chunkEnd: string
): ParsedBackfillChunk {
  const hourlyRows: ParsedBackfillChunk["hourlyRows"] = [];
  const dailyReports: ParsedBackfillChunk["dailyReports"] = [];

  for (const obsDate of enumerateDates(chunkStart, chunkEnd)) {
    // cutoffHour=23: every date in a historical range is, by definition,
    // fully elapsed — there is no "don't ingest the future" concern here
    // the way there is for the steady-state nightly job.
    const { hourlyRows: dayRows, clusterMetrics } = parseIngestionResults(
      omData,
      clusters,
      obsDate,
      23
    );
    if (dayRows.length === 0) continue; // e.g. a date outside what the archive returned

    hourlyRows.push(...dayRows);
    dailyReports.push({
      obs_date: obsDate,
      cutoff_hour_wat: 23,
      national_summary: BACKFILL_PLACEHOLDER_SUMMARY,
      regional_insights: [],
      cluster_metrics: clusterMetrics,
    });
  }

  return { hourlyRows, dailyReports };
}

/**
 * Writes one parsed chunk. Same idempotent-upsert pattern as the
 * steady-state /api/ingest route for observed_hourly (safe to overwrite —
 * raw readings should always reflect the latest fetch). daily_observed_reports
 * uses `ignoreDuplicates: true` instead: never clobber an already-live,
 * AI-authored report with the backfill's placeholder summary.
 */
export async function writeWeatherBackfillChunk(
  data: unknown,
  clusters: ClusterRow[],
  chunkStart: string,
  chunkEnd: string
): Promise<number> {
  const parsed = parseWeatherBackfillChunk(data as OpenMeteoLocation[], clusters, chunkStart, chunkEnd);
  if (parsed.hourlyRows.length === 0) return 0;

  const admin = getSupabaseAdminClient();

  const { error: hourlyErr } = await admin
    .from("observed_hourly")
    .upsert(parsed.hourlyRows, { onConflict: "cluster_id,obs_date,obs_hour" });
  if (hourlyErr) throw new Error(`observed_hourly upsert failed: ${hourlyErr.message}`);

  const { error: reportErr } = await admin
    .from("daily_observed_reports")
    .upsert(parsed.dailyReports, { onConflict: "obs_date", ignoreDuplicates: true });
  if (reportErr) throw new Error(`daily_observed_reports upsert failed: ${reportErr.message}`);

  return parsed.hourlyRows.length;
}
