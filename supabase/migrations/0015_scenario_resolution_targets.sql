-- ============================================================================
-- Run this once, in order, after 0001-0014, against the same Supabase
-- project the earlier migrations already ran against.
--
-- Migration 0015: scenario_predictions.resolution_signal + resolution_unit —
-- the machine-resolvable target that lets Sub-phase 7's resolution job
-- (Sub-phase 6 Step 4) grade a prediction against a real observed value
-- deterministically, instead of guessing which quantity the free-text
-- resolution_metric meant.
--
-- Why this is needed: a scenario's predicted_range_low/high are numeric, but
-- their unit (scenario_predictions.unit) and resolution_metric are both
-- free text the AI wrote, and the live unified route fuses production AND
-- price into one "commodity_overview" outlook. So when a prediction comes
-- due there is no single reliable column to compare it against. Rather than
-- auto-grade against a best-guess column (which would silently record wrong
-- accuracy numbers — the opposite of the trust asset a track record is meant
-- to be), these two columns name, at generation time, exactly which signal
-- resolves the prediction and in what unit:
--
--   resolution_signal: 'price'      -> grade against commodity_price_observations
--                      'production'  -> grade against production_conditions
--   resolution_unit:   the canonical unit the predicted range is expressed in
--                      (e.g. 'NGN/kg', 'tonnes'), so the resolver only
--                      auto-grades when the observed row's own unit matches,
--                      and defers to human confirmation otherwise rather than
--                      inventing a unit conversion.
--
-- Both are nullable on purpose. Rows written before this migration (the
-- existing free-text pilot scenarios) have null here; the resolution job
-- leaves those for the super-admin human-confirm queue rather than
-- auto-grading them, which is the "hybrid" the product owner chose:
-- deterministic auto-grading for new scenarios, human confirmation for the
-- legacy ones. Every scenario route from this migration forward sets both.
--
-- RLS is unchanged: scenario_predictions is already public-read,
-- service-role-write-only (migration 0008); adding columns needs no policy
-- change.
-- ============================================================================

alter table public.scenario_predictions
  add column if not exists resolution_signal text
    check (resolution_signal in ('price', 'production')),
  add column if not exists resolution_unit text;

-- The resolution job scans for due, machine-resolvable, still-active rows on
-- every run; this index keeps that scan cheap as the table grows.
create index if not exists scenario_predictions_resolution_due_idx
  on public.scenario_predictions (status, resolution_signal, target_resolution_date);
