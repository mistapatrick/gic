import { z } from "zod";
import type { ClusterMetrics, HourlyPoint, RiskFlag } from "@/lib/types";

// MOVED 2026-12-01 from route.ts, so the new
// scripts/backfill-missing-weather-synthesis.ts catch-up script (see its own
// header comment) can generate a real synthesis for a self-healed day
// against the exact same schema the nightly route uses, rather than a second,
// drifting copy of it.
export const AgentReportSchema = z.object({
  national_summary: z
    .string()
    .describe(
      "Concise 3-sentence factual synthesis of experienced/observed weather across all 29 clusters today. No speculation about tomorrow."
    ),
  regional_insights: z.array(
    z.object({
      geo_zone: z.string(),
      headline: z.string(),
      observed_anomaly: z.string(),
      agronomic_implication: z.string(),
    })
  ),
});

// The exact text route.ts's self-heal path (step 3b) writes as a backfilled
// day's national_summary when it deliberately skips the AI call to stay
// inside Vercel's 60s budget (see that comment for why). Exported so the
// catch-up script can find these rows by an exact match rather than a
// fragile substring guess, and so the two places share one literal instead
// of two that could silently drift apart.
export const RECONSTRUCTED_NO_SYNTHESIS_SUMMARY =
  "This report was reconstructed automatically by the following night's ingestion run, after the scheduled run for this date did not complete in time. No AI synthesis was generated for this catch-up write.";

// The exact text route.ts step 6 writes when the live run's own AI call fails
// through the whole fallback chain: the telemetry saved fine, only the prose
// didn't. Like RECONSTRUCTED_NO_SYNTHESIS_SUMMARY, this is a placeholder with
// no real synthesis behind it. Named here (rather than left inline in route.ts)
// so the self-heal path can recognise it as "not a real summary" and the
// backfill:weather-synthesis script can heal these days too, not only the
// reconstructed ones. Both placeholders are the complete set of
// "telemetry present, synthesis missing" markers this product writes.
export const AI_SYNTHESIS_INCOMPLETE_SUMMARY =
  "Observed telemetry for all 29 clusters was ingested successfully, but the AI synthesis step did not complete for this run.";

// Every placeholder national_summary that stands in for a real synthesis.
// The self-heal path treats a summary in this set as safe to overwrite, and
// never overwrites one outside it; the backfill:weather-synthesis script heals
// exactly the rows whose summary is in this set.
export const PLACEHOLDER_SUMMARIES: readonly string[] = [
  RECONSTRUCTED_NO_SYNTHESIS_SUMMARY,
  AI_SYNTHESIS_INCOMPLETE_SUMMARY,
];

/**
 * Pure, side-effect-free ingestion logic, factored out of the route handler
 * so it can be unit-tested directly (no live Supabase, no live Open-Meteo,
 * no Next.js request/response plumbing required) — see tests/ingest-logic.test.ts.
 */

export interface ClusterRow {
  id: number;
  slug: string;
  state_label: string;
  cluster_name: string;
  geo_zone: string;
  latitude: number;
  longitude: number;
}

// ----------------------------------------------------------------------------
// Date/time: Africa/Lagos is a fixed UTC+1 offset with no DST, year-round.
// Computing it as "UTC + 1 hour" and reading the UTC fields back off that is
// exact and avoids the classic `new Date(date.toLocaleString('en-US', {timeZone}))`
// pattern, which round-trips through a locale-formatted string and depends on
// the JS engine's date parser understanding that exact format.
// ----------------------------------------------------------------------------
export function getLagosDateParts(nowUtc: Date = new Date()): {
  obsDate: string;
  currentHour: number;
} {
  const lagos = new Date(nowUtc.getTime() + 60 * 60 * 1000);
  const yyyy = lagos.getUTCFullYear();
  const mm = String(lagos.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(lagos.getUTCDate()).padStart(2, "0");
  return {
    obsDate: `${yyyy}-${mm}-${dd}`,
    currentHour: lagos.getUTCHours(),
  };
}

/**
 * The calendar date immediately before `obsDate` (a "YYYY-MM-DD" string),
 * correctly rolling over month and year boundaries (including leap years) —
 * plain UTC date arithmetic, so it needs no timezone reasoning of its own.
 *
 * Exists for the nightly route's self-heal backfill (see route.ts): the real
 * bug behind the 2026-11-22→27 weather staleness gap was not just "which row
 * the dashboard shows" (MIN_COMPLETE_CUTOFF_HOUR above already handles that)
 * but that `parseIngestionResults` only ever keeps hours matching the single
 * `obsDate` it's called with — so when a run fires late enough to cross the
 * WAT midnight boundary, the previous day's hours are silently discarded even
 * though Open-Meteo's `past_days=1` response already contains all 29 of them
 * (originally 24; see migration 0010's 5-cluster addition).
 * That day was then gone for good: nothing else re-requests it. The route
 * now also calls `parseIngestionResults` a second time with
 * `getPreviousLagosDate(obsDate)` and cutoff 23, from the SAME already-fetched
 * response, and upserts that day too whenever it isn't already complete —
 * recovering the one case this file's own `past_days=1` comment always
 * claimed to cover but the code never actually implemented.
 */
export function getPreviousLagosDate(obsDate: string): string {
  const [y, m, d] = obsDate.split("-").map(Number);
  const prev = new Date(Date.UTC(y, m - 1, d));
  prev.setUTCDate(prev.getUTCDate() - 1);
  const yyyy = prev.getUTCFullYear();
  const mm = String(prev.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(prev.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Never ingest an hour that hasn't elapsed yet. Caps at 23:00 WAT (hour 23) —
 * the full day — now that the nightly run fires at 23:59 WAT. The clamp is
 * still worth keeping (rather than trusting the caller) because a manual
 * `workflow_dispatch` backfill run can fire at any hour of the day, when
 * `currentHour` is well under 23.
 */
export function getCutoffHour(currentHour: number): number {
  return Math.max(0, Math.min(currentHour, 23));
}

/**
 * How many WAT hours a day needs before it counts as "essentially the full
 * day" for display purposes, rather than "a sliver we just started ingesting."
 *
 * Exists because of a real failure mode: the nightly run is scheduled for
 * 22:59 UTC (23:59 WAT — see .github/workflows/nightly-ingest.yml), and
 * GitHub Actions' own docs say scheduled workflows "may be delayed" under
 * load. If that run fires even a few minutes late, Lagos local time has
 * already rolled over to the next calendar day by the time it executes —
 * getLagosDateParts() reads the real clock at execution time, not the
 * scheduled time, so a late run silently writes a near-empty row for the
 * NEW day (cutoff_hour_wat near 0) instead of finishing the day it meant to
 * close out. Both the dashboard's initial server fetch
 * (src/app/weather/page.tsx) and its live Realtime subscription
 * (src/components/GicDashboard.tsx) use this threshold so a stray
 * just-started day never eclipses the last genuinely complete one.
 */
export const MIN_COMPLETE_CUTOFF_HOUR = 20;

export function buildOpenMeteoUrl(clusters: ClusterRow[]): string {
  const lats = clusters.map((c) => c.latitude).join(",");
  const lons = clusters.map((c) => c.longitude).join(",");
  // forecast_days=1 is required to get TODAY's date in the response at all —
  // forecast_days counts from today forward, so forecast_days=0 returns zero
  // days starting from today (confirmed against Open-Meteo: with past_days=1
  // &forecast_days=0 the hourly.time array contains only yesterday's 24 hours,
  // never today's). The "never ingest an hour that hasn't elapsed yet"
  // guarantee does NOT come from forecast_days — it comes from the
  // `hour > cutoffHour` filter in parseIngestionResults, which already
  // discards every not-yet-elapsed hour of today regardless of how many
  // forecast hours the API hands back. past_days=1 is kept as a one-day
  // backfill margin (covers a run that's late or re-run the next morning).
  return (
    `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
    `&hourly=temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m,sunshine_duration` +
    `&timezone=Africa%2FLagos&past_days=1&forecast_days=1`
  );
}

// Defensive parsing of the upstream API response: Open-Meteo is a third
// party, so its payload is untrusted input and is validated before any of
// its values are indexed into or written to the database.
export const OpenMeteoLocationSchema = z.object({
  hourly: z.object({
    time: z.array(z.string()),
    temperature_2m: z.array(z.number().nullable()),
    relative_humidity_2m: z.array(z.number().nullable()),
    precipitation: z.array(z.number().nullable()),
    wind_speed_10m: z.array(z.number().nullable()),
    sunshine_duration: z.array(z.number().nullable()).optional(),
  }),
});

export const OpenMeteoResponseSchema = z.union([
  z.array(OpenMeteoLocationSchema),
  OpenMeteoLocationSchema.transform((loc) => [loc]),
]);

export type OpenMeteoLocation = z.infer<typeof OpenMeteoLocationSchema>;

export interface ParsedIngestion {
  hourlyRows: Array<{
    cluster_id: number;
    obs_date: string;
    obs_hour: number;
    temp_2m_c: number;
    rel_humidity_pct: number;
    precip_mm: number;
    wind_speed_kmh: number;
    sunshine_hrs: number;
  }>;
  clusterMetrics: ClusterMetrics[];
}

const round = (n: number, dp: number) => Number(n.toFixed(dp));
/** Clamp to a sane non-negative reading — guards against upstream sensor noise
 *  (e.g. a tiny negative float) tripping the database's `>= 0` CHECK constraints. */
const nonNegative = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);

export function parseIngestionResults(
  resultsArray: OpenMeteoLocation[],
  clusters: ClusterRow[],
  obsDate: string,
  cutoffHour: number
): ParsedIngestion {
  const hourlyRows: ParsedIngestion["hourlyRows"] = [];
  const clusterMetrics: ClusterMetrics[] = [];

  resultsArray.forEach((locData, idx) => {
    const cluster = clusters[idx];
    if (!cluster) return; // defensive: array-length mismatch between clusters and API response

    const times = locData.hourly.time;
    const series: HourlyPoint[] = [];

    let cumRain = 0;
    let cumSunHrs = 0;
    let tempSum = 0;
    let runMax = -Infinity;
    let runMin = Infinity;
    // ADDED 2026-12-03 (sunshine), extended 2026-12-04 to every field: counts
    // elapsed hours where Open-Meteo actually returned a reading for that
    // field (including a real 0, e.g. calm wind or a dry hour), as opposed to
    // the key being null/missing entirely. See the `*_data_available` totals
    // fields below for why each is tracked separately from its own running
    // sum/cumulative value.
    let sunshineHoursWithData = 0;
    let tempHoursWithData = 0;
    let humidityHoursWithData = 0;
    let precipHoursWithData = 0;
    let windHoursWithData = 0;

    times.forEach((t, hIdx) => {
      if (!t.startsWith(obsDate)) return;
      const hour = parseInt(t.slice(11, 13), 10);
      if (!Number.isFinite(hour) || hour > cutoffHour) return; // never ingest unelapsed hours

      const tempRaw = locData.hourly.temperature_2m[hIdx];
      if (tempRaw !== null && tempRaw !== undefined) tempHoursWithData += 1;
      const temp = round(tempRaw ?? 0, 1);

      const rhRaw = locData.hourly.relative_humidity_2m[hIdx];
      if (rhRaw !== null && rhRaw !== undefined) humidityHoursWithData += 1;
      const rh = Math.min(100, Math.max(0, round(rhRaw ?? 0, 0)));

      const precipRaw = locData.hourly.precipitation[hIdx];
      if (precipRaw !== null && precipRaw !== undefined) precipHoursWithData += 1;
      const rain = round(nonNegative(precipRaw ?? 0), 2);

      const windRaw = locData.hourly.wind_speed_10m[hIdx];
      if (windRaw !== null && windRaw !== undefined) windHoursWithData += 1;
      const wind = round(nonNegative(windRaw ?? 0), 1);

      const sunRaw = locData.hourly.sunshine_duration?.[hIdx];
      if (sunRaw !== null && sunRaw !== undefined) sunshineHoursWithData += 1;
      const sunHrs = Math.min(1, round(nonNegative(sunRaw ?? 0) / 3600, 2));

      cumRain = round(cumRain + rain, 2);
      cumSunHrs = round(cumSunHrs + sunHrs, 2);
      tempSum += temp;
      runMax = Math.max(runMax, temp);
      runMin = Math.min(runMin, temp);
      const runAvg = round(tempSum / (series.length + 1), 1);

      hourlyRows.push({
        cluster_id: cluster.id,
        obs_date: obsDate,
        obs_hour: hour,
        temp_2m_c: temp,
        rel_humidity_pct: rh,
        precip_mm: rain,
        wind_speed_kmh: wind,
        sunshine_hrs: sunHrs,
      });

      series.push({
        obs_hour: hour,
        label: `${String(hour).padStart(2, "0")}:00`,
        precip_mm: rain,
        cum_precip_mm: cumRain,
        rel_humidity_pct: rh,
        wind_speed_kmh: wind,
        temp_2m_c: temp,
        avg_temp_c: runAvg,
        max_temp_c: runMax,
        min_temp_c: runMin,
        sunshine_hrs: sunHrs,
        cum_sunshine_hrs: cumSunHrs,
      });
    });

    const finalStep = series[series.length - 1];
    const avgWind = series.reduce((acc, s) => acc + s.wind_speed_kmh, 0) / (series.length || 1);
    const avgHumidity = series.reduce((acc, s) => acc + s.rel_humidity_pct, 0) / (series.length || 1);

    const totals = {
      total_precip_mm: round(finalStep?.cum_precip_mm ?? 0, 1),
      avg_humidity_pct: round(avgHumidity, 0),
      avg_wind_kmh: round(avgWind, 1),
      avg_temp_c: finalStep?.avg_temp_c ?? 0,
      max_temp_c: finalStep?.max_temp_c === -Infinity ? 0 : finalStep?.max_temp_c ?? 0,
      min_temp_c: finalStep?.min_temp_c === Infinity ? 0 : finalStep?.min_temp_c ?? 0,
      total_sunshine_hrs: round(finalStep?.cum_sunshine_hrs ?? 0, 1),
      // false only when EVERY elapsed hour came back with no reading at all
      // for that field (not just a day with a genuinely low/zero total) —
      // see the production incident note on ClusterMetrics in types.ts.
      sunshine_data_available: sunshineHoursWithData > 0,
      temp_data_available: tempHoursWithData > 0,
      humidity_data_available: humidityHoursWithData > 0,
      precip_data_available: precipHoursWithData > 0,
      wind_data_available: windHoursWithData > 0,
    };

    clusterMetrics.push({
      cluster_id: cluster.id,
      slug: cluster.slug,
      state_label: cluster.state_label,
      cluster_name: cluster.cluster_name,
      geo_zone: cluster.geo_zone as ClusterMetrics["geo_zone"],
      latitude: cluster.latitude,
      longitude: cluster.longitude,
      ...totals,
      hourly: series,
      risk_flags: computeRiskFlags(totals),
    });
  });

  return { hourlyRows, clusterMetrics };
}

// ----------------------------------------------------------------------------
// Deterministic agronomic risk flags.
//
// These are plain threshold rules over a single night's own observed totals
// for one cluster — computed in code, not by the AI brief, so a flag quoted
// in a client briefing, a funder report, or a bid is exact and reproducible
// rather than a plausible-sounding sentence. They are a first-pass,
// generically-applicable heuristic model (not calibrated to any one crop or
// validated against agronomic field data), and they only ever look at a
// single elapsed day — a genuine multi-day streak detector (e.g. "3
// consecutive high-humidity/low-sunshine days") needs several nights of
// accumulated history and is a natural next iteration once the dataset has
// that depth. Thresholds are named constants specifically so Growthly's own
// agronomic input can recalibrate them per cluster/crop without touching the
// rule structure.
// ----------------------------------------------------------------------------
const RISK_THRESHOLDS = {
  rainfallAlertMm: 50,
  rainfallWatchMm: 25,
  dryingAlertHumidityPct: 80,
  dryingAlertMaxSunHrs: 3,
  dryingWatchHumidityPct: 70,
  dryingWatchMaxSunHrs: 4,
  heatAlertC: 42,
  heatWatchC: 38,
  windWatchKmh: 45,
  windInfoKmh: 30,
} as const;

export function computeRiskFlags(m: {
  total_precip_mm: number;
  avg_humidity_pct: number;
  total_sunshine_hrs: number;
  sunshine_data_available: boolean;
  temp_data_available: boolean;
  humidity_data_available: boolean;
  precip_data_available: boolean;
  wind_data_available: boolean;
  max_temp_c: number;
  avg_wind_kmh: number;
}): RiskFlag[] {
  const flags: RiskFlag[] = [];

  // Rainfall: flood / feeder-road waterlogging risk for haulage and logistics.
  //
  // ADDED 2026-12-04: gated on precip_data_available for the same reason as
  // the sunshine/drying-risk gate below — a missing precipitation reading
  // defaults to 0 mm internally, and without this gate a fully-missing day
  // would silently read as "No rainfall observed" (or worse, a genuinely
  // present-but-unread heavy-rain day would read as dry) instead of an
  // honest "data unavailable."
  if (!m.precip_data_available) {
    flags.push({
      code: "precip_data_unavailable",
      label: "Rainfall data unavailable",
      severity: "info",
      detail:
        "No precipitation reading was available from the weather provider for this cluster today — rainfall risk assessment is skipped rather than assumed from a missing value.",
    });
  } else if (m.total_precip_mm >= RISK_THRESHOLDS.rainfallAlertMm) {
    flags.push({
      code: "heavy_rainfall",
      label: "Heavy rainfall observed",
      severity: "alert",
      detail: `${m.total_precip_mm} mm observed today — above ${RISK_THRESHOLDS.rainfallAlertMm} mm/day, typically associated with localized flooding and feeder-road waterlogging.`,
    });
  } else if (m.total_precip_mm >= RISK_THRESHOLDS.rainfallWatchMm) {
    flags.push({
      code: "heavy_rainfall",
      label: "Elevated rainfall observed",
      severity: "watch",
      detail: `${m.total_precip_mm} mm observed today — above the ${RISK_THRESHOLDS.rainfallWatchMm} mm/day watch threshold.`,
    });
  } else if (m.total_precip_mm === 0) {
    flags.push({
      code: "no_rainfall",
      label: "No rainfall observed",
      severity: "info",
      detail: "Zero rainfall observed today. A single dry day is unremarkable on its own — treat as informational until a multi-day streak is tracked.",
    });
  }

  // Humidity + sunshine: post-harvest drying / spoilage / aflatoxin risk —
  // the exact pattern the product-fit critique named as the real moat.
  //
  // ADDED 2026-12-03: only evaluated when a real sunshine reading was
  // actually obtained. Production incident: Open-Meteo returned no
  // sunshine_duration value at all for an equatorial Nigerian cluster for a
  // full 24-hour cycle; the old code's `?? 0` fallback silently turned that
  // missing-data gap into a confident "0.0 hrs" figure, which the AI chat
  // assistant then reported as fact (physically implausible — Nigeria is
  // nowhere near the poles) and which this very check would have escalated
  // into a fabricated drying-risk alert. An unmeasured day gets its own
  // honest flag instead of a guess built on a phantom zero.
  // ADDED 2026-12-04: drying risk needs BOTH humidity and sunshine, so a
  // missing reading in either one is reason enough to skip the composite
  // call rather than reason over a defaulted 0 in just one of the two.
  if (!m.sunshine_data_available || !m.humidity_data_available) {
    if (!m.sunshine_data_available) {
      flags.push({
        code: "sunshine_data_unavailable",
        label: "Sunshine data unavailable",
        severity: "info",
        detail:
          "No sunshine-duration reading was available from the weather provider for this cluster today — drying-risk assessment is skipped rather than assumed from a missing value.",
      });
    }
    if (!m.humidity_data_available) {
      flags.push({
        code: "humidity_data_unavailable",
        label: "Humidity data unavailable",
        severity: "info",
        detail:
          "No humidity reading was available from the weather provider for this cluster today — drying-risk assessment is skipped rather than assumed from a missing value.",
      });
    }
  } else if (
    m.avg_humidity_pct >= RISK_THRESHOLDS.dryingAlertHumidityPct &&
    m.total_sunshine_hrs < RISK_THRESHOLDS.dryingAlertMaxSunHrs
  ) {
    flags.push({
      code: "drying_risk",
      label: "Drying & post-harvest spoilage risk",
      severity: "alert",
      detail: `${m.avg_humidity_pct}% average humidity with only ${m.total_sunshine_hrs} sunshine hrs today — poor grain/crop drying conditions, elevated spoilage and aflatoxin risk.`,
    });
  } else if (
    m.avg_humidity_pct >= RISK_THRESHOLDS.dryingWatchHumidityPct &&
    m.total_sunshine_hrs < RISK_THRESHOLDS.dryingWatchMaxSunHrs
  ) {
    flags.push({
      code: "drying_risk",
      label: "Limited drying conditions",
      severity: "watch",
      detail: `${m.avg_humidity_pct}% average humidity with ${m.total_sunshine_hrs} sunshine hrs today — below-average drying conditions.`,
    });
  }

  // Heat stress on crops, livestock, and outdoor labor.
  //
  // ADDED 2026-12-04: gated on temp_data_available — a missing temperature
  // reading defaults to 0°C internally, which would simply suppress a real
  // heat alert rather than fabricate one, but the day should still be
  // flagged as unmeasured rather than silently read as "no heat risk."
  if (!m.temp_data_available) {
    flags.push({
      code: "temp_data_unavailable",
      label: "Temperature data unavailable",
      severity: "info",
      detail:
        "No temperature reading was available from the weather provider for this cluster today — heat-stress assessment is skipped rather than assumed from a missing value.",
    });
  } else if (m.max_temp_c >= RISK_THRESHOLDS.heatAlertC) {
    flags.push({
      code: "heat_stress",
      label: "Severe heat observed",
      severity: "alert",
      detail: `${m.max_temp_c}°C peak observed today — at or above ${RISK_THRESHOLDS.heatAlertC}°C, a severe heat-stress threshold for most staple crops and livestock.`,
    });
  } else if (m.max_temp_c >= RISK_THRESHOLDS.heatWatchC) {
    flags.push({
      code: "heat_stress",
      label: "High daytime heat observed",
      severity: "watch",
      detail: `${m.max_temp_c}°C peak observed today — above the ${RISK_THRESHOLDS.heatWatchC}°C watch threshold.`,
    });
  }

  // Wind: dust, transpiration stress, and light-structure/logistics risk.
  //
  // ADDED 2026-12-04: gated on wind_data_available for the same reason as
  // precipitation above — a missing reading defaults to 0 km/h internally,
  // which would otherwise read as "calm" rather than "unmeasured."
  if (!m.wind_data_available) {
    flags.push({
      code: "wind_data_unavailable",
      label: "Wind data unavailable",
      severity: "info",
      detail:
        "No wind-speed reading was available from the weather provider for this cluster today — wind risk assessment is skipped rather than assumed from a missing value.",
    });
  } else if (m.avg_wind_kmh >= RISK_THRESHOLDS.windWatchKmh) {
    flags.push({
      code: "high_wind",
      label: "Elevated wind speeds observed",
      severity: "watch",
      detail: `${m.avg_wind_kmh} km/h average wind today — above ${RISK_THRESHOLDS.windWatchKmh} km/h, a risk threshold for light structures and open-air drying/storage.`,
    });
  } else if (m.avg_wind_kmh >= RISK_THRESHOLDS.windInfoKmh) {
    flags.push({
      code: "high_wind",
      label: "Breezy conditions observed",
      severity: "info",
      detail: `${m.avg_wind_kmh} km/h average wind today — above ${RISK_THRESHOLDS.windInfoKmh} km/h.`,
    });
  }

  return flags;
}

export function buildCompactTelemetry(clusterMetrics: ClusterMetrics[]) {
  return clusterMetrics.map((m) => ({
    zone: m.geo_zone,
    location: `${m.state_label} (${m.cluster_name})`,
    // ADDED 2026-12-03 (sunshine), extended 2026-12-04 to every field: null
    // (not a fabricated 0) when no real reading was obtained for that field
    // — see the *_data_available flags on ClusterMetrics. buildAiPrompt()
    // below tells the model explicitly what a null here means, so it
    // reports "data unavailable" instead of a confident wrong number.
    rainMm: m.precip_data_available ? m.total_precip_mm : null,
    rhPct: m.humidity_data_available ? m.avg_humidity_pct : null,
    windKmh: m.wind_data_available ? m.avg_wind_kmh : null,
    avgC: m.temp_data_available ? m.avg_temp_c : null,
    maxC: m.temp_data_available ? m.max_temp_c : null,
    minC: m.temp_data_available ? m.min_temp_c : null,
    sunHrs: m.sunshine_data_available ? m.total_sunshine_hrs : null,
    flags: m.risk_flags.map((f) => f.label),
  }));
}

// FIXED 2026-12-01: this hardcoded "24 Nigerian agricultural clusters" was
// stale since migration 0010 added 5 more (29 total, 2026-11-27) — the sweep
// that round did to fix every other "24 clusters" string
// (schema.sql, AgentBriefPanel.tsx, DomainPicker.tsx, GicDashboard.tsx,
// route.ts, chat-logic.ts, export-logic.ts, README.md) missed this one,
// since the literal string lives here in ingest-logic.ts, not in route.ts
// itself. compactTelemetry itself was never wrong (it's built from whatever
// clusterMetrics the caller passes, with no hardcoded count) — only this
// prompt text was telling the model the wrong scope every single night.
export function buildAiPrompt(
  obsDate: string,
  cutoffHour: number,
  compactTelemetry: ReturnType<typeof buildCompactTelemetry>
): string {
  return [
    `Analyze ONLY the following experienced/observed weather telemetry for ${obsDate}`,
    `(00:00 to ${String(cutoffHour).padStart(2, "0")}:00 WAT) across all 29 Nigerian`,
    `agricultural clusters. This is observational data already measured — it is NOT a`,
    `forecast, and you must not speculate about future conditions. Ground every claim`,
    `strictly in the numbers given below; do not invent locations, dates, or figures`,
    `that are not present in this telemetry.`,
    "",
    `Each cluster's "flags" array was computed deterministically by fixed threshold`,
    `rules, not by you — treat it as ground truth. Your agronomic_implication for a`,
    `cluster must be consistent with its flags (explain/contextualize them in plain`,
    `language) and must never assert an agronomic risk that isn't backed by a flag or`,
    `a plainly-stated number in the telemetry itself.`,
    "",
    `A null value for any telemetry field (rainMm, rhPct, windKmh, avgC, maxC, minC,`,
    `sunHrs) for a cluster means no reading was available from the weather provider`,
    `for that field that day — say the data is unavailable for that cluster and`,
    `metric; never report a null as zero, or as any other number.`,
    "",
    "Telemetry (JSON):",
    JSON.stringify(compactTelemetry),
  ].join("\n");
}
