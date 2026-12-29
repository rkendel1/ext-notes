/**
 * What the research agent (agent/) may do on an instance: search, and report its answer. Both are AppPort
 * capabilities, so the agent is replaceable by anything that can call them under a person's work grant.
 */
import { s } from "@feltdb/feltkit";
import { app } from "./app.js";

/**
 * The instance's AppPort Search installation, as an integration. Its key is the instance's own
 * (FELTKIT_CREDENTIAL_SEARCH), resolved only for the request and never recorded; a person's Search key stays in their
 * extension. The operation is the application's (`expose: false`): the agent searches through `research.search`.
 */
export const search = app.integration("search", {
  description: "AppPort Search: documents, references and evidence from the installation's index and its web search",
  baseUrl: { env: "RESEARCH_SEARCH_URL", development: "http://127.0.0.1:8787" },
  credential: "credential-ref:search",
  timeoutMs: 15_000,
  operations: {
    query: {
      method: "POST",
      path: "/v1/search",
      description: "Search for sources about a question. Returns results with ids, titles, links and descriptions; cite results by id.",
      input: { q: s.string({ minLength: 1, maxLength: 500 }), limit: s.optional(s.integer({ minimum: 1, maximum: 20 })) },
      output: s.record(s.unknown()),
      effect: "observation",
      // Search takes a query as a POST, and changes nothing.
      readOnly: true,
      expose: false,
      access: "research.search",
    },
  },
});

const Result = s.object({ id: s.string(), title: s.string(), url: s.optional(s.string()), description: s.optional(s.string()), source: s.optional(s.string()) });

/** Search for sources: what the agent may cite, each by its id. Every call is recorded by the integration. */
export const searchFor = app.action({
  access: "research.search",
  args: { q: s.string({ minLength: 1, maxLength: 500 }), limit: s.optional(s.integer({ minimum: 1, maximum: 20 })) },
  returns: s.object({ results: s.array(Result) }),
  capability: { name: "research.search", description: "Search AppPort Search for sources, documentation, references and evidence about a question. Returns results with ids, titles, links and descriptions; cite them by id." },
  handler: async (ctx, { q, limit }) => {
    const out = (await ctx.integrations.invoke("search.query", { q, limit: limit ?? 8 })) as { results?: Array<Record<string, unknown>> };
    // Search returns titles and descriptions HTML-escaped, as the pages had them: plain text here, for the agent and the app.
    const decode = (t: string) => t.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e: string) => {
      const k = e.toLowerCase();
      if (k.startsWith("#x")) return String.fromCodePoint(parseInt(k.slice(2), 16));
      if (k.startsWith("#")) return String.fromCodePoint(parseInt(k.slice(1), 10));
      return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " } as Record<string, string>)[k] ?? m;
    });
    const text = (v: unknown) => (typeof v === "string" && v ? decode(v) : undefined);
    return {
      results: (out.results ?? []).slice(0, 20).map((r) => {
        const url = text(r.url), description = text(r.description), source = text(r.source);
        return { id: String(r.id), title: text(r.title) ?? url ?? String(r.id), ...(url ? { url } : {}), ...(description ? { description: description.slice(0, 600) } : {}), ...(source ? { source } : {}) };
      }),
    };
  },
});

const Citation = s.object({ sourceId: s.string({ maxLength: 500 }), title: s.string({ maxLength: 500 }), url: s.optional(s.string({ maxLength: 2000 })), note: s.optional(s.string({ maxLength: 1000 })) });
const fields = { answer: s.string({ minLength: 1, maxLength: 20_000 }), uncertainties: s.optional(s.string({ maxLength: 5000 })), citations: s.array(Citation, { maxItems: 30 }) };
const Answer = s.object(fields);

/**
 * The agent's answer about a passage, in a form the application reads: the answer, what is uncertain, and the sources
 * it cites (by the search result ids it was given). Validated here; the session's history on the instance keeps it.
 */
export const answer = app.query({
  access: "research.answer",
  args: fields,
  returns: Answer,
  capability: { name: "research.answer", description: "Report your answer about the passage: the answer with its reasoning, what remains uncertain, and the sources you cite (each by the id search returned). Call it once, at the end." },
  handler: async (_ctx, a) => ({ answer: a.answer, ...(a.uncertainties ? { uncertainties: a.uncertainties } : {}), citations: a.citations }),
});
