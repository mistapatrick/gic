-- ============================================================================
-- Migration 0014: feature flag for the unified commodity-scenario generation
-- route (redesign round starting 2026-12-04 — see
-- claude/gic-phase-1-build-plan.md). Replaces the two per-domain scenario
-- flags (production_conditions_scenarios, commodity_prices_scenarios) with
-- one shared flag gating POST /api/scenarios/commodity — the single
-- generation action now reachable identically from either a crop's Produce
-- Stats detail page or its Produce Prices detail page, per the user's
-- explicit "merge into one shared scenario per crop" decision.
--
-- Starts disabled (false), same cautious-by-default posture as every other
-- flag in this codebase — flip on only after verifying a real generation
-- run against this project's own live Supabase + AI keys.
--
-- The two old per-domain flags are left in place, unused, rather than
-- dropped: no code path reads them once CommodityPricesCard.tsx/
-- ProductionConditionsCard.tsx are replaced by the new list+detail pages,
-- and deleting a feature_flags row a future reader might still expect to
-- find is a needless risk for a free-tier project with no rollback tooling
-- beyond another migration. Same reasoning applies to the two now-orphaned
-- routes (api/scenarios/{production-conditions,commodity-prices}) — left in
-- place, still gated behind their own (now-unused, still-false) flags, so a
-- stray direct POST to either is refused exactly as it was before this
-- round.
-- ============================================================================

insert into public.feature_flags (key, enabled) values
  ('commodity_scenarios', false)
on conflict (key) do nothing;
