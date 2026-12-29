/** "Ask EVE about this": what is read from the agent's session, and how its citations are checked. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { messageFor, readSession, verifyCitations } from "../src/research/ask-eve.js";
import { EVE_INSTRUCTION } from "../src/research/types.js";

const passage = { meetingId: "m1", meetingTitle: "Design review", text: "we should ship the extension host", segmentIds: ["s2"], start: 61, end: 64.5, context: { before: "the browser runtime works", after: "agreed" } };

test("the message carries the instruction, the passage with its time, and the context around it", () => {
  const m = messageFor({ ...passage, instructions: "prioritize official docs" });
  assert.ok(m.startsWith(EVE_INSTRUCTION));
  assert.match(m, /Meeting: Design review/);
  assert.match(m, /Passage \(1:01–1:04\):\n"""we should ship the extension host"""/);
  assert.match(m, /before it:\n"""the browser runtime works"""/);
  assert.match(m, /The person's instructions: prioritize official docs/);
});

test("the session's searches, what they returned and the answer are read from its facts; citations are checked against them", () => {
  const facts = [
    { type: "call.requested", data: { callId: "c1", capability: { name: "research_search" }, input: { q: "FeltKit extension host" } } },
    { type: "call.settled", data: { callId: "c1", outcome: "completed", output: { results: [{ id: "doc:1", title: "Browser extensions as a FeltKit host", url: "http://docs/EXT.html" }] } } },
    { type: "call.requested", data: { callId: "c2", capability: { name: "research_answer" }, input: {} } },
    { type: "call.settled", data: { callId: "c2", outcome: "completed", output: { answer: "Yes, see the host docs.", uncertainties: "Release date unknown.", citations: [{ sourceId: "doc:1", title: "whatever the model said" }, { sourceId: "doc:404", title: "Invented" }] } } },
    { type: "turn.settled", data: { outcome: "completed" } },
  ];
  const read = readSession(facts);
  assert.deepEqual(read.searches, ["FeltKit extension host"]);
  assert.equal(read.answer?.answer, "Yes, see the host docs.");
  assert.equal(read.failed, null);
  const cited = verifyCitations(read.answer!.citations, read.retrieved);
  assert.deepEqual(cited[0], { sourceId: "doc:1", title: "Browser extensions as a FeltKit host", url: "http://docs/EXT.html" }, "the title and link are the retrieved source's, not the model's");
  assert.match(cited[1]!.note!, /not among the sources the agent retrieved: unverified/);
});

test("a turn that ends without an answer is reported as such, with the reason", () => {
  const read = readSession([{ type: "model.settled", data: { outcome: "failed", error: { message: "No model key is lent for this session" } } }, { type: "turn.settled", data: { outcome: "failed" } }]);
  assert.equal(read.answer, null);
  assert.match(read.failed!, /turn ended: failed|No model key/);
});

test("a line's Research button researches that line, with the lines around it as context", async () => {
  const { passageFromSegment } = await import("../src/research/passage.js");
  const meeting = { id: "m1", title: "Standup" } as never;
  const segs = ["one", "two", "three", "four", "five"].map((t, i) => ({ id: `s${i}`, meetingId: "m1", source: "mic", start: i, end: i + 0.9, asrText: t, text: t, editedAt: null, model: "x", decodeMs: 0 })) as never[];
  const p = passageFromSegment(meeting, segs as never, "s2")!;
  assert.deepEqual([p.text, p.segmentIds, p.start, p.end], ["three", ["s2"], 2, 2.9]);
  assert.deepEqual(p.context, { before: "one two", after: "four five" });
  assert.equal(passageFromSegment(meeting, segs as never, "nope"), null);
});
