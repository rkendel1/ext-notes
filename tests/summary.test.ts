/** The deterministic contextual summary: quotes the transcript, links terms to sources, never alters segments. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractTerms, summarize } from "../src/context/summary.js";
import type { Segment, SourceRef } from "../src/store/db.js";

const seg = (id: string, start: number, text: string): Segment => ({ id, meetingId: "m", source: "tab", start, end: start + 3, asrText: text, text, editedAt: null, model: "x", decodeMs: 0 });
const segments = [
  seg("1", 0, "Okay so um the remote control prototype is ready for the design review."),
  seg("2", 5, "Yeah I think the remote control needs a bigger battery and a better case."),
  seg("3", 9, "The battery costs about twelve euros. We should check the battery supplier."),
  seg("4", 14, "Right."),
  seg("5", 16, "For the design review we need the case colours and the remote control buttons."),
];
const sources: SourceRef[] = [
  { id: "r1", title: "Battery supplier price list", type: "document", matchedTerms: ["battery"], retrievedAt: "t", searchBase: "b" },
  { id: "r2", title: "Remote control industrial design guide", url: "https://example.com/rc", type: "webpage", matchedTerms: ["remote", "control"], retrievedAt: "t", searchBase: "b" },
];

test("terms: repeated phrases and content words, fillers and stop words removed", () => {
  const terms = extractTerms(segments);
  assert.deepEqual(terms.slice(0, 3).map((t) => t.term), ["remote control", "design review", "battery"]);
  assert.equal(terms.find((t) => t.term === "remote control")!.count, 3);
  for (const t of terms) assert.ok(!["um", "yeah", "okay", "the"].includes(t.term));
});

test("summary: highlights are verbatim transcript sentences in spoken order; terms cite the sources that mention them; deterministic; the transcript is untouched", async () => {
  const before = JSON.stringify(segments);
  const a = await summarize("m", segments, sources, { now: 1, id: "s" });
  const b = await summarize("m", segments, sources, { now: 1, id: "s" });
  assert.deepEqual(a, b, "same input, same output");
  assert.equal(JSON.stringify(segments), before, "segments are not modified");
  const all = segments.map((s) => s.text).join(" ");
  for (const h of a.highlights) assert.ok(all.includes(h.text), `quoted verbatim: ${h.text}`);
  assert.deepEqual(a.highlights.map((h) => h.start), [...a.highlights.map((h) => h.start)].sort((x, y) => x - y));
  assert.ok(!a.highlights.some((h) => h.text === "Right."), "too short to quote");
  assert.deepEqual(a.terms.find((t) => t.term === "battery")!.sourceIds, ["r1"]);
  assert.deepEqual(a.terms.find((t) => t.term === "remote control")!.sourceIds, ["r2"]);
  assert.deepEqual(a.terms.find((t) => t.term === "design review")!.sourceIds, []);
  assert.equal(a.basedOn.segments, 5);
  const edited = [...segments.slice(0, 4), { ...segments[4]!, text: "changed" }];
  assert.notEqual((await summarize("m", edited, sources)).basedOn.digest, a.basedOn.digest, "an edit afterwards is detectable");
  const none = await summarize("m", segments, []);
  assert.ok(none.terms.every((t) => t.sourceIds.length === 0), "without context, nothing is attributed to a source");
});

test("search results' HTML-escaped titles are shown as text", async () => {
  const { decodeEntities } = await import("../src/context/search.js");
  assert.equal(decodeEntities("Running a model in Studio&#x27;s browser &amp; more &#39;x&#39; &lt;b&gt;"), "Running a model in Studio's browser & more 'x' <b>");
  assert.equal(decodeEntities("&unknown; stays"), "&unknown; stays");
});
