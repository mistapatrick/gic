import { GEO_ZONES } from "@/lib/types";
import { CROP_CALENDAR } from "@/lib/domains/crop-calendar/calendar-data";

/**
 * Current-date/season framing for scenario generation (Sub-phase 6 Step 2),
 * added 2026-11-28 per the user's report: scenario narratives previously
 * had no notion of "today" at all — not even a coarse wet/dry-season
 * framing — so a scenario generated in November read no differently from
 * one generated in June, regardless of what's actually plantable right now
 * ("Now we are in dry season where only a few crops are cultivated via
 * irrigation... I don't want the scenario to be based on 2024 or 2023").
 *
 * Nigeria's broad two-season pattern (one rainy/wet season roughly
 * April/May to October, one dry season roughly November to March,
 * including the Harmattan from around November to February) is a
 * nationally well-known general pattern — stated here as typical, not a
 * precision claim — matching calendar-data.ts's own documented caution
 * that these windows shift year to year with the real onset of the rains.
 *
 * Per-commodity detail is handled differently: rather than parsing
 * calendar-data.ts's free-text windows (e.g. "October – December
 * (dry-season/irrigated)", "Year-round, with peak fruiting typically
 * March – August", "Continuous, 9–18 months after planting") into a
 * machine-judged in-season/off-season boolean — real risk of a subtly
 * wrong "currently in harvest window" claim reaching investor-facing
 * scenario text, across formats that free-text data was never built to be
 * machine-parsed from — this module instead hands the model the
 * documented windows verbatim, per geo-zone, alongside today's date, and
 * lets the model reason about them in prose. That follows the same
 * "ground everything in the data given, never invent" discipline every
 * other prompt in this codebase already applies, rather than trusting a
 * bespoke parser with a precision this data was never built to support.
 */

const DRY_SEASON_MONTHS = new Set([11, 12, 1, 2, 3]); // November–March, 1-indexed
const HARMATTAN_MONTHS = new Set([11, 12, 1, 2]);

/** General, nationwide wet/dry-season framing for `now` — not zone- or
 * commodity-specific (see getCommoditySeasonCalendarContext for that). */
export function getNigeriaSeasonCalendarNote(now: Date): string {
  const month = now.getUTCMonth() + 1; // 1-indexed
  const dateLabel = now.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  const inDrySeason = DRY_SEASON_MONTHS.has(month);
  const harmattan = HARMATTAN_MONTHS.has(month);
  const seasonLabel = inDrySeason
    ? `the dry season (typically November to March${harmattan ? ", currently within the Harmattan window" : ""})`
    : "the rainy/wet season (typically April/May to October)";

  return (
    `Today's date is ${dateLabel}. Nigeria is currently in ${seasonLabel} — a general, ` +
    "nationwide pattern (the actual onset/retreat of the rains shifts by several weeks year " +
    "to year and zone to zone), during which rainfed cultivation is " +
    (inDrySeason
      ? "largely dormant outside of dry-season/irrigated crops."
      : "active across most rainfed crops.")
  );
}

/**
 * Looks up `commodity`'s documented planting/harvest windows across every
 * geo-zone that has an entry for it, and returns them verbatim (including
 * any notes, such as a dry-season/irrigated cycle or cassava's continuous
 * harvest). Returns an explanatory fallback for a commodity with no
 * calendar entry at all (livestock products have no planting/harvest
 * cycle — see calendar-data.ts).
 */
export function getCommoditySeasonCalendarContext(commodity: string): string {
  const lines: string[] = [];
  for (const zone of GEO_ZONES) {
    const entry = CROP_CALENDAR[zone].find((e) => e.commodity === commodity);
    if (!entry) continue;
    const note = entry.notes ? ` (${entry.notes})` : "";
    lines.push(`${zone}: typical planting ${entry.plantingWindow}, typical harvest ${entry.harvestWindow}${note}`);
  }

  if (lines.length === 0) {
    return (
      `No planting/harvest calendar applies to ${commodity} (e.g. a livestock product, with no ` +
      "seasonal cultivation cycle)."
    );
  }

  return (
    `Typical planting/harvest calendar for ${commodity} by geo-zone (general ranges, not a ` +
    `precise forecast):\n${lines.join("\n")}`
  );
}
