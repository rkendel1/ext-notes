/** The optional archive on a FeltKit instance: each test gets its own FeltDB instance (createTestApp). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestApp } from "@feltdb/feltkit/testing";
import { api } from "../feltkit/_generated/api.js";

const doc = (id: string, title = "Standup", segments = 2) => JSON.stringify({ format: "felt-transcribe.transcript/1", meeting: { id, title, startedAt: "2026-12-29T10:00:00.000Z", endedAt: null, durationS: 61.5, sources: ["tab"], model: "onnx-community/moonshine-tiny-ONNX" }, segments: Array.from({ length: segments }, (_, i) => ({ id: `s${i}`, source: "tab", start: i, end: i + 1, text: `t${i}`, asrText: `t${i}` })), summaries: [] });

test("a member archives a transcript, lists it, reads it back verbatim; archiving again replaces the copy", async () => {
  const t = await createTestApp();
  try {
    const ada = t.as("ada");
    const id = await ada.mutation(api.transcripts.archive, { document: doc("m1") });
    const again = await ada.mutation(api.transcripts.archive, { document: doc("m1", "Standup (edited)", 3) });
    assert.equal(again, id, "one copy per meeting");
    const [row, ...rest] = await ada.query(api.transcripts.list);
    assert.equal(rest.length, 0);
    assert.deepEqual({ title: row!.title, segments: row!.segments, durationS: row!.durationS }, { title: "Standup (edited)", segments: 3, durationS: 61.5 });
    assert.equal(await ada.query(api.transcripts.get, { id }), doc("m1", "Standup (edited)", 3), "the document is stored verbatim");
    await ada.mutation(api.transcripts.remove, { id });
    assert.equal((await ada.query(api.transcripts.list)).length, 0);
  } finally { await t.close(); }
});

test("only the owner sees an archived transcript; viewers cannot archive; anonymous callers can do nothing; non-exports are refused", async () => {
  const t = await createTestApp();
  try {
    const id = await t.as("ada").mutation(api.transcripts.archive, { document: doc("m2") });
    await assert.rejects(t.as("grace").mutation(api.transcripts.archive, { document: doc("m3") }), { code: "FORBIDDEN" });
    assert.equal((await t.as("grace").query(api.transcripts.list)).length, 0, "grace sees none of ada's");
    await assert.rejects(t.as("grace").query(api.transcripts.get, { id }), { code: "NOT_FOUND" });
    await assert.rejects(t.query(api.transcripts.list), { code: "UNAUTHORIZED" });
    await assert.rejects(t.as("ada").mutation(api.transcripts.archive, { document: "{\"format\":\"other\"}" }), { code: "INVALID_ARGUMENT" });
    await assert.rejects(t.as("ada").mutation(api.transcripts.archive, { document: "not json" }), { code: "INVALID_ARGUMENT" });
  } finally { await t.close(); }
});
