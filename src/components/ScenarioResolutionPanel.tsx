"use client";

import { useEffect, useState } from "react";

interface DuePrediction {
  id: number;
  commodity: string;
  region: string;
  branch: string;
  predicted_range_low: number | null;
  predicted_range_high: number | null;
  unit: string | null;
  resolution_metric: string | null;
  target_resolution_date: string;
  predicted_at: string;
  signal_source_table: string;
}

interface Candidate {
  price?: string;
  production?: string;
}

interface ScenarioSet {
  key: string;
  commodity: string;
  region: string;
  predictedAt: string;
  targetDate: string;
  resolutionMetric: string | null;
  branches: DuePrediction[];
}

function groupIntoSets(predictions: DuePrediction[]): ScenarioSet[] {
  const map = new Map<string, ScenarioSet>();
  for (const p of predictions) {
    const key = `${p.commodity}|${p.region}|${p.predicted_at}|${p.signal_source_table}`;
    const set =
      map.get(key) ??
      ({
        key,
        commodity: p.commodity,
        region: p.region,
        predictedAt: p.predicted_at,
        targetDate: p.target_resolution_date,
        resolutionMetric: p.resolution_metric,
        branches: [],
      } satisfies ScenarioSet);
    set.branches.push(p);
    map.set(key, set);
  }
  return [...map.values()];
}

/**
 * Super-admin confirm queue for the older free-text scenarios that the
 * automatic resolution job deliberately won't grade (no machine-resolvable
 * target). The admin reads the branches and the candidate observed value
 * GIC pulled from its own tables, enters the real figure, and confirms —
 * which grades every branch of that scenario set against it and records the
 * outcome. Empty until the first such scenarios come due.
 */
export function ScenarioResolutionPanel() {
  const [sets, setSets] = useState<ScenarioSet[]>([]);
  const [candidates, setCandidates] = useState<Record<string, Candidate>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [inputs, setInputs] = useState<Record<string, { value: string; date: string }>>({});
  const [actingKey, setActingKey] = useState<string | null>(null);

  async function fetchQueue(): Promise<{ sets: ScenarioSet[]; candidates: Record<string, Candidate> }> {
    const res = await fetch("/api/admin/scenario-resolutions");
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? "Failed to load the confirm queue");
    return { sets: groupIntoSets(body.predictions ?? []), candidates: body.candidates ?? {} };
  }

  async function handleRefresh() {
    setLoading(true);
    setError(null);
    try {
      const { sets: s, candidates: c } = await fetchQueue();
      setSets(s);
      setCandidates(c);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error — please try again.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const { sets: s, candidates: c } = await fetchQueue();
        if (!cancelled) {
          setSets(s);
          setCandidates(c);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Network error — please try again.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleConfirm(set: ScenarioSet) {
    const input = inputs[set.key];
    const value = Number(input?.value);
    if (!input?.value || !Number.isFinite(value)) {
      setError(`Enter the observed value for ${set.commodity} first.`);
      return;
    }
    if (!input?.date) {
      setError(`Enter the observed date for ${set.commodity} first.`);
      return;
    }
    setActingKey(set.key);
    setError(null);
    try {
      const res = await fetch("/api/admin/scenario-resolutions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          predictionIds: set.branches.map((b) => b.id),
          observedValue: value,
          observedDate: input.date,
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        setError(body.error ?? "Failed to confirm");
        return;
      }
      setSets((prev) => prev.filter((s) => s.key !== set.key));
    } catch {
      setError("Network error — please try again.");
    } finally {
      setActingKey(null);
    }
  }

  function setInput(key: string, field: "value" | "date", v: string) {
    setInputs((prev) => {
      const current = prev[key] ?? { value: "", date: "" };
      return { ...prev, [key]: { ...current, [field]: v } };
    });
  }

  return (
    <div className="rounded-xl border border-brand-grey-green bg-brand-white p-6 shadow-sm">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-brand-teal-dark">Scenarios awaiting resolution</h2>
          <p className="mt-1 text-sm text-brand-muted">
            Older scenarios with no automatic target. Confirm the real observed value to grade them into the
            track record.
          </p>
        </div>
        <button
          type="button"
          onClick={handleRefresh}
          disabled={loading}
          className="rounded-md border border-brand-grey-green px-3 py-1.5 text-xs font-medium text-brand-ink-soft hover:bg-brand-teal-soft disabled:opacity-60"
        >
          Refresh
        </button>
      </div>

      {error && <p className="mt-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      {loading ? (
        <p className="mt-4 text-sm text-brand-muted">Loading…</p>
      ) : sets.length === 0 ? (
        <p className="mt-4 text-sm text-brand-muted">Nothing awaiting confirmation.</p>
      ) : (
        <ul className="mt-4 space-y-4">
          {sets.map((set) => {
            const candidate = candidates[set.commodity];
            return (
              <li key={set.key} className="rounded-md border border-brand-grey-green px-4 py-3">
                <p className="text-sm font-medium text-brand-ink">
                  {set.commodity} · {set.region} · due {set.targetDate}
                </p>
                {set.resolutionMetric && (
                  <p className="mt-0.5 text-xs text-brand-muted">{set.resolutionMetric}</p>
                )}

                <ul className="mt-2 space-y-1">
                  {set.branches.map((b) => (
                    <li key={b.id} className="text-xs text-brand-ink-soft">
                      <span className="capitalize">{b.branch}</span>:{" "}
                      {b.predicted_range_low != null && b.predicted_range_high != null
                        ? `${b.predicted_range_low.toLocaleString()} – ${b.predicted_range_high.toLocaleString()} ${b.unit ?? ""}`
                        : "no numeric range"}
                    </li>
                  ))}
                </ul>

                {candidate && (candidate.price || candidate.production) && (
                  <p className="mt-2 text-xs text-brand-muted">
                    Candidate from GIC data:{" "}
                    {[candidate.price && `price ${candidate.price}`, candidate.production && `production ${candidate.production}`]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                )}

                <div className="mt-3 flex flex-wrap items-end gap-2">
                  <label className="text-xs text-brand-ink-soft">
                    Observed value
                    <input
                      type="number"
                      value={inputs[set.key]?.value ?? ""}
                      onChange={(e) => setInput(set.key, "value", e.target.value)}
                      className="mt-0.5 block w-40 rounded-md border border-brand-grey-green px-2 py-1 text-sm"
                    />
                  </label>
                  <label className="text-xs text-brand-ink-soft">
                    Observed date
                    <input
                      type="date"
                      value={inputs[set.key]?.date ?? ""}
                      onChange={(e) => setInput(set.key, "date", e.target.value)}
                      className="mt-0.5 block rounded-md border border-brand-grey-green px-2 py-1 text-sm"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={actingKey === set.key}
                    onClick={() => handleConfirm(set)}
                    className="rounded-md bg-brand-teal px-3 py-1.5 text-xs font-medium text-brand-white transition hover:bg-brand-teal-dark disabled:opacity-60"
                  >
                    Confirm &amp; grade
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
