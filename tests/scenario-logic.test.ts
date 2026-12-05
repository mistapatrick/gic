import { describe, expect, it } from "vitest";
import {
  AGRICULTURE_TYPES,
  CONFIDENCE_LABELS,
  SCENARIO_BRANCHES,
  ScenarioSetSchema,
  buildScenarioPrompt,
  type ScenarioBranch,
  type ScenarioGenerationInput,
} from "@/lib/scenarios/scenario-logic";

const baseInput: ScenarioGenerationInput = {
  domain: "production_conditions",
  commodity: "Maize",
  agricultureType: "crop",
  region: "National",
  compactTelemetry: "Maize: production 12,000,000 t (2023), 11,500,000 t (2022)",
  resolutionHorizonDescription: "the next FAOSTAT annual release",
};

function validBranchSet(): { branches: ScenarioBranch[] } {
  return {
    branches: SCENARIO_BRANCHES.map((branch) => ({
      branch,
      narrative: `Narrative for ${branch}.`,
      predicted_range_low: 1,
      predicted_range_high: 2,
      unit: "t",
      confidence_label: "moderate",
      force_majeure_caveat: "Flooding could invalidate this.",
    })),
  };
}

describe("SCENARIO_BRANCHES / AGRICULTURE_TYPES / CONFIDENCE_LABELS", () => {
  it("names exactly the four risk-posture tiers migration 0013 specifies, ordered cautious-to-bullish", () => {
    expect(SCENARIO_BRANCHES).toEqual(["conservative", "cautious", "constructive", "bullish"]);
  });

  it("names Nigeria's three agricultural sub-sectors", () => {
    expect(AGRICULTURE_TYPES).toEqual(["crop", "livestock", "fishery"]);
  });

  it("names three confidence levels", () => {
    expect(CONFIDENCE_LABELS).toEqual(["low", "moderate", "high"]);
  });
});

describe("buildScenarioPrompt", () => {
  it("embeds the commodity, region, agriculture type, and compact telemetry", () => {
    const prompt = buildScenarioPrompt(baseInput);
    expect(prompt).toContain("Maize");
    expect(prompt).toContain("crop");
    expect(prompt).toContain("National");
    expect(prompt).toContain("production 12,000,000 t (2023)");
  });

  it("reads the domain as human-readable words, not a raw table name", () => {
    const prompt = buildScenarioPrompt(baseInput);
    expect(prompt).toContain("production conditions data");
    expect(prompt).not.toContain("production_conditions data");
  });

  it("embeds the resolution horizon description", () => {
    const prompt = buildScenarioPrompt(baseInput);
    expect(prompt).toContain("the next FAOSTAT annual release");
  });

  it("instructs against inventing figures", () => {
    const prompt = buildScenarioPrompt(baseInput);
    expect(prompt.toLowerCase()).toContain("never invent");
  });

  it("instructs exactly four branches by name, spanning one spectrum", () => {
    const prompt = buildScenarioPrompt(baseInput);
    expect(prompt).toContain("conservative");
    expect(prompt).toContain("cautious");
    expect(prompt).toContain("constructive");
    expect(prompt).toContain("bullish");
    expect(prompt.toLowerCase()).toContain("spectrum");
  });

  it("omits season/weather/price/production/web-research sections entirely when not given", () => {
    const prompt = buildScenarioPrompt(baseInput);
    expect(prompt).not.toContain("Current date and season");
    expect(prompt).not.toContain("Recent weather telemetry");
    expect(prompt).not.toContain("Recent commodity pricing");
    expect(prompt).not.toContain("Recent production conditions");
    expect(prompt).not.toContain("web findings");
  });

  it("embeds seasonal and weather context when given, and instructs weighing them", () => {
    const prompt = buildScenarioPrompt({
      ...baseInput,
      seasonalContext: "Today's date is 28 November 2026. Nigeria is in the dry season.",
      weatherContext: "Average rainfall 0.0 mm/cluster/day over the last 30 days.",
    });
    expect(prompt).toContain("Current date and season:");
    expect(prompt).toContain("Nigeria is in the dry season.");
    expect(prompt).toContain("Recent weather telemetry:");
    expect(prompt).toContain("0.0 mm/cluster/day");
    expect(prompt.toLowerCase()).toContain("weigh today's date, the season");
  });

  // ADDED 2026-12-04: the weather+price+production fusion task (point 4 of
  // the user's request — "weather (current & historical) pricing (current
  // & historical) Production (current & historical)"). commodity_prices'
  // own route supplies productionContext (its own telemetry is already the
  // price signal); production_conditions' own route supplies priceContext
  // (its own telemetry is already the production signal) — either way the
  // *other* domain's recent history should reach the prompt as supporting
  // context.
  it("embeds price context when given, labeled distinctly from the domain's own telemetry", () => {
    const prompt = buildScenarioPrompt({
      ...baseInput,
      priceContext: "retail price, all regions/sources:\nNBS: NGN 500/kg (2026-01-01)",
    });
    expect(prompt).toContain("Recent commodity pricing:");
    expect(prompt).toContain("NBS: NGN 500/kg (2026-01-01)");
  });

  it("embeds production context when given, labeled distinctly from the domain's own telemetry", () => {
    const prompt = buildScenarioPrompt({
      ...baseInput,
      domain: "commodity_price_observations",
      productionContext: "Maize: production 12,000,000 t (2024)",
    });
    expect(prompt).toContain("Recent production conditions:");
    expect(prompt).toContain("Maize: production 12,000,000 t (2024)");
  });

  it("instructs naming tension when price/production context is present, not just picking supportive evidence", () => {
    const prompt = buildScenarioPrompt({
      ...baseInput,
      priceContext: "retail price, all regions/sources:\nNBS: NGN 500/kg (2026-01-01)",
      productionContext: "Maize: production 12,000,000 t (2024)",
    }).toLowerCase();
    expect(prompt).toContain("weather, pricing, production");
    expect(prompt).toContain("name that tension explicitly");
  });

  // ADDED 2026-12-04 (Task #106): the Tavily free-tier web-research step —
  // the user's confirmed choice over relying on Gemini's built-in (and on
  // this project's free tier, unavailable) Google Search grounding.
  it("embeds web-research context when given, without a redundant extra label (the fetcher's own string already carries one)", () => {
    const prompt = buildScenarioPrompt({
      ...baseInput,
      webResearchContext:
        "Recent web findings for Maize:\n- Nigeria Maize Outlook (https://example.com): Prices stable.",
    });
    expect(prompt).toContain("Recent web findings for Maize:");
    expect(prompt).toContain("Prices stable.");
  });

  it("instructs treating web findings as supporting color, never overriding the telemetry", () => {
    const prompt = buildScenarioPrompt({
      ...baseInput,
      webResearchContext: "Recent web findings for Maize:\n- Some Article (https://example.com): Content.",
    }).toLowerCase();
    expect(prompt).toContain("web findings are supporting color");
    expect(prompt).toContain("never let a single web article override");
  });

  // ADDED 2026-11-28: a real AFEX extract is a handful of irregularly-dated
  // season-opening/peak/closing price quotes, not a uniform series — this
  // proves the model is told to still produce a scenario from that shape of
  // data rather than withholding one for lack of history.
  it("instructs the model not to withhold a scenario for sparse or irregular telemetry", () => {
    const prompt = buildScenarioPrompt(baseInput).toLowerCase();
    expect(prompt).toContain("sparse");
    expect(prompt).toContain("not a reason to withhold a");
    expect(prompt).toContain("confidence_label");
  });
});

describe("ScenarioSetSchema", () => {
  it("accepts a well-formed set of exactly four branches", () => {
    const result = ScenarioSetSchema.safeParse(validBranchSet());
    expect(result.success).toBe(true);
  });

  it("accepts null predicted_range_low/high/unit for a non-numeric branch", () => {
    const set = validBranchSet();
    set.branches[0] = {
      ...set.branches[0],
      predicted_range_low: null,
      predicted_range_high: null,
      unit: null,
    };
    expect(ScenarioSetSchema.safeParse(set).success).toBe(true);
  });

  it("rejects a set with only three branches", () => {
    const set = validBranchSet();
    set.branches.pop();
    expect(ScenarioSetSchema.safeParse(set).success).toBe(false);
  });

  it("rejects a set with five branches", () => {
    const set = validBranchSet();
    set.branches.push({ ...set.branches[0] });
    expect(ScenarioSetSchema.safeParse(set).success).toBe(false);
  });

  it("rejects an invalid branch id", () => {
    const set = validBranchSet();
    // @ts-expect-error -- deliberately invalid for this test
    set.branches[0].branch = "ultra_bullish";
    expect(ScenarioSetSchema.safeParse(set).success).toBe(false);
  });

  it("rejects an invalid confidence_label", () => {
    const set = validBranchSet();
    // @ts-expect-error -- deliberately invalid for this test
    set.branches[0].confidence_label = "certain";
    expect(ScenarioSetSchema.safeParse(set).success).toBe(false);
  });

  it("rejects a branch missing force_majeure_caveat", () => {
    const set = validBranchSet();
    // @ts-expect-error -- deliberately invalid for this test
    delete set.branches[0].force_majeure_caveat;
    expect(ScenarioSetSchema.safeParse(set).success).toBe(false);
  });
});
