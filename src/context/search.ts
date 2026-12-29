/**
 * Optional context from AppPort Search, through its own client (`@appport/search/client`, the REST API's
 * TypeScript client). Off unless the person turns it on and gives an installation's address and a key. Nothing
 * from the transcript is sent except the query the person sees and can edit.
 */
import { SearchClient, SearchApiError } from "@appport/search/client";
import type { SourceRef } from "../store/db";
import { redact } from "../ai/sealed";

export interface SearchConfig { baseUrl: string; apiKey: string }

export interface ContextResult extends SourceRef { description?: string; labels: string[]; source: "index" | "web" }

/** AppPort Search returns titles and descriptions HTML-escaped (as the pages had them); the app shows plain text. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k.startsWith("#x")) return String.fromCodePoint(parseInt(k.slice(2), 16));
    if (k.startsWith("#")) return String.fromCodePoint(parseInt(k.slice(1), 10));
    return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " } as Record<string, string>)[k] ?? m;
  });
}

export async function searchContext(cfg: SearchConfig, q: string, limit = 10): Promise<{ results: ContextResult[]; notice?: string }> {
  const client = new SearchClient({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, timeoutMs: 15000 });
  try {
    const out: any = await client.query({ q, limit });
    const retrievedAt = new Date().toISOString();
    const results: ContextResult[] = (out.results ?? []).map((r: any) => ({
      id: r.id,
      title: decodeEntities(r.title ?? r.url ?? r.id),
      ...(r.url ? { url: r.url } : {}),
      ...(r.description ? { description: decodeEntities(r.description) } : {}),
      type: r.type,
      matchedTerms: r.matchedTerms ?? [],
      labels: r.labels ?? [],
      source: r.source === "web" ? "web" : "index",
      retrievedAt,
      searchBase: cfg.baseUrl,
    }));
    return { results, ...(out.coverage?.note || out.notice ? { notice: out.coverage?.note ?? out.notice } : {}) };
  } catch (e) {
    // What the server answered is shown to the person and kept with a research artifact: never with the key in it,
    // even if the server echoed it back.
    if (e instanceof SearchApiError) throw new Error(redact(`AppPort Search refused the query (${e.status} ${e.code}): ${e.message}`, [cfg.apiKey]));
    throw new Error(redact(`AppPort Search is not reachable at ${cfg.baseUrl}: ${(e as Error).message}`, [cfg.apiKey]));
  }
}
