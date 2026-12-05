import { describe, expect, it } from "vitest";
import {
  describeSignalSource,
  groupIntoBatches,
  type ScenarioPredictionRow,
} from "@/lib/scenarios/briefing-logic";
import { SCENARIO_BRANCHES, type ScenarioBranchId } from "@/lib/scenarios/scenario-logic";

function row(partial: Partial<ScenarioPredictionRow> & { branch: ScenarioBranchId }): ScenarioPredictionRow {
  return {
    id: 1,
    signal_source_table: "production_conditions",
    region: "National",
    narrative: "Narrative text.",
    predicted_range_low: 1,
    predicted_range_high: 2,
    unit: "t",
    confidence_label: "moderate",
    force_majeure_caveat: "Flooding could invalidate this.",
    predicted_at: "2026-12-01T10:00:00.000Z",
    target_resolution_date: "2027-01-01",
    resolution_metric: "FAOSTAT production_quantity for Maize, National, next annual release",
    status: "active",
    ...partial,
  };
}

describe("groupIntoBatches", () => {
  it("groups rows sharing the same predicted_at/signal_source_table/region into one batch", () => {
    const rows = SCENARIO_BRANCHES.map((branch) => row({ branch }));
    const batches = groupIntoBatches(rows);
    expect(batches).toHaveLength(1);
    expect(batches[0].branches).toHaveLength(4);
  });

  it("orders a batch's branches conservative-to-bullish regardless of input order", () => {
    const rows = [
      row({ branch: "bullish" }),
      row({ branch: "conservative" }),
      row({ branch: "constructive" }),
      row({ branch: "cautious" }),
    ];
    const batches = groupIntoBatches(rows);
    expect(batches[0].branches.map((b) => b.branch)).toEqual([
      "conservative",
      "cautious",
      "constructive",
      "bullish",
    ]);
  });

  it("keeps two generations at the same instant in different domains/regions as separate batches", () => {
    const sameInstant = "2026-12-01T10:00:00.000Z";
    const rows = [
      ...SCENARIO_BRANCHES.map((branch) =>
        row({ branch, predicted_at: sameInstant, signal_source_table: "production_conditions", region: "National" })
      ),
      ...SCENARIO_BRANCHES.map((branch) =>
        row({
          branch,
          predicted_at: sameInstant,
          signal_source_table: "commodity_price_observations",
          region: "Lagos",
        })
      ),
    ];
    const batches = groupIntoBatches(rows);
    expect(batches).toHaveLength(2);
  });

  it("sorts batches newest generation first", () => {
    const rows = [
      ...SCENARIO_BRANCHES.map((branch) => row({ branch, predicted_at: "2026-10-01T00:00:00.000Z" })),
      ...SCENARIO_BRANCHES.map((branch) => row({ branch, predicted_at: "2026-12-01T00:00:00.000Z" })),
    ];
    const batches = groupIntoBatches(rows);
    expect(batches[0].predictedAt).toBe("2026-12-01T00:00:00.000Z");
    expect(batches[1].predictedAt).toBe("2026-10-01T00:00:00.000Z");
  });

  it("returns an empty array for no rows", () => {
    expect(groupIntoBatches([])).toEqual([]);
  });
});

describe("describeSignalSource", () => {
  it("gives a friendly label for production_conditions", () => {
    expect(describeSignalSource("production_conditions")).toBe("Production conditions");
  });

  it("gives a friendly label for commodity_price_observations", () => {
    expect(describeSignalSource("commodity_price_observations")).toBe("Commodity prices");
  });

  it("falls back to title-casing an unrecognized table name", () => {
    expect(describeSignalSource("food_security_observations")).toBe("Food Security Observations");
  });
});
