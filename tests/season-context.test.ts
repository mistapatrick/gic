import { describe, expect, it } from "vitest";
import {
  getNigeriaSeasonCalendarNote,
  getCommoditySeasonCalendarContext,
} from "@/lib/domains/crop-calendar/season-context";

describe("getNigeriaSeasonCalendarNote", () => {
  it("labels a November date as the dry season, within the Harmattan window", () => {
    const note = getNigeriaSeasonCalendarNote(new Date("2026-11-28T00:00:00Z"));
    expect(note).toContain("28 November 2026");
    expect(note.toLowerCase()).toContain("dry season");
    expect(note.toLowerCase()).toContain("harmattan");
    expect(note.toLowerCase()).toContain("dormant");
  });

  it("labels a July date as the rainy/wet season", () => {
    const note = getNigeriaSeasonCalendarNote(new Date("2026-07-15T00:00:00Z"));
    expect(note.toLowerCase()).toContain("rainy/wet season");
    expect(note.toLowerCase()).toContain("active across most rainfed crops");
  });

  it("labels a dry-season month outside the Harmattan window without mentioning it", () => {
    const note = getNigeriaSeasonCalendarNote(new Date("2026-03-10T00:00:00Z"));
    expect(note.toLowerCase()).toContain("dry season");
    expect(note.toLowerCase()).not.toContain("harmattan");
  });
});

describe("getCommoditySeasonCalendarContext", () => {
  it("lists every geo-zone's documented window for a tracked crop", () => {
    const text = getCommoditySeasonCalendarContext("Maize");
    expect(text).toContain("North-West:");
    expect(text.toLowerCase()).toContain("typical planting");
    expect(text.toLowerCase()).toContain("typical harvest");
  });

  it("surfaces a dry-season/irrigated note verbatim where one exists", () => {
    const text = getCommoditySeasonCalendarContext("Rice (paddy)");
    expect(text.toLowerCase()).toContain("irrigated");
  });

  it("returns an explanatory fallback for a commodity with no calendar entry (livestock)", () => {
    const text = getCommoditySeasonCalendarContext("Cattle meat");
    expect(text).toContain("No planting/harvest calendar applies to Cattle meat");
  });

  it("returns an explanatory fallback for an entirely unknown commodity", () => {
    const text = getCommoditySeasonCalendarContext("Quinoa");
    expect(text).toContain("No planting/harvest calendar applies to Quinoa");
  });
});
