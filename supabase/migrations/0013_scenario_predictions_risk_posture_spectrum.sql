-- ============================================================================
-- Run this once, in order, after 0001-0012, against the same Supabase
-- project those already ran against.
--
-- Migration 0013: scenario_predictions.branch — 4-tier risk-posture spectrum
--
-- Replaces the original 3-branch action model (do_nothing/act_a/act_b, set
-- in migration 0008) with a 4-tier conservative-to-bullish risk-posture
-- spectrum: conservative, cautious, constructive, bullish — per the user's
-- explicit request to "introduce a fourth scenario" spanning
-- "conservative/bearish/precautionary to optimistic/bullish/cavalier." See
-- src/lib/scenarios/scenario-logic.ts's SCENARIO_BRANCHES for the
-- application-level source of truth this constraint mirrors.
--
-- This is one ordered spectrum, not four unrelated options: conservative is
-- the most cautious/defensive read of the data a scenario set can honestly
-- support, bullish is the most opportunity-forward/assertive read, and
-- cautious/constructive are the two intermediate steps between them.
--
-- NOT VALID is used deliberately: Sub-phase 6 Step 2's pilot has been
-- user-triggered-only and low-volume, but this migration does not assume
-- scenario_predictions is empty, and does not attempt to remap any existing
-- do_nothing/act_a/act_b rows to the new branch names. NOT VALID means
-- Postgres does not retroactively check existing rows against the new list
-- — any historical rows from the old 3-branch pilot keep their original
-- branch value untouched as an honest historical record (consistent with
-- this table's own 'superseded' status, which exists for exactly this kind
-- of "the old record stays, a new one supersedes it" case) — while every
-- new INSERT/UPDATE from this migration forward is checked against the new
-- 4-tier list. If a historical report ever needs to compare old and new
-- branch values side by side, filter on predicted_at relative to this
-- migration's run date rather than assuming every row shares one scheme.
-- ============================================================================

alter table public.scenario_predictions
  drop constraint if exists scenario_predictions_branch_check;

alter table public.scenario_predictions
  add constraint scenario_predictions_branch_check
  check (branch in ('conservative', 'cautious', 'constructive', 'bullish'))
  not valid;
