import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { getCropEmoji } from "@/lib/domains/production-conditions/crop-emoji";
import { DomainPageHeader } from "@/components/DomainPageHeader";
import { BriefingView } from "@/components/BriefingView";
import { groupIntoBatches, type ScenarioPredictionRow } from "@/lib/scenarios/briefing-logic";

/**
 * Per-crop scenario briefing page (Task #107) — the page a crop click under
 * Stats or Pricing opens (wired in Task #108), and a page shareable/
 * bookmarkable on its own: a direct link to /briefing/<commodity> shows
 * whatever has been generated for that commodity so far, across both
 * domains that can trigger a scenario.
 *
 * force-dynamic because this always needs the freshest scenario_predictions
 * rows — a stale cached copy would defeat the entire point of a page whose
 * job is to show the latest, dated generation (see briefing-logic.ts's own
 * comment on why scenarios are dated snapshots, not static).
 *
 * No feature-flag gate here: scenario_predictions' own RLS is public-read
 * (migration 0008), and this page only ever reads what's already there —
 * if a flag that gated the "Generate Business Scenarios" button is later
 * switched off, previously generated history should stay reachable, not
 * disappear.
 */
export const dynamic = "force-dynamic";

interface PageParams {
  commodity: string;
}

export default async function BriefingPage({
  params,
}: {
  params: Promise<PageParams>;
}) {
  const { commodity: encodedCommodity } = await params;
  const commodity = decodeURIComponent(encodedCommodity);

  // Gates the "Generate new scenario" button / auto-generate-on-open
  // behavior (see BriefingView.tsx) — re-checked server-side on every POST
  // by the route itself too, same as every other scenario flag in this
  // codebase.
  const scenariosEnabled = await isFeatureEnabled("commodity_scenarios");

  const supabase = getSupabaseBrowserClient();
  const { data, error } = await supabase
    .from("scenario_predictions")
    .select(
      "id, signal_source_table, region, branch, narrative, predicted_range_low, predicted_range_high, unit, confidence_label, force_majeure_caveat, predicted_at, target_resolution_date, resolution_metric, status"
    )
    .eq("commodity", commodity)
    .order("predicted_at", { ascending: false });

  if (error) {
    console.error("[briefing] query failed:", error);
  }

  const rows = (data ?? []) as ScenarioPredictionRow[];
  const batches = groupIntoBatches(rows);

  return (
    <div className="min-h-screen bg-brand-white">
      <DomainPageHeader title={`Briefing — ${commodity}`} backHref="/commodity-prices" backLabel="Back" />
      <main className="mx-auto max-w-4xl px-4 py-8 lg:px-8 print:max-w-none print:px-6 print:py-4">
        <BriefingView
          commodity={commodity}
          cropEmoji={getCropEmoji(commodity)}
          batches={batches}
          scenariosEnabled={scenariosEnabled}
        />
      </main>
    </div>
  );
}
