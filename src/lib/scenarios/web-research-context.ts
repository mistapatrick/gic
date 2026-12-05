/**
 * Free-tier web-research grounding step for scenario generation, added
 * 2026-12-04 per the user's explicit request that the AI agent draw on
 * "Information from the web such as chamber of commerce, business and
 * agriculture sites" alongside weather/pricing/production telemetry, and
 * per their confirmed choice of "a separate free-tier search step" over
 * relying on Gemini's built-in Google Search grounding — which requires a
 * paid billing tier for Gemini 3.x generation, and which @ai-sdk/google
 * cannot combine with generateObject/structured output in a single call as
 * of AI SDK 6.0.6 / @ai-sdk/google 3.0.2 (open issue vercel/ai#11599).
 *
 * Uses Tavily (tavily.com), purpose-built for LLM/agent retrieval: 1,000
 * free API credits/month, no billing card required. "basic" search_depth
 * is used deliberately (cheaper per the free-tier quota than
 * "advanced") — plenty for a handful of grounding snippets per scenario.
 *
 * Deliberately domain-agnostic, alongside scenario-logic.ts itself rather
 * than under src/lib/domains/<domain>/ — any commodity from any domain can
 * use the same web search.
 *
 * TAVILY_API_KEY is read directly from process.env rather than through
 * env.server.ts's getServerEnv(). That schema is validated as a hard
 * requirement on every call (including by routes that have nothing to do
 * with scenario generation, via getSupabaseAdminClient()/
 * getSupabaseServerClient()) — adding TAVILY_API_KEY there would turn a
 * missing Tavily key into a site-wide outage the moment this ships,
 * instead of this one optional grounding step degrading gracefully. See
 * .env.example for how to obtain and set this key.
 *
 * Returns plain-text findings (titles + short content snippets), never
 * raw search-API JSON, so this feeds the existing prompt architecture the
 * same way seasonalContext/weatherContext/priceContext/productionContext
 * already do.
 */

const TAVILY_API_URL = "https://api.tavily.com/search";
const REQUEST_TIMEOUT_MS = 12_000; // Keep well under Vercel's 60s function budget, shared with the AI generation call itself.
const MAX_RESULTS = 5;
const MAX_CONTENT_CHARS_PER_RESULT = 400;

export interface TavilySearchResult {
  title: string;
  url: string;
  content: string;
  published_date?: string;
}

interface TavilySearchResponse {
  results?: TavilySearchResult[];
}

/**
 * Pure formatting over an already-fetched Tavily response — the part
 * worth unit testing directly (see fetchWebResearchContext for the
 * network-calling wrapper, which follows this codebase's existing
 * convention of not unit-testing I/O wrappers directly).
 */
export function summarizeWebResearch(results: TavilySearchResult[], commodity: string): string {
  if (results.length === 0) {
    return `No recent web findings for ${commodity}.`;
  }

  const lines = results.slice(0, MAX_RESULTS).map((r) => {
    const content =
      r.content.length > MAX_CONTENT_CHARS_PER_RESULT
        ? `${r.content.slice(0, MAX_CONTENT_CHARS_PER_RESULT - 1)}…`
        : r.content;
    const dateSuffix = r.published_date ? `, ${r.published_date}` : "";
    return `- ${r.title} (${r.url}${dateSuffix}): ${content}`;
  });

  return `Recent web findings for ${commodity}:\n${lines.join("\n")}`;
}

/**
 * Returns undefined (not an error string) when TAVILY_API_KEY isn't
 * configured at all — a configuration-absence case, distinct from a
 * configured-but-failing call. buildScenarioPrompt's contextSections
 * treats undefined the same as every other optional context field
 * (seasonalContext etc. when a domain doesn't supply one): the section is
 * omitted entirely rather than shown as empty or broken. A configured key
 * that fails at request time instead returns a plain-text "could not be
 * loaded" message, matching every other context fetcher in this codebase
 * (see e.g. weather/national-weather-context.ts), so the model — and
 * anyone reading logs — can tell a fetch was attempted and failed.
 */
export async function fetchWebResearchContext(
  commodity: string,
  agricultureType: string
): Promise<string | undefined> {
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey) {
    return undefined;
  }

  const query = `${commodity} Nigeria ${agricultureType} market outlook price production`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(TAVILY_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: apiKey,
        query,
        search_depth: "basic",
        max_results: MAX_RESULTS,
        include_answer: false,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      console.error(`[web-research-context] Tavily request failed: ${res.status}`);
      return `Web research for ${commodity} could not be loaded for this scenario.`;
    }

    const data = (await res.json()) as TavilySearchResponse;
    return summarizeWebResearch(data.results ?? [], commodity);
  } catch (err) {
    console.error("[web-research-context] Tavily request failed:", err);
    return `Web research for ${commodity} could not be loaded for this scenario.`;
  } finally {
    clearTimeout(timeout);
  }
}
