import { describe, expect, it } from "vitest";
import {
  summarizeWebResearch,
  type TavilySearchResult,
} from "@/lib/scenarios/web-research-context";

describe("summarizeWebResearch", () => {
  it("returns a no-findings message for an empty result list", () => {
    const text = summarizeWebResearch([], "Maize");
    expect(text.toLowerCase()).toContain("no recent web findings");
    expect(text).toContain("Maize");
  });

  it("renders title, url, and content for each result", () => {
    const results: TavilySearchResult[] = [
      {
        title: "Nigeria Maize Outlook",
        url: "https://example.com/maize-outlook",
        content: "Maize prices are expected to stabilize this quarter.",
      },
    ];
    const text = summarizeWebResearch(results, "Maize");
    expect(text).toContain("Recent web findings for Maize:");
    expect(text).toContain("Nigeria Maize Outlook");
    expect(text).toContain("https://example.com/maize-outlook");
    expect(text).toContain("Maize prices are expected to stabilize this quarter.");
  });

  it("includes the published date when given", () => {
    const results: TavilySearchResult[] = [
      {
        title: "Chamber of Commerce Bulletin",
        url: "https://example.com/bulletin",
        content: "Trade volumes rose.",
        published_date: "2026-11-30",
      },
    ];
    const text = summarizeWebResearch(results, "Rice");
    expect(text).toContain("2026-11-30");
  });

  it("truncates an unusually long content snippet rather than dumping it in full", () => {
    const longContent = "x".repeat(1000);
    const results: TavilySearchResult[] = [
      { title: "Long Article", url: "https://example.com/long", content: longContent },
    ];
    const text = summarizeWebResearch(results, "Sorghum");
    expect(text.length).toBeLessThan(longContent.length);
    expect(text).toContain("…");
  });

  it("caps the number of results rendered at five", () => {
    const results: TavilySearchResult[] = Array.from({ length: 8 }, (_, i) => ({
      title: `Article ${i}`,
      url: `https://example.com/${i}`,
      content: "Some content.",
    }));
    const text = summarizeWebResearch(results, "Cassava");
    const articleCount = (text.match(/Article \d/g) ?? []).length;
    expect(articleCount).toBe(5);
  });
});
