/**
 * Transcript exports: TXT, Markdown, JSON, SRT and WebVTT. Pure functions of the stored record.
 *
 * The subtitle logic (cue splitting at ~8 s preferring sentence boundaries, even word split otherwise, millisecond
 * rounding that carries into seconds, WebVTT escaping) is ported from MeetingScribe's exporters
 * (elmoghany/meeting-scribe@3b5441f, app/pipeline/exporters.py and assemble.py `_split_long`, MIT License,
 * Copyright (c) 2026 MeetingScribe contributors). Changes: TypeScript; speakers are this product's sources
 * ("You" for the microphone, "Meeting" for the tab), never inferred identities; a sentence cue still over 8 s is
 * split by words as well (upstream leaves it long).
 *
 * Every export carries the transcript as it is (`text`, with the person's edits). JSON also carries what the model
 * transcribed (`asrText`). A generated summary is exported only when asked, and never mixed into the transcript.
 */
import type { Meeting, Segment, Summary } from "../store/db";

export type Format = "txt" | "md" | "json" | "srt" | "vtt";
export const SOURCE_LABEL = { mic: "You", tab: "Meeting" } as const;

interface Cue { start: number; end: number; text: string; speaker: string }
const CUE_MAX_SEC = 8.0;
const SENTENCE = /(?<=[.!?])\s+/;

function splitLong(seg: Cue, maxLen: number): Cue[] {
  const dur = seg.end - seg.start;
  const words = seg.text.split(/\s+/).filter(Boolean);
  if (dur <= maxLen || words.length < 2) return [seg];
  const n = Math.min(Math.floor(dur / maxLen) + 1, words.length);
  const out: Cue[] = [];
  for (let i = 0; i < n; i++) {
    const ws = words.slice(Math.floor((i * words.length) / n), Math.floor(((i + 1) * words.length) / n));
    if (!ws.length) continue;
    out.push({ start: seg.start + (dur * i) / n, end: seg.start + (dur * (i + 1)) / n, text: ws.join(" "), speaker: seg.speaker });
  }
  return out.length ? out : [seg];
}

export function cues(segments: Cue[]): Cue[] {
  const out: Cue[] = [];
  for (const s of [...segments].sort((a, b) => a.start - b.start)) {
    const dur = s.end - s.start;
    if (dur <= CUE_MAX_SEC) { out.push(s); continue; }
    const sents = s.text.trim().split(SENTENCE).map((x) => x.trim()).filter(Boolean);
    if (sents.length < 2) { out.push(...splitLong(s, CUE_MAX_SEC)); continue; }
    const total = sents.reduce((a, x) => a + x.length, 0) || 1;
    let t = s.start;
    sents.forEach((sent, j) => {
      const end = j === sents.length - 1 ? s.end : Math.min(s.end, t + (dur * sent.length) / total);
      out.push(...splitLong({ start: t, end, text: sent, speaker: s.speaker }, CUE_MAX_SEC)); // a long sentence is still split
      t = end;
    });
  }
  return out;
}

/** HH:MM:SS,mmm (SRT) or HH:MM:SS.mmm (WebVTT). */
export function timestamp(seconds: number, sep = ","): string {
  seconds = Math.max(0, seconds);
  let h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = Math.floor(seconds % 60);
  let ms = Math.round((seconds - Math.floor(seconds)) * 1000);
  if (ms === 1000) { s += 1; ms = 0; if (s === 60) { s = 0; m += 1; if (m === 60) { m = 0; h += 1; } } }
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(h)}:${p(m)}:${p(s)}${sep}${p(ms, 3)}`;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const toCues = (segs: Segment[]): Cue[] => segs.map((s) => ({ start: s.start, end: s.end, text: s.text.trim(), speaker: SOURCE_LABEL[s.source] })).filter((c) => c.text);

export function toSrt(segs: Segment[]): string {
  return cues(toCues(segs)).map((c, i) => `${i + 1}\n${timestamp(c.start)} --> ${timestamp(c.end)}\n${c.speaker}: ${c.text}\n`).join("\n");
}

export function toVtt(segs: Segment[]): string {
  return ["WEBVTT", "", ...cues(toCues(segs)).flatMap((c) => [`${timestamp(c.start, ".")} --> ${timestamp(c.end, ".")}`, `<v ${esc(c.speaker)}>${esc(c.text)}`, ""])].join("\n");
}

const clock = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export function toTxt(segs: Segment[], withTimestamps = true): string {
  return [...segs].sort((a, b) => a.start - b.start).filter((s) => s.text.trim()).map((s) => `${withTimestamps ? `[${clock(s.start)}] ` : ""}${SOURCE_LABEL[s.source]}: ${s.text.trim()}`).join("\n") + "\n";
}

export function summaryMarkdown(summary: Summary): string {
  const lines = [`## Contextual summary`, "", `> Generated ${new Date(summary.createdAt).toISOString()} by ${summary.method} from ${summary.basedOn.segments} transcript segments. Highlights are quoted from the transcript; terms and sources are matched, not inferred.`, ""];
  if (summary.highlights.length) lines.push("### Highlights (quoted)", "", ...summary.highlights.map((h) => `- [${clock(h.start)}] "${h.text}"`), "");
  if (summary.terms.length) lines.push("### Terminology", "", ...summary.terms.map((t) => `- **${t.term}** (${t.count}×)${t.sourceIds.length ? ` — ${t.sourceIds.map((id) => `[${summary.sources.find((s) => s.id === id)?.title ?? id}](#src-${id})`).join(", ")}` : ""}`), "");
  if (summary.sources.length) lines.push("### Sources (from AppPort Search)", "", ...summary.sources.map((s) => `- <a id="src-${s.id}"></a>${s.url ? `[${s.title}](${s.url})` : s.title} — ${s.type}, matched: ${s.matchedTerms.join(", ") || "—"}; retrieved ${s.retrievedAt} from ${s.searchBase}`), "");
  return lines.join("\n");
}

export function toMarkdown(meeting: Meeting, segs: Segment[], summary?: Summary): string {
  const head = [`# ${meeting.title}`, "", `- Started: ${new Date(meeting.startedAt).toISOString()}`, `- Duration: ${clock(meeting.durationS)}`, `- Sources: ${meeting.sources.map((s) => SOURCE_LABEL[s]).join(", ")}`, `- Transcribed locally with ${meeting.model}`, ""];
  const body = ["## Transcript", "", ...[...segs].sort((a, b) => a.start - b.start).filter((s) => s.text.trim()).map((s) => `**[${clock(s.start)}] ${SOURCE_LABEL[s.source]}:** ${s.text.trim()}${s.editedAt ? " *(edited)*" : ""}`), ""];
  return [...head, ...(summary ? [summaryMarkdown(summary)] : []), ...body].join("\n");
}

export const JSON_FORMAT = "felt-transcribe.transcript/1";
export function toJson(meeting: Meeting, segs: Segment[], summaries: Summary[] = []): string {
  return JSON.stringify(
    {
      format: JSON_FORMAT,
      meeting: { id: meeting.id, title: meeting.title, startedAt: new Date(meeting.startedAt).toISOString(), endedAt: meeting.endedAt ? new Date(meeting.endedAt).toISOString() : null, durationS: meeting.durationS, sources: meeting.sources, model: meeting.model },
      note: "segments[].asrText is what the speech model produced; segments[].text is the transcript with the person's edits. summaries are generated and separate.",
      segments: [...segs].sort((a, b) => a.start - b.start).map((s) => ({ id: s.id, source: s.source, speaker: SOURCE_LABEL[s.source], start: s.start, end: s.end, text: s.text, asrText: s.asrText, edited: s.editedAt !== null, model: s.model })),
      summaries,
    },
    null,
    2,
  );
}

/** Reads a JSON export back (round trip, and import of a copy made elsewhere). */
export function fromJson(text: string): { meeting: Meeting; segments: Segment[]; summaries: Summary[] } {
  const d = JSON.parse(text);
  if (d?.format !== JSON_FORMAT) throw new Error(`Not a ${JSON_FORMAT} file.`);
  const meeting: Meeting = { id: d.meeting.id, title: d.meeting.title, startedAt: Date.parse(d.meeting.startedAt), endedAt: d.meeting.endedAt ? Date.parse(d.meeting.endedAt) : null, durationS: d.meeting.durationS, sources: d.meeting.sources, model: d.meeting.model, origin: null, status: "stopped" };
  const segments: Segment[] = d.segments.map((s: any) => ({ id: s.id, meetingId: meeting.id, source: s.source, start: s.start, end: s.end, asrText: s.asrText, text: s.text, editedAt: s.edited ? 0 : null, model: s.model, decodeMs: 0 }));
  return { meeting, segments, summaries: d.summaries ?? [] };
}

export function exportFile(format: Format, meeting: Meeting, segs: Segment[], summaries: Summary[] = []): { name: string; type: string; text: string } {
  const base = `${meeting.title.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "meeting"}-${new Date(meeting.startedAt).toISOString().slice(0, 10)}`;
  switch (format) {
    case "txt": return { name: `${base}.txt`, type: "text/plain", text: toTxt(segs) };
    case "md": return { name: `${base}.md`, type: "text/markdown", text: toMarkdown(meeting, segs, summaries[0]) };
    case "json": return { name: `${base}.json`, type: "application/json", text: toJson(meeting, segs, summaries) };
    case "srt": return { name: `${base}.srt`, type: "application/x-subrip", text: toSrt(segs) };
    case "vtt": return { name: `${base}.vtt`, type: "text/vtt", text: toVtt(segs) };
  }
}
