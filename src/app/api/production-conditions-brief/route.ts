import { NextResponse } from "next/server";
import { generateObject } from "ai";
import { withAiFallback } from "@/lib/ai-models";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import {
  ProductionBriefSchema,
  buildCompactProductionTelemetry,
  buildProductionBriefPrompt,
  type ProductionBriefRow,
} from "@/lib/domains/production-conditions/brief-logic";

/**
 * AI synthesis for the production_conditions public card. This route takes
 * no request input and reads only already-public data (the same anon-key,
 * RLS-public-read client the card itself uses — see
 * src/app/api/brief-card/[slug]/route.tsx for the same pattern), so it
 * carries no more exposure than the card it's summarizing.
 *
 * FIXED 2026-11-28: this used to carry `export const revalidate = 3600`
 * with no `dynamic` override, to cache the AI synthesis for an hour rather
 * than generating it per visitor (see src/lib/ai-models.ts on why the
 * Gemini free tier's daily request budget matters here). That makes a
 * GET route handler eligible for Next's static/ISR caching — Next runs it
 * once (at build time, or on the first real request) and serves that
 * cached response for up to an hour, regenerating only on a later request
 * after the window elapses. The very first time this route ever ran,
 * production_conditions was still empty (before any FAOSTAT backfill had
 * been loaded), so the cached response was this route's own
 * NO_DATA_SUMMARY fallback below — and that stale "no data" response kept
 * being served long after real data existed, exactly what the user
 * reported on 2026-11-28 ("it says No production data has been ingested
 * yet when I have uploaded production data"), because Next's cache has no
 * way to know the underlying Supabase table changed. `force-dynamic`
 * matches the pattern every other data-dependent route in this codebase
 * already uses (see /api/scenarios/production-conditions,
 * /api/scenarios/commodity-prices, /api/brief-card/[slug]) — this route
 * now runs fresh on every request instead. Given this product's traffic
 * (an internal small-business tool, not a public high-traffic site) and
 * that `withAiFallback` already spreads load across multiple providers,
 * generating per-visit is the safer default; if Gemini-quota exhaustion
 * ever becomes a real problem, re-introduce caching as an explicit,
 * database-backed "last generated at" check inside this handler (so a
 * write to production_conditions can deliberately invalidate it) rather
 * than Next's time-based route-segment cache, which has no visibility
 * into when the underlying data last changed.
 */
export const dynamic = "force-dynamic";

const NO_DATA_SUMMARY = "No production data has been ingested yet.";
const AI_UNAVAILABLE_SUMMARY =
  "Production figures are available below, but the AI synthesis step did not complete for this request.";

export async function GET() {
  // Constructing the client throws synchronously if the anon-key env vars
  // are missing (see src/lib/supabase/client.ts) — caught here, the same
  // defensive way isFeatureEnabled() treats the same throw, rather than
  // left to propagate. Besides a genuinely misconfigured deployment, this
  // also matters for `next build`'s static-generation pass: with
  // `revalidate` set and no `dynamic` override, Next executes this handler
  // once at build time to seed its cache, and a build environment may not
  // carry real Supabase credentials the way the Vercel runtime does.
  let data: ProductionBriefRow[] | null = null;
  try {
    const supabase = getSupabaseBrowserClient();
    const result = await supabase
      .from("production_conditions")
      .select("commodity, metric, value, unit, year")
      .eq("region", "National")
      .in("metric", [
        "production_quantity",
        "yield",
        "area_harvested",
        "stocks",
        "producing_animals_slaughtered",
      ])
      .order("year", { ascending: false });

    if (result.error) {
      console.error("[production-conditions-brief] query failed:", result.error);
      return NextResponse.json({ error: "Could not load production conditions data." }, { status: 500 });
    }
    data = result.data as ProductionBriefRow[];
  } catch (err) {
    console.error("[production-conditions-brief] Supabase client unavailable:", err);
    return NextResponse.json({ national_summary: NO_DATA_SUMMARY, standout_insights: [] });
  }

  const rows = data ?? [];
  if (rows.length === 0) {
    return NextResponse.json({ national_summary: NO_DATA_SUMMARY, standout_insights: [] });
  }

  const compactTelemetry = buildCompactProductionTelemetry(rows);

  try {
    const result = await withAiFallback((model) =>
      generateObject({
        model,
        schema: ProductionBriefSchema,
        prompt: buildProductionBriefPrompt(compactTelemetry),
        abortSignal: AbortSignal.timeout(40_000),
      })
    );
    return NextResponse.json(result.object);
  } catch (err) {
    // Degrade gracefully, same as the weather ingest route: the per-commodity
    // figures are already rendered by the card regardless of this synthesis
    // succeeding, so a Gemini outage shouldn't blank the whole card.
    console.error("[production-conditions-brief] AI synthesis failed:", err);
    return NextResponse.json({ national_summary: AI_UNAVAILABLE_SUMMARY, standout_insights: [] });
  }
}
