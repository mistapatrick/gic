import { NextRequest, NextResponse } from "next/server";
import { getServerEnv } from "@/lib/env.server";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { isAuthorizedBearer } from "@/lib/auth/cron-auth";
import {
  getLagosDateParts,
  parseIngestionResults,
  PLACEHOLDER_SUMMARIES,
  type ClusterRow,
  type OpenMeteoLocation,
} from "@/lib/domains/weather/ingest-logic";
import {
  BACKFILL_PLACEHOLDER_SUMMARY,
  fetchWeatherBackfillChunk,
} from "@/lib/domains/weather/backfill";
import {
  isRealSummary,
  recentWindowDates,
  selectDaysToRepair,
  type ExistingReport,
} from "@/lib/domains/weather/catchup-logic";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

// How far back to look for gaps, and how many days to repair per invocation.
// The window is generous (a week) so a multi-day scheduler outage is seen;
// the per-run cap keeps one call fast — a wider gap closes over consecutive
// daily runs, and the admin archive backfill handles a large historical hole.
const CATCHUP_WINDOW_DAYS = 7;
const MAX_REPAIR_PER_RUN = 3;

// Every national_summary that stands in for a real synthesis — the two the
// live/self-heal paths write, plus the historical-backfill placeholder. A day
// carrying any of these is safe for the catch-up to rewrite; a day carrying a
// genuine summary is preserved.
const ALL_PLACEHOLDER_SUMMARIES = [...PLACEHOLDER_SUMMARIES, BACKFILL_PLACEHOLDER_SUMMARY];

/**
 * Self-healing catch-up: completes any missing or partial days in the recent
 * window from Open-Meteo's archive API, so a dropped or late nightly run
 * doesn't leave a lasting gap. Idempotent, best-effort, and safe to call as
 * often as a scheduler likes — a run with nothing to repair does nothing.
 *
 * Unlike writeWeatherBackfillChunk (which uses ignoreDuplicates and so can
 * never upgrade an existing partial-day row), this deliberately overwrites
 * cutoff_hour_wat and cluster_metrics for a partial day, while preserving a
 * real national_summary if one is already there — the same "never clobber a
 * genuine synthesis" rule the nightly self-heal follows.
 */
export async function POST(req: NextRequest) {
  let env;
  try {
    env = getServerEnv();
  } catch (err) {
    console.error("[catchup] environment misconfigured:", err);
    return NextResponse.json({ error: "Server misconfigured" }, { status: 500 });
  }

  if (!isAuthorizedBearer(req.headers.get("authorization"), env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const supabaseAdmin = getSupabaseAdminClient();
  const { obsDate: today } = getLagosDateParts();
  const windowDates = recentWindowDates(today, CATCHUP_WINDOW_DAYS);

  const { data: clusters, error: clusterErr } = await supabaseAdmin
    .from("weather_clusters")
    .select("*")
    .order("id", { ascending: true });
  if (clusterErr || !clusters || clusters.length === 0) {
    console.error("[catchup] cluster query failed:", clusterErr);
    return NextResponse.json({ error: "Cluster query failed" }, { status: 500 });
  }

  const { data: existing, error: existingErr } = await supabaseAdmin
    .from("daily_observed_reports")
    .select("obs_date, cutoff_hour_wat, national_summary")
    .in("obs_date", windowDates);
  if (existingErr) {
    console.error("[catchup] existing-report query failed:", existingErr);
    return NextResponse.json({ error: "Report query failed" }, { status: 500 });
  }

  const existingRows = (existing ?? []) as Array<ExistingReport & { national_summary: string | null }>;
  const summaryByDate = new Map(existingRows.map((r) => [r.obs_date, r.national_summary]));
  const toRepair = selectDaysToRepair(windowDates, existingRows, MAX_REPAIR_PER_RUN);

  if (toRepair.length === 0) {
    return NextResponse.json({ status: "ok", window: windowDates.length, repaired: 0 });
  }

  // One archive fetch spanning the earliest to latest day needing repair.
  const spanStart = toRepair[0];
  const spanEnd = toRepair[toRepair.length - 1];
  let omData: OpenMeteoLocation[];
  try {
    omData = (await fetchWeatherBackfillChunk(
      clusters as ClusterRow[],
      spanStart,
      spanEnd
    )) as OpenMeteoLocation[];
  } catch (err) {
    console.error("[catchup] Open-Meteo archive fetch failed:", err);
    return NextResponse.json({ error: "Open-Meteo archive fetch failed" }, { status: 502 });
  }

  const nowIso = new Date().toISOString();
  const repaired: string[] = [];
  const skippedNoData: string[] = [];
  const failed: string[] = [];

  for (const day of toRepair) {
    try {
      const { hourlyRows, clusterMetrics } = parseIngestionResults(
        omData,
        clusters as ClusterRow[],
        day,
        23
      );
      if (hourlyRows.length === 0) {
        // Archive hasn't published this day yet (very recent dates can lag a
        // day or two). Leave it; a later run will pick it up.
        skippedNoData.push(day);
        continue;
      }

      const { error: hourlyErr } = await supabaseAdmin
        .from("observed_hourly")
        .upsert(hourlyRows, { onConflict: "cluster_id,obs_date,obs_hour" });
      if (hourlyErr) throw new Error(`observed_hourly upsert failed: ${hourlyErr.message}`);

      const existingSummary = summaryByDate.get(day);
      const keepSummary = isRealSummary(existingSummary, ALL_PLACEHOLDER_SUMMARIES);

      const { error: reportErr } = await supabaseAdmin.from("daily_observed_reports").upsert(
        {
          obs_date: day,
          cutoff_hour_wat: 23,
          national_summary: keepSummary ? existingSummary : BACKFILL_PLACEHOLDER_SUMMARY,
          regional_insights: [],
          cluster_metrics: clusterMetrics,
          generated_at: nowIso,
        },
        { onConflict: "obs_date" }
      );
      if (reportErr) throw new Error(`daily_observed_reports upsert failed: ${reportErr.message}`);

      repaired.push(day);
    } catch (err) {
      console.error(`[catchup] repair of ${day} failed:`, err);
      failed.push(day);
    }
  }

  return NextResponse.json({
    status: failed.length > 0 ? "partial" : "ok",
    window: windowDates.length,
    considered: toRepair,
    repaired,
    skippedNoData,
    failed,
  });
}
