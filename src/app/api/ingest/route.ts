import { NextRequest, NextResponse } from "next/server";
import { generateObject } from "ai";
import { withAiFallback } from "@/lib/ai-models";
import { z } from "zod";
import { getServerEnv } from "@/lib/env.server";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { isAuthorizedBearer } from "@/lib/auth/cron-auth";
import {
  AgentReportSchema,
  AI_SYNTHESIS_INCOMPLETE_SUMMARY,
  buildAiPrompt,
  buildCompactTelemetry,
  buildOpenMeteoUrl,
  getCutoffHour,
  getLagosDateParts,
  getPreviousLagosDate,
  OpenMeteoResponseSchema,
  parseIngestionResults,
  PLACEHOLDER_SUMMARIES,
  RECONSTRUCTED_NO_SYNTHESIS_SUMMARY,
  type ClusterRow,
} from "@/lib/domains/weather/ingest-logic";

// Vercel Hobby plan supports function durations up to 60s on this route.
export const maxDuration = 60;
export const dynamic = "force-dynamic";

// AgentReportSchema moved to ingest-logic.ts 2026-12-01 — see that file for
// why (shared with the new catch-up script for self-healed days).

export async function POST(req: NextRequest) {
  let env;
  try {
    env = getServerEnv();
  } catch (err) {
    // Misconfiguration, not a client error — log details server-side only.
    console.error("[ingest] environment misconfigured:", err);
    return NextResponse.json({ error: "Server misconfigured" }, { status: 500 });
  }

  if (!isAuthorizedBearer(req.headers.get("authorization"), env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const supabaseAdmin = getSupabaseAdminClient();

  // 1. Current date & elapsed hour in Africa/Lagos (GMT+1, no DST).
  const { obsDate, currentHour } = getLagosDateParts();
  const cutoffHour = getCutoffHour(currentHour);

  // FIXED 2026-11-29: both daily_observed_reports upserts below previously
  // omitted `generated_at` from their payload. Supabase's upsert (onConflict,
  // no ignoreDuplicates) compiles to `INSERT ... ON CONFLICT DO UPDATE SET
  // <only the columns in the payload>` — so a column left out of the payload
  // is simply never touched by the UPDATE branch, and `generated_at`'s
  // `default now()` only ever applies on the row's original INSERT. Once a
  // date's row exists, every later upsert that correctly refreshes
  // cutoff_hour_wat/cluster_metrics was silently leaving generated_at frozen
  // at whatever moment first created the row — observed directly against
  // 2026-11-28's report, which showed cutoff_hour_wat: 23 (a genuinely
  // complete day, confirmed against observed_hourly) next to a generated_at
  // nearly 24h stale, dated from the late-firing run that had created the
  // row as a thin single-hour stub the night before. Computed once per
  // request so both upserts below (self-heal + primary) that touch a report
  // in the same run record the same instant.
  const nowIso = new Date().toISOString();

  // 2. Fetch all clusters from Supabase (29 as of migration 0010; this
  //    query has no hardcoded count, so a future cluster addition needs no
  //    change here).
  const { data: clusters, error: clusterErr } = await supabaseAdmin
    .from("weather_clusters")
    .select("*")
    .order("id", { ascending: true });

  if (clusterErr || !clusters || clusters.length === 0) {
    console.error("[ingest] cluster query failed:", clusterErr);
    return NextResponse.json({ error: "Cluster query failed" }, { status: 500 });
  }

  // 3. Single batched Open-Meteo request. forecast_days=1 is needed just to
  //    get today's date back from the API at all; "strictly observed, never
  //    forecast" is enforced below by the hour-cutoff filter, not by this flag.
  const url = buildOpenMeteoUrl(clusters as ClusterRow[]);
  let omRes: Response;
  try {
    omRes = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
  } catch (err) {
    console.error("[ingest] Open-Meteo request failed:", err);
    return NextResponse.json({ error: "Open-Meteo fetch failed" }, { status: 502 });
  }
  if (!omRes.ok) {
    return NextResponse.json({ error: "Open-Meteo fetch failed" }, { status: 502 });
  }

  const rawOmData: unknown = await omRes.json();
  const omParsed = OpenMeteoResponseSchema.safeParse(rawOmData);
  if (!omParsed.success) {
    console.error("[ingest] Open-Meteo response failed validation:", omParsed.error.message);
    return NextResponse.json({ error: "Open-Meteo response shape unexpected" }, { status: 502 });
  }

  // 3b. Self-heal a missed previous day. This is the actual fix for the
  //     2026-11-22→27 weather staleness gap: a late-firing run (GitHub
  //     Actions' own scheduler can be delayed well past this route's 14-minute
  //     margin — confirmed from a live run that fired ~52 minutes late,
  //     already across the WAT midnight boundary) used to silently discard
  //     the previous day's hours entirely, because step 4 below only ever
  //     kept rows matching the single `obsDate` it was called with. The prior
  //     day was then gone for good — nothing else re-requested it, and
  //     MIN_COMPLETE_CUTOFF_HOUR only controls which existing row the
  //     dashboard shows, not whether one gets written in the first place.
  //     The already-fetched Open-Meteo response (past_days=1) still has that
  //     full prior day in it, so: check whether yesterday's own report is
  //     already complete, and if not, extract and upsert it from this same
  //     response before doing anything else. Best-effort and non-fatal — any
  //     failure here is logged and the route proceeds to its normal obsDate
  //     handling below exactly as before.
  const previousDate = getPreviousLagosDate(obsDate);
  try {
    const { data: prevReport } = await supabaseAdmin
      .from("daily_observed_reports")
      .select("cutoff_hour_wat, national_summary, regional_insights")
      .eq("obs_date", previousDate)
      .maybeSingle();

    // 23, not MIN_COMPLETE_CUTOFF_HOUR (20): this checks "did we capture the
    // whole day," a stricter, write-side question than "is it good enough to
    // display," which is all the display threshold means.
    if (!prevReport || prevReport.cutoff_hour_wat < 23) {
      const backfill = parseIngestionResults(omParsed.data, clusters as ClusterRow[], previousDate, 23);
      if (backfill.hourlyRows.length > 0) {
        const { error: backfillHourlyErr } = await supabaseAdmin
          .from("observed_hourly")
          .upsert(backfill.hourlyRows, { onConflict: "cluster_id,obs_date,obs_hour" });
        if (backfillHourlyErr) {
          console.error("[ingest] previous-day self-heal hourly upsert failed:", backfillHourlyErr);
        } else {
          // NEVER clobber a real synthesis. The self-heal's only job is to
          // recover the previous day's raw telemetry (its hourly rows, full
          // cluster_metrics, and a true cutoff of 23). If a completed run
          // already wrote a genuine national_summary for that day, a later
          // self-heal must keep it — overwriting it with the placeholder is
          // exactly the regression that made working synthesis disappear from
          // days whose row happened to carry a cutoff below 23. A summary
          // counts as real when it is non-empty and not one of the known
          // placeholders; in that case we preserve both it and its
          // regional_insights, and only refresh cutoff_hour_wat +
          // cluster_metrics. Otherwise we (re)write the reconstructed
          // placeholder, which the backfill:weather-synthesis script later
          // heals into real prose. Either way the raw data is recovered.
          const existingSummary = (prevReport?.national_summary ?? "").trim();
          const hasRealSummary =
            existingSummary.length > 0 && !PLACEHOLDER_SUMMARIES.includes(existingSummary);

          const { error: backfillReportErr } = await supabaseAdmin.from("daily_observed_reports").upsert(
            {
              obs_date: previousDate,
              cutoff_hour_wat: 23,
              national_summary: hasRealSummary ? prevReport!.national_summary : RECONSTRUCTED_NO_SYNTHESIS_SUMMARY,
              regional_insights: hasRealSummary ? (prevReport!.regional_insights ?? []) : [],
              cluster_metrics: backfill.clusterMetrics,
              generated_at: nowIso,
            },
            { onConflict: "obs_date" }
          );
          if (backfillReportErr) {
            console.error("[ingest] previous-day self-heal report upsert failed:", backfillReportErr);
          } else {
            console.log(`[ingest] self-healed previous day ${previousDate} (was missing or incomplete).`);
          }
        }
      }
    }
  } catch (err) {
    console.error("[ingest] previous-day self-heal check failed:", err);
  }

  // 4. Filter strictly to obsDate hours 00:00..cutoffHour (experienced/observed only).
  const { hourlyRows, clusterMetrics } = parseIngestionResults(
    omParsed.data,
    clusters as ClusterRow[],
    obsDate,
    cutoffHour
  );

  if (hourlyRows.length === 0) {
    return NextResponse.json(
      { error: "No elapsed observation hours to ingest yet for this date" },
      { status: 422 }
    );
  }

  // 5. Idempotent upsert of hourly observations. `onConflict` on the unique
  //    (cluster_id, obs_date, obs_hour) key means re-running this job for the
  //    same night (a retried GitHub Actions run, a manual backfill) overwrites
  //    the same rows instead of creating duplicates or erroring.
  const { error: upsertErr } = await supabaseAdmin
    .from("observed_hourly")
    .upsert(hourlyRows, { onConflict: "cluster_id,obs_date,obs_hour" });

  if (upsertErr) {
    console.error("[ingest] hourly upsert failed:", upsertErr);
    return NextResponse.json({ error: "Database write failed" }, { status: 500 });
  }

  // 6. Generate a grounded observational summary via the free three-leg AI
  //    fallback chain (primary gemini-3.5-flash-lite, then gemini-3.1-flash-lite,
  //    then Groq's gpt-oss-120b, each attempted only after the previous one
  //    fails retryably — see src/lib/ai-models.ts for why Flash-Lite, not
  //    plain Flash, and why Groq's gpt-oss-120b, are the free-tier-appropriate
  //    choices here).
  const compactTelemetry = buildCompactTelemetry(clusterMetrics);
  let aiBrief: z.infer<typeof AgentReportSchema>;
  try {
    const result = await withAiFallback((model) =>
      generateObject({
        model,
        schema: AgentReportSchema,
        prompt: buildAiPrompt(obsDate, cutoffHour, compactTelemetry),
        abortSignal: AbortSignal.timeout(40_000),
      })
    );
    aiBrief = result.object;
  } catch (err) {
    console.error("[ingest] AI synthesis failed:", err);
    // Degrade gracefully: the raw telemetry has already been saved above, so
    // the dashboard's charts still update even if the AI brief fails for the
    // night. Save a neutral placeholder summary rather than losing the run.
    aiBrief = {
      national_summary: AI_SYNTHESIS_INCOMPLETE_SUMMARY,
      regional_insights: [],
    };
  }

  // 7. Save the daily report (also upsert — same idempotency guarantee).
  const { error: reportErr } = await supabaseAdmin.from("daily_observed_reports").upsert(
    {
      obs_date: obsDate,
      cutoff_hour_wat: cutoffHour,
      national_summary: aiBrief.national_summary,
      regional_insights: aiBrief.regional_insights,
      cluster_metrics: clusterMetrics,
      generated_at: nowIso,
    },
    { onConflict: "obs_date" }
  );

  if (reportErr) {
    console.error("[ingest] report upsert failed:", reportErr);
    return NextResponse.json({ error: "Database write failed" }, { status: 500 });
  }

  return NextResponse.json({
    status: "success",
    obs_date: obsDate,
    hours_ingested_per_cluster: cutoffHour + 1,
    clusters_processed: clusterMetrics.length,
  });
}
