/**
 * Optional context from AppPort Search, through its own client (`@appport/search/client`, the REST API's
 * TypeScript client). Off unless the person turns it on and gives an installation's address and a key. Nothing
 * from the transcript is sent except the query the person sees and can edit.
 */
import { SearchClient, SearchApiError } from "@appport/search/client";
import type { SourceRef } from "../store/db";

export interface SearchConfig { baseUrl: string; apiKey: string }

export interface ContextResult extends SourceRef { description?: string; labels: string[]; source: "index" | "web" }

export async function searchContext(cfg: SearchConfig, q: string, limit = 10): Promise<{ results: ContextResult[]; notice?: string }> {
  const client = new SearchClient({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, timeoutMs: 15000 });
  try {
    const out: any = await client.query({ q, limit });
    const retrievedAt = new Date().toISOString();
    const results: ContextResult[] = (out.results ?? []).map((r: any) => ({
      id: r.id,
      title: r.title ?? r.url ?? r.id,
      ...(r.url ? { url: r.url } : {}),
      ...(r.description ? { description: r.description } : {}),
      type: r.type,
      matchedTerms: r.matchedTerms ?? [],
      labels: r.labels ?? [],
      source: r.source === "web" ? "web" : "index",
      retrievedAt,
      searchBase: cfg.baseUrl,
    }));
    return { results, ...(out.coverage?.note || out.notice ? { notice: out.coverage?.note ?? out.notice } : {}) };
  } catch (e) {
    if (e instanceof SearchApiError) throw new Error(`AppPort Search refused the query (${e.status} ${e.code}): ${e.message}`);
    throw new Error(`AppPort Search is not reachable at ${cfg.baseUrl}: ${(e as Error).message}`);
  }
}
