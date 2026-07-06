import { config } from "../config.js";

/** Tavily web search — one of the explicitly allowed external AI APIs. */
export async function webSearch(query) {
  if (!config.TAVILY_API_KEY) {
    return "Web search is unavailable: TAVILY_API_KEY is not configured in .env. Answer from your own knowledge and say so.";
  }
  const r = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: config.TAVILY_API_KEY,
      query: String(query || "").slice(0, 400),
      max_results: 5,
      include_answer: true,
    }),
  });
  if (!r.ok) throw new Error(`Tavily error ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const data = await r.json();
  let out = data.answer ? `Suggested answer: ${data.answer}\n\n` : "";
  out += (data.results || [])
    .map((x, i) => `${i + 1}. ${x.title}\n   ${x.url}\n   ${(x.content || "").slice(0, 280)}`)
    .join("\n\n");
  return out.trim() || "No results found.";
}
