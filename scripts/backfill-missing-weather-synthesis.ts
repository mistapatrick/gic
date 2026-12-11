/**
 * Catch-up job for a gap the self-heal backfill in /api/ingest/route.ts
 * (step 3b, added 2026-11-27 for the weather data-loss bug) deliberately
 * leaves behind: when a late-firing run has to reconstruct the previous
 * day's report from data it already has in hand, it skips the AI call on
 * purpose, to stay inside Vercel's 60s Hobby-tier budget on exactly the run
 * that's already running late. That backfilled row gets a real, complete
 * `cluster_metrics` (the weather numbers are correct and full), but its
 * `national_summary` is a fixed placeholder saying no synthesis was run,
 * forever, since nothing else ever revisits that row once
 * `cutoff_hour_wat` reads 23.
 *
 * This script is that revisit. It runs with no time pressure of its own
 * (unlike the ingest route, it isn't blocking a scheduled night's primary
 * write), so it's the right place to make the one AI call the self-heal
 * path intentionally skipped, reusing the exact same schema and prompt
 * builder the main route uses (see AgentReportSchema/buildAiPrompt in
 * ingest-logic.ts — this script duplicates neither) with the `cluster_metrics`
 * already stored on the row. No Open-Meteo re-fetch is needed: that data
 * was already captured correctly by the self-heal write, only the AI prose
 * on top of it was ever missing.
 *
 * Finds candidate rows by an exact match against the known placeholder
 * summaries (PLACEHOLDER_SUMMARIES: the self-heal path's reconstructed text
 * AND the live run's own "synthesis did not complete" fallback) rather than a
 * fuzzy substring search, so this can never pick up an unrelated report by
 * accident. A row whose AI call fails here (through
 * the full three-leg fallback chain) is left untouched for the next run of
 * this same script to retry — same non-fatal, best-effort posture as the
 * self-heal path itself.
 *
 * Intended to run on a schedule with headroom (e.g. once daily, or
 * manually), not inside the nightly ingest route's own budget. See
 * .github/workflows/ for how to wire this into its own cron if you want it
 * automatic; it's equally safe to just run by hand after noticing a
 * placeholder summary on the dashboard.
 *
 * Usage (mirrors scripts/seed-super-admin.ts's env-var convention):
 *   NEXT_PUBLIC_SUPABASE_URL=... \
 *   SUPABASE_SERVICE_ROLE_KEY=... \
 *   GOOGLE_GENERATIVE_AI_API_KEY=... \
 *   GROQ_API_KEY=... \
 *   npx tsx scripts/backfill-missing-weather-synthesis.ts
 *
 * Unlike scripts/run-production-conditions-bulk-backfill.ts, this file
 * needs no `--conditions=react-server` workaround: neither ingest-logic.ts
 * nor ai-models.ts imports the `server-only` package, so plain `tsx` runs
 * it directly.
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env.local" }); // no-op in CI (no .env.local there) — for local manual runs

import { generateObject } from "ai";
import { createClient } from "@supabase/supabase-js";
import { withAiFallback } from "../src/lib/ai-models";
import {
  AgentReportSchema,
  buildAiPrompt,
  buildCompactTelemetry,
  PLACEHOLDER_SUMMARIES,
} from "../src/lib/domains/weather/ingest-logic";
import type { ClusterMetrics } from "../src/lib/types";

interface PendingReportRow {
  obs_date: string;
  cutoff_hour_wat: number;
  cluster_metrics: ClusterMetrics[];
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceRoleKey) {
    console.error(
      "NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (see this file's header)."
    );
    process.exit(1);
  }
  if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY && !process.env.GROQ_API_KEY) {
    console.error(
      "Neither GOOGLE_GENERATIVE_AI_API_KEY nor GROQ_API_KEY is set — withAiFallback has no " +
        "provider to call. Set at least one (see this file's header)."
    );
    process.exit(1);
  }

  const admin = createClient(url, serviceRoleKey, { auth: { persistSession: false } });

  const { data, error } = await admin
    .from("daily_observed_reports")
    .select("obs_date, cutoff_hour_wat, cluster_metrics")
    // Both placeholder kinds: the reconstructed self-heal write AND the live
    // run's own "AI synthesis step did not complete" fallback. Either means
    // the telemetry is present but the prose is missing, which is exactly what
    // this script exists to fill. Matching only the reconstructed string used
    // to leave graceful-degrade days blank forever.
    .in("national_summary", [...PLACEHOLDER_SUMMARIES])
    .order("obs_date", { ascending: true });

  if (error) {
    console.error(`Query failed: ${error.message}`);
    process.exit(1);
  }

  const pending = (data ?? []) as PendingReportRow[];

  if (pending.length === 0) {
    console.log("Nothing pending — every report already has a real synthesis or a normal one.");
    return;
  }

  console.log(`Found ${pending.length} self-healed report(s) still missing a real synthesis:`);
  for (const row of pending) console.log(`  - ${row.obs_date}`);

  let fixed = 0;
  let stillFailing = 0;

  for (const row of pending) {
    const compactTelemetry = buildCompactTelemetry(row.cluster_metrics);
    try {
      const { object: aiBrief } = await withAiFallback((model) =>
        generateObject({
          model,
          schema: AgentReportSchema,
          prompt: buildAiPrompt(row.obs_date, row.cutoff_hour_wat, compactTelemetry),
          abortSignal: AbortSignal.timeout(40_000),
        })
      );

      const { error: updateErr } = await admin
        .from("daily_observed_reports")
        .update({
          national_summary: aiBrief.national_summary,
          regional_insights: aiBrief.regional_insights,
          generated_at: new Date().toISOString(),
        })
        .eq("obs_date", row.obs_date);

      if (updateErr) {
        console.error(`  ✗ ${row.obs_date}: synthesis generated but the update failed: ${updateErr.message}`);
        stillFailing++;
        continue;
      }

      console.log(`  ✓ ${row.obs_date}: real synthesis written.`);
      fixed++;
    } catch (err) {
      console.error(
        `  ✗ ${row.obs_date}: AI synthesis failed (all fallback legs exhausted): ` +
          (err instanceof Error ? err.message : String(err))
      );
      stillFailing++;
    }
  }

  console.log(`\nDone. ${fixed} fixed, ${stillFailing} still pending (will retry next run).`);
  if (stillFailing > 0) process.exit(1);
}

main().catch((err) => {
  console.error("Unexpected error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
