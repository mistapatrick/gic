import { NextResponse } from "next/server";
import { generateObject } from "ai";
import { withAiFallback } from "@/lib/ai-models";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import {
  FoodSecurityBriefSchema,
  buildFoodSecurityTelemetry,
  buildFoodSecurityBriefPrompt,
} from "@/lib/domains/food-security/brief-logic";
import { summarizeFoodSecurity, type FoodSecurityRowInput } from "@/lib/domains/food-security/summary-logic";

// force-dynamic, not revalidate: Next's time-based route cache has no way to
// know the Supabase table changed, which once served a stale "no data"
// synthesis long after data existed (see /api/production-conditions-brief).
export const dynamic = "force-dynamic";

const NO_DATA_SUMMARY = "No food security data has been ingested yet.";
const AI_UNAVAILABLE_SUMMARY =
  "Food security figures are available below, but the AI synthesis step did not complete for this request.";

interface BriefRow extends FoodSecurityRowInput {
  reference_period_start: string;
}

export async function GET() {
  let rows: BriefRow[] = [];
  try {
    const supabase = getSupabaseBrowserClient();
    const result = await supabase
      .from("food_security_observations")
      .select("admin1_name, admin_level, ipc_phase, population_in_phase, reference_period_start")
      .eq("ipc_type", "current")
      .neq("ipc_phase", "all")
      .order("reference_period_start", { ascending: false })
      .limit(1000);
    if (result.error) {
      console.error("[food-security-brief] query failed:", result.error);
      return NextResponse.json({ error: "Could not load food security data." }, { status: 500 });
    }
    rows = (result.data as BriefRow[]) ?? [];
  } catch (err) {
    console.error("[food-security-brief] Supabase client unavailable:", err);
    return NextResponse.json({ national_summary: NO_DATA_SUMMARY, standout_insights: [] });
  }

  if (rows.length === 0) {
    return NextResponse.json({ national_summary: NO_DATA_SUMMARY, standout_insights: [] });
  }

  // Synthesize only the latest reference period, matching what the card shows.
  const latestPeriod = rows.reduce(
    (max, r) => (r.reference_period_start > max ? r.reference_period_start : max),
    rows[0].reference_period_start
  );
  const summary = summarizeFoodSecurity(rows.filter((r) => r.reference_period_start === latestPeriod));
  const telemetry = buildFoodSecurityTelemetry(summary);

  try {
    const result = await withAiFallback((model) =>
      generateObject({
        model,
        schema: FoodSecurityBriefSchema,
        prompt: buildFoodSecurityBriefPrompt(telemetry),
        abortSignal: AbortSignal.timeout(40_000),
      })
    );
    return NextResponse.json(result.object);
  } catch (err) {
    // Degrade gracefully: the per-state figures render regardless of whether
    // this synthesis succeeds.
    console.error("[food-security-brief] AI synthesis failed:", err);
    return NextResponse.json({ national_summary: AI_UNAVAILABLE_SUMMARY, standout_insights: [] });
  }
}
