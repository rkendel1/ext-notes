/**
 * Exports: every format from one stored meeting, checked against an independent parser (`subtitle`, MIT) for SRT and
 * WebVTT, and by reading JSON back. Timestamps and text must survive the round trip.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSync } from "subtitle";
import { cues, exportFile, fromJson, timestamp, toJson, toMarkdown, toSrt, toTxt, toVtt } from "../src/export/formats.js";
import type { Meeting, Segment, Summary } from "../src/store/db.js";

const meeting: Meeting = { id: "m1", title: "Design review: <Q4> & roadmap", startedAt: Date.UTC(2026, 11, 29, 10), endedAt: Date.UTC(2026, 11, 29, 11), durationS: 3725.4, sources: ["tab", "mic"], model: "onnx-community/moonshine-tiny-ONNX", origin: null, status: "stopped" };
const seg = (id: string, source: "tab" | "mic", start: number, end: number, text: string, edited?: string): Segment => ({ id, meetingId: "m1", source, start, end, asrText: text, text: edited ?? text, editedAt: edited ? 1 : null, model: meeting.model, decodeMs: 100 });
const segments = [
  seg("a", "tab", 0.5, 3.25, "Welcome everyone."),
  seg("b", "mic", 3.9, 6.0, "Thanks. Can you hear me?"),
  seg("c", "tab", 7.0, 25.0, "First item is the roadmap. Second, the a < b & c > d budget. Third, hiring."),
  seg("d", "tab", 3599.9996, 3605.0, "Last word", "Last word (edited)"),
  seg("e", "mic", 26, 46, "one two three four five six seven eight nine ten eleven twelve"),
];

test("timestamps: SRT and WebVTT forms; milliseconds that round to 1000 carry into the next second, minute and hour", () => {
  assert.equal(timestamp(0), "00:00:00,000");
  assert.equal(timestamp(3.25, "."), "00:00:03.250");
  assert.equal(timestamp(59.9996), "00:01:00,000");
  assert.equal(timestamp(3599.9996), "01:00:00,000");
  assert.equal(timestamp(-2), "00:00:00,000");
});

test("cues: long segments split at sentences, or evenly by words when there are none; no cue over 8 s; every word kept", () => {
  const cs = cues(segments.map((s) => ({ start: s.start, end: s.end, text: s.text, speaker: s.source })));
  for (const c of cs) assert.ok(c.end - c.start <= 8.0001 || !/\s/.test(c.text), `${c.text} is ${c.end - c.start}s`);
  const item = cs.filter((c) => c.speaker === "tab" && c.start >= 7 && c.end <= 25);
  assert.equal(item.map((c) => c.text).join(" "), segments[2]!.text, "every word, in order");
  assert.ok(item.length >= 3, "split at least at its three sentences");
  assert.equal(cs.filter((c) => c.speaker === "mic" && c.start >= 26).map((c) => c.text).join(" "), segments[4]!.text);
});

test("SRT round trip through an independent parser: cue times and text", () => {
  const srt = toSrt(segments);
  const parsed = parseSync(srt).filter((n) => n.type === "cue").map((n: any) => n.data);
  const ours = cues(segments.map((s) => ({ start: s.start, end: s.end, text: s.text, speaker: s.source === "mic" ? "You" : "Meeting" })));
  assert.equal(parsed.length, ours.length);
  parsed.forEach((p: any, i: number) => {
    assert.equal(p.start, Math.round(ours[i]!.start * 1000), "start (ms)");
    assert.equal(p.end, Math.round(ours[i]!.end * 1000), "end (ms)");
    assert.equal(p.text, `${ours[i]!.speaker}: ${ours[i]!.text}`);
  });
  assert.ok(srt.includes("Last word (edited)"), "exports carry the person's edits");
});

test("WebVTT round trip: header, times, voice tags, and escaped markup", () => {
  const vtt = toVtt(segments);
  assert.ok(vtt.startsWith("WEBVTT\n"));
  for (const entity of ["&lt;", "&amp;", "&gt;"]) assert.ok(vtt.includes(entity), `markup in speech is escaped (${entity})`);
  assert.doesNotMatch(vtt.replace(/<v [^>]+>/g, ""), /<|&(?!lt;|gt;|amp;)/, "no raw markup is left");
  const parsed = parseSync(vtt).filter((n) => n.type === "cue").map((n: any) => n.data);
  assert.equal(parsed.length, cues(segments.map((s) => ({ ...s, speaker: s.source }))).length);
  assert.equal(parsed[0].start, 500);
  assert.equal(parsed[0].end, 3250);
  assert.equal(parsed[0].text, "<v Meeting>Welcome everyone.");
});

test("JSON round trip: every segment's times, source, edited text and the model's original text", () => {
  const back = fromJson(toJson(meeting, segments));
  assert.equal(back.meeting.title, meeting.title);
  assert.equal(back.meeting.startedAt, meeting.startedAt);
  assert.equal(back.meeting.durationS, meeting.durationS);
  const sorted = [...segments].sort((a, b) => a.start - b.start);
  assert.deepEqual(back.segments.map((s) => [s.id, s.source, s.start, s.end, s.text, s.asrText]), sorted.map((s) => [s.id, s.source, s.start, s.end, s.text, s.asrText]));
  assert.equal(back.segments.find((s) => s.id === "d")!.asrText, "Last word", "the original transcription survives an edit");
  assert.throws(() => fromJson("{}"), /Not a felt-transcribe/);
});

test("TXT and Markdown: chronological, speakers are sources, and no summary unless one is given", () => {
  const txt = toTxt(segments);
  assert.deepEqual(txt.trim().split(/\r?\n/), ["[00:00] Meeting: Welcome everyone.", "[00:03] You: Thanks. Can you hear me?", "[00:07] Meeting: First item is the roadmap. Second, the a < b & c > d budget. Third, hiring.", "[00:26] You: one two three four five six seven eight nine ten eleven twelve", "[59:59] Meeting: Last word (edited)"]);
  assert.equal(toTxt(segments, false).split("\n")[0], "Meeting: Welcome everyone.");
  const md = toMarkdown(meeting, segments);
  assert.ok(md.startsWith("# Design review"));
  assert.ok(!md.includes("Contextual summary"));
  assert.ok(md.includes("*(edited)*"));
  const summary: Summary = { id: "x", meetingId: "m1", createdAt: 0, method: "extractive-v1", highlights: [{ segmentId: "c", start: 7, text: "First item is the roadmap." }], terms: [{ term: "roadmap", count: 2, sourceIds: ["r1"] }], sources: [{ id: "r1", title: "Roadmap 2027", url: "https://example.com/r", type: "webpage", matchedTerms: ["roadmap"], retrievedAt: "2026-12-29T00:00:00Z", searchBase: "http://127.0.0.1:8787" }], basedOn: { segments: 5, digest: "abc" } };
  const withSummary = toMarkdown(meeting, segments, summary);
  assert.ok(withSummary.includes("## Contextual summary") && withSummary.indexOf("## Contextual summary") < withSummary.indexOf("## Transcript"), "the summary is its own section");
  assert.ok(withSummary.includes("[Roadmap 2027](#src-r1)"), "a term links to the source that supports it");
  assert.equal(exportFile("srt", meeting, segments).name, "Design-review-Q4-roadmap-2026-12-29.srt");
});
