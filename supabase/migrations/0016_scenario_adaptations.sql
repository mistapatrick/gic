-- ============================================================================
-- Run this once, in order, after 0001-0015, against the same Supabase project.
--
-- Migration 0016: scenario_adaptations — Sub-phase 6 Step 3 (Adaptation).
--
-- An append-only log of how a still-active prediction is tracking against new
-- observed data as it arrives, BEFORE its resolution date. The daily
-- adaptation pass (scripts/adapt-active-scenarios.ts) compares the latest
-- observed figure to each active prediction's range and, when the standing
-- has materially changed since the last note, appends a row here. This never
-- touches the original scenario_predictions row — the point of Step 3 is to
-- record how a call is evolving without overwriting it, so Step 4's
-- resolution still grades the original prediction fairly.
--
-- Same RLS as the other scenario tables: public read, service-role-write-only.
-- ============================================================================

create table if not exists public.scenario_adaptations (
  id bigint generated always as identity primary key,
  prediction_id bigint not null references public.scenario_predictions(id) on delete cascade,
  observed_value numeric,
  observed_date date,
  within_range boolean,
  divergence_pct numeric,
  note text,
  created_at timestamptz not null default now()
);

create index if not exists scenario_adaptations_prediction_idx
  on public.scenario_adaptations (prediction_id, created_at desc);

alter table public.scenario_adaptations enable row level security;

drop policy if exists "Public read scenario adaptations" on public.scenario_adaptations;
create policy "Public read scenario adaptations" on public.scenario_adaptations
  for select using (true);

revoke insert, update, delete on public.scenario_adaptations from anon, authenticated;
