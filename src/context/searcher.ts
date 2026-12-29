/**
 * Where "Search this" and the summary's context search go, decided in one place:
 *
 *   your instance   the default: the paired FeltKit instance's `research.search` (its own AppPort Search access, the
 *                   capability EVE uses). The extension holds no Search address or key.
 *   your own        an override in Settings: your own AppPort Search installation, with a key for this extension.
 *
 * Neither available: a reason that says what to do. Only the query the person sees is sent.
 */
import { api } from "../../feltkit/_generated/api";
import type { FeltKitClient } from "../host";
import { secretStatus, useSecret } from "../ai/keystore";
import { searchContext, decodeEntities, type ContextResult } from "./search";

export interface Searcher {
  /** Shown with every result: where it came from. */
  label: string;
  via: "instance" | "own";
  search(q: string, limit?: number): Promise<{ results: ContextResult[]; notice?: string }>;
}
export type SearchChoice = { ok: true; searcher: Searcher } | { ok: false; reason: string; fix: "pair" | "settings" };

/** What the instance's research.search returned, as the results the app shows and keeps. */
export function fromInstance(out: { results?: Array<Record<string, unknown>> }, label: string, retrievedAt = new Date().toISOString()): ContextResult[] {
  const text = (v: unknown) => (typeof v === "string" && v ? decodeEntities(v) : undefined);
  return (out.results ?? []).map((r) => {
    const url = typeof r.url === "string" && r.url ? r.url : undefined;
    const description = text(r.description);
    return { id: String(r.id), title: text(r.title) ?? url ?? String(r.id), ...(url ? { url } : {}), ...(description ? { description } : {}), type: "document", matchedTerms: [], labels: [], source: r.source === "web" ? ("web" as const) : ("index" as const), retrievedAt, searchBase: label };
  });
}

/** The instance said it has no Search access: say who can fix it, and how. */
export function explainInstanceError(message: string, origin: string): string {
  if (/search(\.query)? is not configured|does not grant it|credential-ref:search|FELTKIT_CREDENTIAL_SEARCH|not reachable at/i.test(message)) {
    return `Your instance (${origin}) has no AppPort Search to use yet: its operator sets FELTKIT_CREDENTIAL_SEARCH (and RESEARCH_SEARCH_URL) there. Or use your own installation in Settings → Context.`;
  }
  return message;
}

export async function chooseSearcher(settings: { searchEnabled: boolean; searchBase: string }, instance: FeltKitClient | null): Promise<SearchChoice> {
  if (settings.searchEnabled) {
    if (!settings.searchBase || !(await secretStatus("search")).saved) return { ok: false, reason: "Your own AppPort Search is turned on in Settings → Context, but its address or key is missing.", fix: "settings" };
    const base = settings.searchBase;
    return { ok: true, searcher: { label: base, via: "own", search: (q, limit) => useSecret("search", base, (apiKey) => searchContext({ baseUrl: base, apiKey }, q, limit)) } };
  }
  if (!instance) return { ok: false, reason: "Search goes through your FeltKit instance: connect one, or use your own AppPort Search in Settings → Context.", fix: "pair" };
  const origin = new URL(instance.url).origin;
  try {
    const session = await instance.session();
    if (!session.principal) return { ok: false, reason: `Pair this extension with ${origin} (Options → Pair with a session token) to search through it.`, fix: "pair" };
  } catch {
    return { ok: false, reason: `${origin} is not reachable, so search is not available now. Everything else here works without it.`, fix: "pair" };
  }
  const label = `your FeltKit instance (${origin})`;
  return {
    ok: true,
    searcher: {
      label,
      via: "instance",
      async search(q, limit = 10) {
        try {
          return { results: fromInstance((await instance.action(api.investigate.searchFor, { q, limit })) as never, label) };
        } catch (e) {
          throw new Error(explainInstanceError((e as Error).message, origin));
        }
      },
    },
  };
}
