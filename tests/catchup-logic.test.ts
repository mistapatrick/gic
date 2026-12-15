import { describe, expect, it } from "vitest";
import {
  isRealSummary,
  recentWindowDates,
  selectDaysToRepair,
} from "@/lib/domains/weather/catchup-logic";

describe("recentWindowDates", () => {
  it("returns the N days before today, oldest first, excluding today", () => {
    expect(recentWindowDates("2026-12-12", 7)).toEqual([
      "2026-12-05",
      "2026-12-06",
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
      "2026-12-10",
      "2026-12-11",
    ]);
  });

  it("crosses a month boundary correctly", () => {
    expect(recentWindowDates("2026-03-02", 3)).toEqual(["2026-02-27", "2026-02-28", "2026-03-01"]);
  });

  it("handles a leap day", () => {
    expect(recentWindowDates("2028-03-01", 2)).toEqual(["2028-02-28", "2028-02-29"]);
  });
});

describe("selectDaysToRepair", () => {
  const window = ["2026-12-09", "2026-12-10", "2026-12-11"];

  it("flags missing days and partial days, oldest first", () => {
    const existing = [
      { obs_date: "2026-12-09", cutoff_hour_wat: 23 }, // complete -> skip
      { obs_date: "2026-12-10", cutoff_hour_wat: 11 }, // partial -> repair
      // 2026-12-11 missing entirely -> repair
    ];
    expect(selectDaysToRepair(window, existing, 5)).toEqual(["2026-12-10", "2026-12-11"]);
  });

  it("returns nothing when every day is complete", () => {
    const existing = window.map((d) => ({ obs_date: d, cutoff_hour_wat: 23 }));
    expect(selectDaysToRepair(window, existing, 5)).toEqual([]);
  });

  it("caps the number repaired per run, keeping the oldest", () => {
    expect(selectDaysToRepair(window, [], 2)).toEqual(["2026-12-09", "2026-12-10"]);
  });

  it("treats cutoff exactly 23 as complete and 22 as partial", () => {
    const existing = [
      { obs_date: "2026-12-09", cutoff_hour_wat: 22 },
      { obs_date: "2026-12-10", cutoff_hour_wat: 23 },
      { obs_date: "2026-12-11", cutoff_hour_wat: 23 },
    ];
    expect(selectDaysToRepair(window, existing, 5)).toEqual(["2026-12-09"]);
  });
});

describe("isRealSummary", () => {
  const placeholders = ["RECONSTRUCTED", "AI_INCOMPLETE", "BACKFILL"];

  it("is false for null, empty, whitespace, and any placeholder", () => {
    expect(isRealSummary(null, placeholders)).toBe(false);
    expect(isRealSummary("", placeholders)).toBe(false);
    expect(isRealSummary("   ", placeholders)).toBe(false);
    expect(isRealSummary("RECONSTRUCTED", placeholders)).toBe(false);
    expect(isRealSummary("  BACKFILL  ", placeholders)).toBe(false);
  });

  it("is true for a genuine summary", () => {
    expect(isRealSummary("Rainfall eased across the North-West this week.", placeholders)).toBe(true);
  });
});
