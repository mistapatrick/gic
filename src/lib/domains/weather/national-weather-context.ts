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
  let precipDayCount = 0;
  let sumTemp = 0;
  let tempDayCount = 0;
  let sumHumidity = 0;
  let humidityDayCount = 0;
  let clusterDayCount = 0;

  for (const report of reports) {
    const clusters = (report.cluster_metrics ?? []) as ClusterMetrics[];
    for (const c of clusters) {
      clusterDayCount += 1;
      // ADDED 2026-12-04: each accumulator is gated on its own
      // *_data_available flag, so a cluster-day with a missing reading
      // (defaulted to 0 internally) doesn't silently drag the national
      // average toward zero — the same bug class as the sunshine incident,
      // just for temp/humidity/precip instead. Each metric gets its own
      // denominator since availability can differ per field per cluster-day.
      if (c.precip_data_available) {
        totalPrecip += c.total_precip_mm;
        precipDayCount += 1;
      }
      if (c.temp_data_available) {
        sumTemp += c.avg_temp_c;
        tempDayCount += 1;
      }
      if (c.humidity_data_available) {
        sumHumidity += c.avg_humidity_pct;
        humidityDayCount += 1;
      }
    }
  }

  if (clusterDayCount === 0) {
    return `No observed weather telemetry is available for the last ${windowDays} days yet.`;
  }

  const parts: string[] = [];
  if (tempDayCount > 0) {
    parts.push(`average temperature ${(sumTemp / tempDayCount).toFixed(1)}°C`);
  }
  if (humidityDayCount > 0) {
    parts.push(`average relative humidity ${(sumHumidity / humidityDayCount).toFixed(0)}%`);
  }
  if (precipDayCount > 0) {
    // Average daily rainfall per cluster-day with a usable reading, not the
    // raw total divided by every cluster-day seen, so this figure reads the
    // same regardless of how many days/clusters happened to be covered or
    // how many of those had a missing precipitation reading.
    parts.push(`average rainfall ${(totalPrecip / precipDayCount).toFixed(1)} mm/cluster/day`);
  }

  if (parts.length === 0) {
    return (
      `Observed weather telemetry over the last ${reports.length} day(s) of reporting had no ` +
      "usable temperature, humidity, or rainfall readings — provider data was unavailable throughout."
    );
  }

  return (
    "Observed national weather telemetry, averaged across GIC's tracked clusters over the " +
    `last ${reports.length} day(s) of reporting: ${parts.join(", ")}.`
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
