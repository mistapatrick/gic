"use client";

import { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { isFeatureEnabled } from "@/lib/feature-flags";
import {
  summarizeFoodSecurity,
  IPC_PHASES,
  type AreaFoodSecurity,
  type FoodSecurityRowInput,
  type IpcPhaseKey,
} from "@/lib/domains/food-security/summary-logic";

interface FoodSecurityRow extends FoodSecurityRowInput {
  reference_period_start: string;
}

interface FoodSecurityBrief {
  national_summary: string;
  standout_insights: string[];
}

// Growthly severity ramp: three deepening shades of brand teal for the
// manageable-to-serious phases, then red for the dire phases (Emergency,
// Famine). A glance at a bar reads teal → red, keeping the product's own
// palette while red still flags where the situation is most severe.
const PHASE_META: Record<IpcPhaseKey, { label: string; color: string }> = {
  "1": { label: "Minimal", color: "#9FE1CB" },
  "2": { label: "Stressed", color: "#5DCAA5" },
  "3": { label: "Crisis", color: "#0F6E56" },
  "4": { label: "Emergency", color: "#C0392B" },
  "5": { label: "Famine", color: "#7A1515" },
};

function compact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return n.toLocaleString();
}

function PhaseBar({ area, height }: { area: AreaFoodSecurity; height: string }) {
  if (area.total === 0) {
    return <div className={`${height} w-full rounded bg-brand-grey-green/30`} />;
  }
  return (
    <div className={`flex ${height} w-full overflow-hidden rounded`}>
      {IPC_PHASES.map((p) => {
        const pct = (area.byPhase[p] / area.total) * 100;
        if (pct <= 0) return null;
        return (
          <div
            key={p}
            style={{ width: `${pct}%`, backgroundColor: PHASE_META[p].color }}
            title={`Phase ${p} — ${PHASE_META[p].label}: ${area.byPhase[p].toLocaleString()} (${pct.toFixed(1)}%)`}
          />
        );
      })}
    </div>
  );
}

/**
 * Public dashboard card for food_security (HDX HAPI — IPC/Cadre Harmonisé
 * acute food insecurity). Reorganised 2026-12-15 from a flat, phase-sorted
 * list (every state repeated once per phase across ten pages) into one row
 * per state: a severity distribution bar across phases 1-5, states ordered
 * most-affected first, with a national summary on top. Reads via the anon
 * browser client against the public RLS policy; hidden while the feature flag
 * is off.
 */
export function FoodSecurityCard() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [rows, setRows] = useState<FoodSecurityRow[]>([]);
  const [brief, setBrief] = useState<FoodSecurityBrief | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      const flagOn = await isFeatureEnabled("food_security");
      if (cancelled) return;
      setEnabled(flagOn);
      if (!flagOn) return;

      // AI synthesis is a non-critical enhancement over the figures: a failure
      // here leaves the bars rendering, just without the summary panel.
      fetch("/api/food-security-brief")
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (!cancelled && data && typeof data.national_summary === "string") {
            setBrief({ national_summary: data.national_summary, standout_insights: data.standout_insights ?? [] });
          }
        })
        .catch(() => {});

      try {
        const supabase = getSupabaseBrowserClient();
        const { data, error: fetchError } = await supabase
          .from("food_security_observations")
          .select("admin1_name, admin_level, ipc_phase, population_in_phase, reference_period_start")
          .eq("ipc_type", "current")
          .neq("ipc_phase", "all")
          .order("reference_period_start", { ascending: false })
          .limit(1000);

        if (cancelled) return;
        if (fetchError) {
          setError("Could not load food security data.");
          return;
        }
        setRows((data as FoodSecurityRow[]) ?? []);
      } catch {
        if (!cancelled) setError("Could not load food security data.");
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, []);

  if (enabled === null || enabled === false) return null;

  // Keep only the most recent reference period, then reshape to one summary
  // per area.
  const latestPeriod = rows.reduce(
    (max, r) => (r.reference_period_start > max ? r.reference_period_start : max),
    rows[0]?.reference_period_start ?? ""
  );
  const latestRows = rows.filter((r) => r.reference_period_start === latestPeriod);
  const { national, states } = summarizeFoodSecurity(latestRows);

  return (
    <div className="rounded-xl border border-brand-grey-green bg-brand-white p-6 shadow-sm">
      <h2 className="text-base font-semibold text-brand-teal-dark">Food security</h2>
      <p className="mt-1 text-sm text-brand-muted">
        Current acute food insecurity (IPC/Cadre Harmonisé) classification by state (source: HDX HAPI).
      </p>

      {error && <p className="mt-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      {!error && !national && states.length === 0 ? (
        <p className="mt-4 text-sm text-brand-muted">No food security data ingested yet.</p>
      ) : (
        <>
          {/* AI synthesis panel — read-only interpretation of the figures below. */}
          <section className="mt-4 rounded-xl border border-brand-grey-green bg-brand-mint-pale/40 p-4">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-brand-teal" aria-hidden="true" />
              <span className="text-xs font-bold uppercase tracking-wider text-brand-teal">
                AI Food Security Synthesis
              </span>
            </div>
            <p className="mt-2 text-sm leading-relaxed text-brand-ink">
              {brief?.national_summary ?? "Generating the latest food security synthesis…"}
            </p>
            {brief && brief.standout_insights.length > 0 && (
              <ul className="mt-3 flex flex-wrap gap-1.5">
                {brief.standout_insights.map((insight, i) => (
                  <li
                    key={i}
                    className="rounded-full border border-brand-teal/30 bg-brand-white px-2.5 py-1 text-[11px] font-medium text-brand-ink-soft"
                  >
                    {insight}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {national && (
            <div className="mt-5 rounded-lg border border-brand-grey-green bg-brand-grey-green/10 p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-sm font-semibold text-brand-ink">Nigeria — national</span>
                <span className="text-sm text-brand-ink-soft">
                  <span className="font-semibold text-brand-ink">{national.phase3plus.toLocaleString()}</span> in
                  Crisis or worse (Phase 3+) · {Math.round(national.fraction3plus * 100)}% of{" "}
                  {compact(national.total)}
                </span>
              </div>
              <div className="mt-3">
                <PhaseBar area={national} height="h-4" />
              </div>
            </div>
          )}

          {/* Legend */}
          <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1.5">
            {IPC_PHASES.map((p) => (
              <span key={p} className="flex items-center gap-1.5 text-xs text-brand-ink-soft">
                <span
                  className="inline-block h-3 w-3 rounded-sm"
                  style={{ backgroundColor: PHASE_META[p].color }}
                />
                {p} {PHASE_META[p].label}
              </span>
            ))}
          </div>

          {states.length > 0 && (
            <>
              <p className="mt-6 text-xs font-semibold uppercase tracking-wide text-brand-ink-soft">
                By state — most affected first
              </p>
              <ul className="mt-2 space-y-3">
                {states.map((area) => (
                  <li key={area.name} className="grid grid-cols-1 gap-1.5 sm:grid-cols-[9rem_1fr_auto] sm:items-center sm:gap-3">
                    <span className="truncate text-sm text-brand-ink">{area.name}</span>
                    <PhaseBar area={area} height="h-3" />
                    <span className="text-xs text-brand-ink-soft sm:text-right sm:whitespace-nowrap">
                      {compact(area.phase3plus)} in P3+ · {Math.round(area.fraction3plus * 100)}%
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}
