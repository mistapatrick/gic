import type { ClusterMetrics, DailyObservedReport } from "@/lib/types";
import type { getSupabaseBrowserClient } from "@/lib/supabase/client";

/**
 * Recent national weather-telemetry context for scenario generation
 * (Sub-phase 6 Step 2), added 2026-11-28 per the user's request that the
 * scenario-generation AI agent "look at historical weather telemetry,
 * current telemetry before modelling and synthesising scenarios/model."
 *
 * This covers the "current telemetry" half only. daily_observed_reports is
 * populated by the nightly 23:59 WAT ingestion run (see
 * src/app/api/ingest/route.ts) — one row per day since that job started
 * running, not a historical backfill — so a 30-day window here is cheap
 * (at most ~30 rows, each already a per-cluster daily summary) and
 * genuinely "recent."
 *
 * A true multi-year historical weather baseline (e.g. "is this November
 * wetter or drier than past Novembers") would need to aggregate
 * observed_hourly instead, which already holds 600,000+ rows across the
 * 2000-2026 backfill. Querying that table's raw rows per-request (rather
 * than via a dedicated SQL aggregate function/materialized view) risks a
 * slow or timed-out request path at that volume, so that half is
 * deliberately left for a follow-up rather than guessed at here.
 */

const DEFAULT_WINDOW_DAYS = 30;

/**
 * Pure aggregation over already-fetched reports — the part worth unit
 * testing directly (see fetchRecentNationalWeatherContext for the
 * Supabase-calling wrapper, which follows this codebase's existing
 * convention of not unit-testing I/O wrappers directly).
 */
export function summarizeNationalWeather(
  reports: Array<Pick<DailyObservedReport, "obs_date" | "cluster_metrics">>,
  windowDays: number = DEFAULT_WINDOW_DAYS
): string {
  if (reports.length === 0) {
    return `No observed weather telemetry is available for the last ${windowDays} days yet.`;
  }

  let totalPrecip = 0;
  let sumTemp = 0;
  let sumHumidity = 0;
  let clusterDayCount = 0;

  for (const report of reports) {
    const clusters = (report.cluster_metrics ?? []) as ClusterMetrics[];
    for (const c of clusters) {
      totalPrecip += c.total_precip_mm;
      sumTemp += c.avg_temp_c;
      sumHumidity += c.avg_humidity_pct;
      clusterDayCount += 1;
    }
  }

  if (clusterDayCount === 0) {
    return `No observed weather telemetry is available for the last ${windowDays} days yet.`;
  }

  const avgTemp = sumTemp / clusterDayCount;
  const avgHumidity = sumHumidity / clusterDayCount;
  // Average daily rainfall per cluster, not the raw per-cluster-day total,
  // so this figure reads the same regardless of how many days/clusters
  // happened to be covered.
  const avgDailyPrecipPerCluster = totalPrecip / clusterDayCount;

  return (
    "Observed national weather telemetry, averaged across GIC's tracked clusters over the " +
    `last ${reports.length} day(s) of reporting: average temperature ${avgTemp.toFixed(1)}°C, ` +
    `average relative humidity ${avgHumidity.toFixed(0)}%, average rainfall ` +
    `${avgDailyPrecipPerCluster.toFixed(1)} mm/cluster/day.`
  );
}

export async function fetchRecentNationalWeatherContext(
  supabase: ReturnType<typeof getSupabaseBrowserClient>,
  now: Date,
  windowDays: number = DEFAULT_WINDOW_DAYS
): Promise<string> {
  const since = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000);
  const sinceDate = since.toISOString().slice(0, 10);

  const { data, error } = await supabase
    .from("daily_observed_reports")
    .select("obs_date, cluster_metrics")
    .gte("obs_date", sinceDate)
    .order("obs_date", { ascending: false });

  if (error || !data) {
    return "Recent weather telemetry could not be loaded for this scenario.";
  }

  return summarizeNationalWeather(
    data as Array<Pick<DailyObservedReport, "obs_date" | "cluster_metrics">>,
    windowDays
  );
}
