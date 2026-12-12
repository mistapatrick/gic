import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { DomainPageHeader } from "@/components/DomainPageHeader";
import { summarizeTrackRecord, type ResolvedOutcome } from "@/lib/scenarios/track-record-logic";

// Always fresh: a new resolution run (the daily GitHub Action) changes these
// numbers, and Next's cache has no way to know that happened — same
// force-dynamic reasoning as every other data-dependent page here.
export const dynamic = "force-dynamic";

interface OutcomeRow {
  within_range: boolean;
  divergence_pct: number | null;
  resolved_at: string;
  observed_value: number | null;
  scenario_predictions: {
    commodity: string;
    branch: string;
    unit: string | null;
    predicted_range_low: number | null;
    predicted_range_high: number | null;
  } | null;
}

function pct(n: number | null): string {
  return n === null ? "—" : `${n}%`;
}

export default async function TrackRecordPage() {
  const supabase = getSupabaseBrowserClient();

  const { data } = await supabase
    .from("prediction_outcomes")
    .select(
      "within_range, divergence_pct, resolved_at, observed_value, scenario_predictions!inner(commodity, branch, unit, predicted_range_low, predicted_range_high)"
    )
    .order("resolved_at", { ascending: false })
    .limit(1000);

  const rows = (data ?? []) as unknown as OutcomeRow[];
  const outcomes: ResolvedOutcome[] = rows
    .filter((r) => r.scenario_predictions !== null)
    .map((r) => ({
      within_range: r.within_range,
      divergence_pct: r.divergence_pct,
      branch: r.scenario_predictions!.branch,
      commodity: r.scenario_predictions!.commodity,
    }));
  const summary = summarizeTrackRecord(outcomes);

  return (
    <div className="min-h-screen bg-brand-white">
      <DomainPageHeader title="Track record" />
      <main className="mx-auto max-w-4xl px-4 py-8 lg:px-8">
        <div className="mb-8">
          <h1 className="text-2xl font-bold text-brand-ink">Scenario track record</h1>
          <p className="mt-2 text-sm text-brand-ink-soft">
            How often GIC&rsquo;s business scenarios have landed in range once the real figure came
            in. Every prediction is graded against GIC&rsquo;s own observed data, not re-stated from
            memory. Only resolved predictions appear here.
          </p>
        </div>

        {summary.total === 0 ? (
          <div className="rounded-lg border border-brand-grey-green bg-brand-grey-green/10 p-6 text-sm text-brand-ink-soft">
            No scenarios have been resolved yet. Predictions are graded automatically once their
            resolution date passes and the real figure is available, so this page fills in as the
            first scenarios come due.
          </div>
        ) : (
          <>
            <section className="mb-8 grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="rounded-lg border border-brand-grey-green p-4">
                <div className="text-3xl font-bold text-brand-ink">{pct(summary.hitRatePct)}</div>
                <div className="mt-1 text-xs font-medium uppercase tracking-wide text-brand-ink-soft">
                  In-range rate
                </div>
              </div>
              <div className="rounded-lg border border-brand-grey-green p-4">
                <div className="text-3xl font-bold text-brand-ink">
                  {summary.hits}/{summary.total}
                </div>
                <div className="mt-1 text-xs font-medium uppercase tracking-wide text-brand-ink-soft">
                  Predictions in range
                </div>
              </div>
              <div className="rounded-lg border border-brand-grey-green p-4">
                <div className="text-3xl font-bold text-brand-ink">
                  {pct(summary.meanAbsDivergencePct)}
                </div>
                <div className="mt-1 text-xs font-medium uppercase tracking-wide text-brand-ink-soft">
                  Avg. miss size
                </div>
              </div>
            </section>

            <section className="mb-8">
              <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-brand-ink-soft">
                By risk posture
              </h2>
              <div className="overflow-hidden rounded-lg border border-brand-grey-green">
                <table className="w-full text-sm">
                  <thead className="bg-brand-grey-green/20 text-left text-xs uppercase tracking-wide text-brand-ink-soft">
                    <tr>
                      <th className="px-4 py-2 font-medium">Posture</th>
                      <th className="px-4 py-2 font-medium">Resolved</th>
                      <th className="px-4 py-2 font-medium">In range</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.byBranch.map((g) => (
                      <tr key={g.key} className="border-t border-brand-grey-green/60">
                        <td className="px-4 py-2 capitalize text-brand-ink">{g.key}</td>
                        <td className="px-4 py-2 text-brand-ink-soft">{g.total}</td>
                        <td className="px-4 py-2 text-brand-ink">{pct(g.hitRatePct)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section>
              <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-brand-ink-soft">
                By commodity
              </h2>
              <div className="overflow-hidden rounded-lg border border-brand-grey-green">
                <table className="w-full text-sm">
                  <thead className="bg-brand-grey-green/20 text-left text-xs uppercase tracking-wide text-brand-ink-soft">
                    <tr>
                      <th className="px-4 py-2 font-medium">Commodity</th>
                      <th className="px-4 py-2 font-medium">Resolved</th>
                      <th className="px-4 py-2 font-medium">In range</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.byCommodity.map((g) => (
                      <tr key={g.key} className="border-t border-brand-grey-green/60">
                        <td className="px-4 py-2 text-brand-ink">{g.key}</td>
                        <td className="px-4 py-2 text-brand-ink-soft">{g.total}</td>
                        <td className="px-4 py-2 text-brand-ink">{pct(g.hitRatePct)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
