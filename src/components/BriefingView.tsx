"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { History, Loader2, Printer, Sparkles } from "lucide-react";
import { ScenarioBranchCard } from "./ScenarioBranchCard";
import {
  describeSignalSource,
  type ScenarioBatch,
} from "@/lib/scenarios/briefing-logic";

/**
 * Per-crop scenario briefing page (Task #107), updated for the redesign
 * round starting 2026-12-04 (see claude/gic-phase-1-build-plan.md) per the
 * user's confirmed decisions: a crop's scenario generation is now unified
 * (one shared action per crop, triggered identically from either the
 * Produce Stats or Produce Prices detail page) and opening this page with
 * `?generate=1` in the URL auto-generates a fresh scenario immediately,
 * rather than requiring a separate "view existing, then generate" step.
 *
 * The latest generation is shown first, with every earlier generation
 * retained and reachable below it (unchanged from the original Task #107
 * design), so the reader can see the picture evolve over time rather than
 * only ever seeing one snapshot.
 *
 * "Downloaded or printed" is served by the browser's own Print dialog
 * (window.print(), with "Save as PDF" as a print destination) rather than
 * a separate image/PDF-generation route — see this file's original
 * 2026-12-04 comment for why.
 */

function formatGeneratedAt(iso: string): string {
  return new Date(iso).toLocaleString("en-NG", {
    dateStyle: "long",
    timeStyle: "short",
  });
}

function batchKey(batch: ScenarioBatch): string {
  return [batch.predictedAt, batch.signalSourceTable, batch.region].join("::");
}

function batchSubtitle(batch: ScenarioBatch): string {
  const sourceAndRegion =
    batch.region !== "National"
      ? `${describeSignalSource(batch.signalSourceTable)} · ${batch.region}`
      : describeSignalSource(batch.signalSourceTable);
  return `${formatGeneratedAt(batch.predictedAt)} · ${sourceAndRegion}`;
}

function BatchBranches({ batch }: { batch: ScenarioBatch }) {
  return (
    <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4 print:grid-cols-2">
      {batch.branches.map((branch) => (
        <ScenarioBranchCard key={branch.branch} branch={branch} className="print:break-inside-avoid" />
      ))}
    </div>
  );
}

export interface BriefingViewProps {
  commodity: string;
  cropEmoji: string;
  batches: ScenarioBatch[];
  /** Gates the "Generate new scenario" button and auto-generate-on-open
   * behavior — mirrors every other scenario flag's server-side re-check:
   * this is a UI convenience, not the access control (the route itself
   * re-checks before spending an AI call). */
  scenariosEnabled: boolean;
}

export function BriefingView({ commodity, cropEmoji, batches, scenariosEnabled }: BriefingViewProps) {
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const autoFired = useRef(false);
  const router = useRouter();
  const pathname = usePathname();

  async function handleGenerate() {
    setGenerating(true);
    setGenerateError(null);
    try {
      const res = await fetch("/api/scenarios/commodity", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commodity }),
      });
      const parsedBody: unknown = await res.json().catch(() => ({}));
      const body = (parsedBody ?? {}) as { error?: string };
      if (!res.ok) {
        setGenerateError(body.error ?? "Could not model a scenario for this crop.");
        return;
      }
      // Re-runs this page's server component, re-fetching scenario_predictions
      // so the freshly generated batch appears without a full page reload.
      router.refresh();
    } catch {
      setGenerateError("Could not reach the scenario modeling service.");
    } finally {
      setGenerating(false);
    }
  }

  // Auto-generate-on-open: reads the query param directly off
  // window.location rather than next/navigation's useSearchParams() so
  // this component never needs a Suspense boundary for it. Guarded by a
  // ref (not state) so React's dev-mode double-invoke of effects can never
  // fire a second generation.
  useEffect(() => {
    if (autoFired.current) return;
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("generate") !== "1") return;
    if (!scenariosEnabled) return;
    autoFired.current = true;
    // Deferred to a microtask so the state updates inside handleGenerate()
    // never run synchronously within this effect's own body — React's
    // react-hooks/set-state-in-effect rule flags that as a cascading-render
    // risk; this is functionally identical, just scheduled one tick later.
    queueMicrotask(() => {
      handleGenerate().finally(() => {
        // Strip ?generate=1 once the attempt (success or failure) is done,
        // so refreshing the page never re-triggers a second generation.
        router.replace(pathname);
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const generateButton = scenariosEnabled && (
    <button
      type="button"
      onClick={handleGenerate}
      disabled={generating}
      className="inline-flex items-center gap-2 rounded-lg border border-brand-teal/30 bg-brand-mint-pale/60 px-3 py-2 text-sm font-semibold text-brand-teal-dark transition hover:bg-brand-mint-pale disabled:cursor-not-allowed disabled:opacity-50"
    >
      {generating ? (
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
      ) : (
        <Sparkles className="h-4 w-4" aria-hidden="true" />
      )}
      {generating ? "Modeling…" : "Generate new scenario"}
    </button>
  );

  if (batches.length === 0) {
    return (
      <div className="rounded-xl border border-brand-grey-green bg-brand-mint-pale/40 p-6 text-center">
        <p className="text-3xl leading-none">{cropEmoji}</p>
        <h1 className="mt-2 text-lg font-bold text-brand-ink">{commodity}</h1>

        {generating ? (
          <p className="mx-auto mt-3 flex items-center justify-center gap-2 text-sm text-brand-ink-soft">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Modeling a fresh business scenario…
          </p>
        ) : (
          <p className="mx-auto mt-2 max-w-md text-sm text-brand-ink-soft">
            No business scenario has been generated yet for {commodity}.
            {scenariosEnabled
              ? " Generate one below — once it exists, it will appear here, dated, from then on."
              : " Business scenarios aren't enabled yet."}
          </p>
        )}

        {generateError && (
          <p className="mx-auto mt-3 max-w-md rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {generateError}
          </p>
        )}

        {!generating && scenariosEnabled && (
          <button
            type="button"
            onClick={handleGenerate}
            className="mt-4 inline-flex items-center gap-2 rounded-lg border border-brand-teal bg-brand-teal px-4 py-2 text-sm font-semibold text-brand-white transition hover:bg-brand-teal-dark"
          >
            <Sparkles className="h-4 w-4" aria-hidden="true" />
            Generate business scenario
          </button>
        )}
      </div>
    );
  }

  const [latest, ...history] = batches;

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-3xl leading-none">{cropEmoji}</p>
          <h1 className="mt-2 text-2xl font-bold text-brand-ink">{commodity}</h1>
          <p className="mt-1 text-sm text-brand-ink-soft">Generated {batchSubtitle(latest)}</p>
          <p className="mt-0.5 text-xs text-brand-muted">{latest.resolutionMetric}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 print:hidden">
          {generateButton}
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 rounded-lg border border-brand-teal bg-brand-teal px-4 py-2 text-sm font-semibold text-brand-white transition hover:bg-brand-teal-dark"
          >
            <Printer className="h-4 w-4" aria-hidden="true" />
            Print / Save as PDF
          </button>
        </div>
      </div>

      {generateError && (
        <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 print:hidden">
          {generateError}
        </p>
      )}

      <BatchBranches batch={latest} />

      {history.length > 0 && (
        <section className="mt-8 print:mt-6" aria-label="Scenario history">
          <div className="flex items-center gap-2 border-t border-brand-grey-green pt-4">
            <History className="h-4 w-4 text-brand-teal print:hidden" aria-hidden="true" />
            <h2 className="text-xs font-bold uppercase tracking-wider text-brand-teal">
              History ({history.length} earlier {history.length === 1 ? "scenario" : "scenarios"})
            </h2>
          </div>

          <ul className="mt-2 divide-y divide-brand-grey-green print:space-y-4 print:divide-y-0">
            {history.map((batch) => {
              const key = batchKey(batch);
              const expanded = expandedKey === key;
              return (
                <li key={key} className="py-3 print:py-0">
                  <button
                    type="button"
                    onClick={() => setExpandedKey(expanded ? null : key)}
                    aria-expanded={expanded}
                    className="flex w-full items-center justify-between gap-3 text-left print:hidden"
                  >
                    <span className="text-sm text-brand-ink">{batchSubtitle(batch)}</span>
                    <span className="shrink-0 text-xs font-medium text-brand-teal">
                      {expanded ? "Hide" : "View"}
                    </span>
                  </button>
                  {/* On paper every batch prints in full regardless of the
                      on-screen expand/collapse state. */}
                  <div className={expanded ? "block" : "hidden print:block"}>
                    <p className="mt-1 hidden text-xs text-brand-ink-soft print:block">
                      {batchSubtitle(batch)} — {batch.resolutionMetric}
                    </p>
                    <BatchBranches batch={batch} />
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <p className="mt-8 text-center text-[11px] text-brand-muted print:mt-6">
        Modeled by GIC&apos;s scenario engine from observed telemetry — not a guarantee of future
        prices, production, or outcomes.
      </p>
    </div>
  );
}
