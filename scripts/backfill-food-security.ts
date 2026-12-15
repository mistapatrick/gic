/**
 * Runs the food_security (HDX HAPI) full backfill directly, outside Vercel's
 * request/response cycle.
 *
 * Why this exists: the admin Backfill panel runs this through /api/admin/backfill,
 * capped at 60 seconds on Vercel's Hobby tier. HDX HAPI's Nigeria food-security
 * series spans every admin level, phase, projection type and reference period
 * back to 2014 — tens of thousands of rows across ~48 pages. A real run failed
 * with HTTP 429 at offset 48000 and 0 rows written: too much to page through,
 * politely, inside 60 seconds. Raising the timeout can't fix that. The fix is to
 * run it on a runner with no such ceiling, with per-page writes so progress is
 * never lost, 429 backoff, and pacing between pages — all now in backfill.ts.
 *
 * Reuses the SAME fetch/paging logic as everything else (getAppIdentifier,
 * fetchFoodSecurityPages) so there is one implementation of "how to talk to
 * HDX HAPI"; only the final Supabase write is duplicated here (a few lines),
 * with a minimal standalone client rather than getSupabaseAdminClient(), which
 * would pull in getServerEnv()'s full schema (AI keys, CRON_SECRET) this
 * ingestion has no use for and this workflow has no reason to hold as secrets.
 *
 * Scope: state + national only (admin levels 0 and 1) — the LGA rows that are
 * the bulk of the payload and that nothing displays are filtered out, via the
 * shared isStoredAdminLevel, so this writes a small, relevant table.
 *
 * Usage (mirrors scripts/run-production-conditions-bulk-backfill.ts):
 *   NEXT_PUBLIC_SUPABASE_URL=... \
 *   SUPABASE_SERVICE_ROLE_KEY=... \
 *   npm run backfill:food-security
 *
 * That npm script sets NODE_OPTIONS=--conditions=react-server so Node resolves
 * the "server-only" package (guarding backfill.ts, imported below) to its no-op
 * build. Don't run this file with plain `tsx`, or that throw is what you'll see.
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env.local" }); // no-op in CI (no .env.local there) — for local manual runs

import { createClient } from "@supabase/supabase-js";
import {
  fetchFoodSecurityPages,
  getAppIdentifier,
  isStoredAdminLevel,
} from "../src/lib/domains/food-security/backfill";
import { parseFoodSecurityRecords } from "../src/lib/domains/food-security/ingest-logic";

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceRoleKey) {
    console.error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (see this file's header).");
    process.exit(1);
  }

  const admin = createClient(url, serviceRoleKey, { auth: { persistSession: false } });
  const appIdentifier = await getAppIdentifier();

  let pages = 0;
  let total = 0;

  await fetchFoodSecurityPages(appIdentifier, {}, async (records) => {
    pages += 1;
    const rows = parseFoodSecurityRecords(records).filter((r) => isStoredAdminLevel(Number(r.adminLevel)));
    if (rows.length === 0) {
      console.log(`[food-security] page ${pages}: ${records.length} fetched, 0 state/national rows`);
      return;
    }

    const { error } = await admin.from("food_security_observations").upsert(
      rows.map((r) => ({
        location_code: r.locationCode,
        location_name: r.locationName,
        admin_level: r.adminLevel,
        // Coalesced to '' not null — Postgres treats NULLs as distinct for
        // uniqueness, which would break idempotent upsert for national rows.
        admin1_code: r.admin1Code || "",
        admin1_name: r.admin1Name || "",
        admin2_code: r.admin2Code || "",
        admin2_name: r.admin2Name || "",
        ipc_phase: r.ipcPhase,
        ipc_type: r.ipcType,
        population_in_phase: r.populationInPhase,
        population_fraction_in_phase: r.populationFractionInPhase,
        reference_period_start: r.referencePeriodStart,
        reference_period_end: r.referencePeriodEnd,
        resource_hdx_id: r.resourceHdxId,
      })),
      { onConflict: "location_code,admin1_code,admin2_code,ipc_phase,ipc_type,reference_period_start" }
    );
    if (error) throw new Error(`food_security_observations upsert failed: ${error.message}`);

    total += rows.length;
    console.log(`[food-security] page ${pages}: wrote ${rows.length} state/national rows (total ${total})`);
  });

  console.log(`[food-security] done. ${pages} pages fetched, ${total} state+national rows written.`);
}

main().catch((err) => {
  console.error("[food-security] backfill failed:", err);
  process.exit(1);
});
