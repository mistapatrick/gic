import { z } from "zod";

/**
 * Domain-agnostic scenario generation — Step 1 "basic components" of GIC's
 * Modelling stage (stage 3 of the Data -> Insight -> Modelling -> Adaptation
 * -> Intelligence loop; see claude/gic-phase-1-synopsis.md's "Core framing"
 * section and Sub-phase 6 in claude/gic-phase-1-build-plan.md).
 *
 * Mirrors the shape of src/lib/domains/production-conditions/brief-logic.ts
 * (a Zod schema for structured AI output, a pure prompt-builder, no I/O of
 * its own) but is deliberately NOT under src/lib/domains/<domain>/, because
 * nothing here is specific to one domain — any domain that can supply a
 * compact telemetry string and the fields in ScenarioGenerationInput can use
 * it, the same way src/lib/ingestion/backfill-framework.ts is one generic
 * module every domain's backfill adapter plugs into rather than each domain
 * growing its own.
 *
 * This module builds the prompt and validates the result; it does not call
 * the AI SDK itself (see generate-scenario.ts for that) and does not write
 * to scenario_predictions (no domain is wired to persist a generated
 * scenario yet — that is Step 2, not started as of this file).
 */

/**
 * CHANGED 2026-12-04 (migration 0013): the original 3 action-branches
 * (do_nothing/act_a/act_b, set in migration 0008) are replaced with a 4-tier
 * risk-posture spectrum, per the user's explicit request to "introduce a
 * fourth scenario" spanning "conservative/bearish/precautionary to
 * optimistic/bullish/cavalier." This is one ordered spectrum, not four
 * unrelated options: conservative is the most cautious/defensive read of the
 * data a scenario set can honestly support, bullish is the most
 * opportunity-forward/assertive read, and cautious/constructive are the two
 * intermediate steps between them.
 */
export const SCENARIO_BRANCHES = ["conservative", "cautious", "constructive", "bullish"] as const;
export type ScenarioBranchId = (typeof SCENARIO_BRANCHES)[number];

/** Nigeria's three agricultural sub-sectors GIC covers (see the synopsis's
 * "What it is" section) — every commodity in TRACKED_COMMODITIES-style
 * registries across domains belongs to exactly one. */
export const AGRICULTURE_TYPES = ["crop", "livestock", "fishery"] as const;
export type AgricultureType = (typeof AGRICULTURE_TYPES)[number];

export const CONFIDENCE_LABELS = ["low", "moderate", "high"] as const;
export type ConfidenceLabel = (typeof CONFIDENCE_LABELS)[number];

const ScenarioBranchSchema = z.object({
  branch: z
    .enum(SCENARIO_BRANCHES)
    .describe(
      "Which of the four fixed risk-posture tiers this is, ordered from most cautious to most " +
        "opportunity-forward on a single spectrum — never four unrelated options: " +
        "'conservative' (bearish/precautionary — the most defensive, risk-averse read of the " +
        "data this scenario set can honestly support), 'cautious' (moderately bearish — " +
        "risk-aware, open only to limited/hedged action), 'constructive' (moderately bullish — " +
        "opportunity-seeking while still naming real risk), or 'bullish' (optimistic/cavalier — " +
        "the most opportunity-forward, assertive read the data can honestly support)."
    ),
  narrative: z
    .string()
    .describe(
      "2-4 sentences: what this risk posture implies in business terms for an investor or " +
        "business owner — including what action, if any, it would make sense to take at this " +
        "point on the spectrum — grounded only in the data given below; never invent a figure " +
        "or trend the data doesn't support."
    ),
  predicted_range_low: z
    .number()
    .nullable()
    .describe("Low end of the predicted numeric outcome range, in the same unit as the input data. Null if this branch has no sensible numeric range (e.g. a qualitative outcome)."),
  predicted_range_high: z
    .number()
    .nullable()
    .describe("High end of the predicted numeric outcome range. Null under the same condition as predicted_range_low."),
  unit: z
    .string()
    .nullable()
    .describe("The unit predicted_range_low/high are expressed in (matching the input data's own unit). Null if both range fields are null."),
  confidence_label: z
    .enum(CONFIDENCE_LABELS)
    .describe("How confident this branch's prediction is, given how much historical data supports it and how far out target_resolution_date is."),
  force_majeure_caveat: z
    .string()
    .describe(
      "One sentence naming the kind of unforeseeable event (e.g. flooding, a disease outbreak, " +
        "a policy shock, a currency shock) that would invalidate this branch's prediction " +
        "regardless of how sound the reasoning was — framed as scenario modeling, never a " +
        "guarantee."
    ),
});

export const ScenarioSetSchema = z.object({
  branches: z
    .array(ScenarioBranchSchema)
    .length(4)
    .describe(
      "Exactly four branches, one each for conservative, cautious, constructive, and bullish, " +
        "in that order — spanning a single conservative-to-bullish risk-posture spectrum, not " +
        "four unrelated options."
    ),
});

export type ScenarioSet = z.infer<typeof ScenarioSetSchema>;
export type ScenarioBranch = z.infer<typeof ScenarioBranchSchema>;

export interface ScenarioGenerationInput {
  /** The domain's own table name (e.g. "production_conditions",
   * "commodity_price_observations") — stored as-is into
   * scenario_predictions.signal_source_table by the caller, so this module
   * never needs its own domain registry. */
  domain: string;
  commodity: string;
  agricultureType: AgricultureType;
  region: string;
  /** Caller-formatted, domain-specific recent-data text — e.g. the output of
   * production-conditions/brief-logic.ts's buildCompactProductionTelemetry()
   * or an equivalent for commodity prices. This module has no opinion on how
   * a domain formats its own telemetry. */
  compactTelemetry: string;
  /** Plain-English description of what this scenario resolves against and
   * roughly when — e.g. "the next FAOSTAT annual release" or "the next
   * NBS/World Bank RTFP weekly price print, expected within 2-3 weeks" —
   * surfaced to the model so its target_resolution_date framing is
   * realistic, and returned to the caller unchanged so it can derive the
   * actual target_resolution_date column value (this module does not
   * compute dates itself).
   */
  resolutionHorizonDescription: string;
  /** Optional canonical unit the gradable prediction should be expressed in
   * — e.g. "Nigerian naira per kilogram (NGN/kg), retail" or "tonnes
   * (annual production quantity)". Added 2026-12-11 for Sub-phase 7's
   * resolution job: when present, the prompt instructs the model to express
   * predicted_range_low/high (and `unit`) in exactly this unit, so a due
   * prediction can be graded deterministically against the real observed
   * figure (which the caller records in scenario_predictions.resolution_unit
   * alongside resolution_signal). Omitted for a domain whose scenarios are
   * not being auto-resolved, in which case the model keeps expressing the
   * range in whatever unit the input data uses, exactly as before. */
  resolutionUnit?: string;
  /** Optional domain-specific "today's date + season" framing — e.g.
   * crop-calendar/season-context.ts's getNigeriaSeasonCalendarNote() +
   * getCommoditySeasonCalendarContext() — added 2026-11-28 so a scenario
   * generated in the dry season reads differently from one generated in
   * the rains, per the user's explicit request. Optional because not
   * every domain necessarily has a cultivation calendar to supply;
   * omitted entirely from the prompt when not given, rather than forcing
   * every domain to pass a placeholder. */
  seasonalContext?: string;
  /** Optional recent weather-telemetry summary — e.g.
   * weather/national-weather-context.ts's fetchRecentNationalWeatherContext()
   * — added 2026-11-28 for the same reason: not every domain has (or
   * needs) a weather grounding, so this is additive rather than
   * required. */
  weatherContext?: string;
  /** Optional recent commodity-price summary — e.g.
   * commodity-prices/price-context.ts's fetchRecentCommodityPriceContext()
   * — added 2026-12-04 per the user's explicit request that scenario
   * generation be grounded in "pricing (current & historical)" regardless
   * of which domain's own data triggered the scenario. Optional for the
   * same reason as seasonalContext/weatherContext: commodity_prices' OWN
   * scenario route already has its own price telemetry as
   * compactTelemetry and has no need to pass this a second time. */
  priceContext?: string;
  /** Optional recent production-conditions summary — e.g.
   * production-conditions/production-context.ts's
   * fetchRecentProductionContext() — added 2026-12-04, same reasoning as
   * priceContext above but for "Production (current & historical)".
   * Omitted by production_conditions' OWN scenario route for the same
   * reason commodity_prices omits priceContext. */
  productionContext?: string;
  /** Optional recent web-research findings — e.g.
   * web-research-context.ts's fetchWebResearchContext() — added
   * 2026-12-04 per the user's explicit request for "Information from the
   * web such as chamber of commerce, business and agriculture sites".
   * Unlike the other optional context fields, this one is domain-agnostic
   * and every caller can supply it (there's no domain whose own
   * compactTelemetry already IS web research) — still optional because
   * fetchWebResearchContext() itself returns undefined when
   * TAVILY_API_KEY isn't configured, so scenario generation degrades
   * gracefully rather than requiring the key. */
  webResearchContext?: string;
}

export function buildScenarioPrompt(input: ScenarioGenerationInput): string {
  const readableDomain = input.domain.replace(/_/g, " ");

  const contextSections = [
    input.seasonalContext ? `Current date and season:\n${input.seasonalContext}` : null,
    input.weatherContext ? `Recent weather telemetry:\n${input.weatherContext}` : null,
    input.priceContext ? `Recent commodity pricing:\n${input.priceContext}` : null,
    input.productionContext
      ? `Recent production conditions:\n${input.productionContext}`
      : null,
    input.webResearchContext ? `${input.webResearchContext}` : null,
  ]
    .filter((section): section is string => section !== null)
    .join("\n\n");

  return (
    "You are a business and investment analyst for Growthly Intelligence Centre, a " +
    "Nigeria-focused agricultural intelligence product for investors and business owners — " +
    "not researchers. Below is the most recent " +
    `${readableDomain} data for ${input.commodity} (${input.agricultureType}) in ` +
    `${input.region}, Nigeria:\n\n` +
    `${input.compactTelemetry}\n\n` +
    (contextSections ? `${contextSections}\n\n` : "") +
    "Generate exactly four business-outcome scenario branches — conservative, cautious, " +
    "constructive, and bullish — spanning a single spectrum from the most cautious, " +
    "risk-averse, precautionary read of this data through to the most optimistic, " +
    "opportunity-forward, cavalier read it can honestly support. Each branch is framed as what " +
    "that point on the spectrum would mean for someone deciding whether and how to act on this " +
    "commodity, not as an unrelated alternative. Each branch needs its own predicted range (or " +
    "null if not sensible), confidence label, and force-majeure caveat." +
    (contextSections
      ? " Weigh today's date, the season, and any weather, pricing, production, or web-research " +
        "context above when assessing near-term feasibility — if the commodity is currently " +
        "off-season for rainfed cultivation, say so plainly and scope near-term branches to " +
        "what's realistically achievable (e.g. irrigation-dependent activity only) rather than " +
        "reasoning as if full-season cultivation were underway. Where weather, pricing, " +
        "production, and web findings point in different directions (e.g. favorable weather " +
        "alongside weakening prices, or rising production alongside tightening supply signals " +
        "elsewhere), name that tension explicitly rather than picking only the evidence that " +
        "supports one branch. Web findings are supporting color, not a primary source — weigh " +
        "them below the telemetry above, and never let a single web article override what the " +
        "actual weather/price/production data shows.\n\n"
      : "\n\n") +
    (input.resolutionUnit
      ? `This scenario will be graded against a real observed figure when it resolves, so every ` +
        `branch's predicted_range_low and predicted_range_high MUST be expressed in exactly this ` +
        `unit: ${input.resolutionUnit}. Set each branch's \`unit\` field to this same unit. If a ` +
        `branch genuinely cannot support a numeric prediction in this unit, set its range and ` +
        `unit to null rather than switching to a different unit — a mismatched unit cannot be ` +
        `graded.\n\n`
      : "") +
    `This scenario resolves against ${input.resolutionHorizonDescription}. Never invent a ` +
    "figure, year, or trend the data above doesn't support — ground every branch in what's " +
    "actually given. The telemetry above may be sparse, irregularly spaced, or cover only a " +
    "handful of data points — a few season-opening/peak/closing price quotes rather than a " +
    "uniform monthly or annual series, for example. That is not a reason to withhold a " +
    "scenario or ask for more data: reason over whatever is given, however little of it there " +
    "is, and let confidence_label (not refusal) carry how much the thinness of the data should " +
    "temper the prediction. A genuinely single data point with no trend to extrapolate still " +
    "supports a low-confidence scenario grounded in that one figure — it does not justify an " +
    "empty or generic response."
  );
}
