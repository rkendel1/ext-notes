/**
 * The contextual summary, deterministic: no model, works offline, same input → same output.
 *
 *   terms       content words and repeated two-word phrases of the transcript, ranked by frequency (stop words and
 *               fillers removed), each linked to the selected sources whose title, description or matched terms
 *               contain it;
 *   highlights  whole sentences quoted verbatim from the transcript, chosen by how many top terms they carry, shown
 *               in the order they were said, each pointing at its segment;
 *   sources     the AppPort Search results the person selected, with where and when they came from.
 *
 * Nothing here writes to the transcript. What it produces is a separate record (store/db.ts `Summary`).
 */
import type { Segment, SourceRef, Summary } from "../store/db";

const STOP = new Set(("a about above after again against all am an and any are as at be because been before being below between both but by can could did do does doing down during each few for from further had has have having he her here hers herself him himself his how i if in into is it its itself just let me more most my myself no nor not now of off on once only or other our ours ourselves out over own same she should so some such than that the their theirs them themselves then there these they this those through to too under until up very was we were what when where which while who whom why will with would you your yours yourself yourselves " +
  "yeah yes okay ok right like um uh hmm mm mhm oh well actually really think know mean going gonna get got say said thing things kind sort sure one two also maybe something just lot bit way it's that's don't i'm we're you're they're there's can't didn't doesn't isn't i've we'll i'll let's").split(/\s+/));

const words = (text: string) => text.toLowerCase().match(/[a-z][a-z0-9'-]*[a-z0-9]|[a-z]/g) ?? [];
const content = (w: string) => w.length >= 3 && !STOP.has(w);

export function extractTerms(segments: Pick<Segment, "text">[], limit = 12): Array<{ term: string; count: number }> {
  const uni = new Map<string, number>(), bi = new Map<string, number>();
  for (const s of segments) {
    const ws = words(s.text);
    ws.forEach((w, i) => {
      if (content(w)) uni.set(w, (uni.get(w) ?? 0) + 1);
      const n = ws[i + 1];
      if (n && content(w) && content(n)) bi.set(`${w} ${n}`, (bi.get(`${w} ${n}`) ?? 0) + 1);
    });
  }
  const phrases = [...bi].filter(([, c]) => c >= 2);
  const covered = new Set(phrases.flatMap(([p]) => p.split(" ")));
  const all = [...phrases.map(([term, count]) => ({ term, count: count * 2 })), ...[...uni].filter(([w, c]) => c >= 2 && !covered.has(w)).map(([term, count]) => ({ term, count }))];
  return all.sort((a, b) => b.count - a.count || a.term.localeCompare(b.term)).slice(0, limit).map((t) => ({ term: t.term, count: t.term.includes(" ") ? t.count / 2 : t.count }));
}

export function sentences(segments: Segment[]): Array<{ segmentId: string; start: number; text: string }> {
  return segments.flatMap((s) => s.text.split(/(?<=[.!?])\s+/).map((t) => t.trim()).filter((t) => words(t).length >= 5).map((text) => ({ segmentId: s.id, start: s.start, text })));
}

export async function digest(segments: Segment[]): Promise<string> {
  const bytes = new TextEncoder().encode(segments.map((s) => `${s.id}\u0000${s.text}`).join("\u0001"));
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function summarize(meetingId: string, segments: Segment[], sources: SourceRef[], opts: { highlights?: number; terms?: number; now?: number; id?: string } = {}): Promise<Summary> {
  const terms = extractTerms(segments, opts.terms ?? 12);
  const weight = new Map(terms.map((t, i) => [t.term, terms.length - i]));
  const scored = sentences(segments).map((s, order) => {
    const lower = ` ${words(s.text).join(" ")} `;
    const score = [...weight].reduce((a, [t, w]) => a + (lower.includes(` ${t} `) ? w : 0), 0) / Math.sqrt(words(s.text).length);
    return { ...s, order, score };
  });
  const highlights = scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score || a.order - b.order).slice(0, opts.highlights ?? 5).sort((a, b) => a.order - b.order).map(({ segmentId, start, text }) => ({ segmentId, start, text }));
  const haystack = (s: SourceRef) => ` ${words(`${s.title} ${s.matchedTerms.join(" ")}`).join(" ")} `;
  return {
    id: opts.id ?? crypto.randomUUID(),
    meetingId,
    createdAt: opts.now ?? Date.now(),
    method: "extractive-v1",
    highlights,
    terms: terms.map((t) => ({ ...t, sourceIds: sources.filter((s) => haystack(s).includes(` ${t.term} `) || t.term.split(" ").every((w) => haystack(s).includes(` ${w} `))).map((s) => s.id) })),
    sources,
    basedOn: { segments: segments.length, digest: await digest(segments) },
  };
}
