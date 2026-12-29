/**
 * What the application guarantees about its data, whichever host runs it. `as(user)` is a caller with `query` and
 * `mutation` (FeltKit's test app, the artifact test app, or `createClient()` against any host).
 */
import assert from "node:assert/strict";

type Caller = { query: (fn: any, args?: any) => Promise<any>; mutation: (fn: any, args?: any) => Promise<any> };

const code = (expected: string) => (e: any) => (e?.code === expected ? true : assert.fail(`expected ${expected}, got ${e?.code}: ${e?.message}`));

export async function dataContract(as: (user: string) => Caller, api: any): Promise<void> {
  const ada = as("ada");
  const grace = as("grace"); // viewer

  // Recording: a meeting, then final segments as recognition produces them.
  const id = await ada.mutation(api.meetings.create, { title: "Standup", startedAt: 1_767_000_000_000, sources: ["tab", "mic"], model: "moonshine-tiny", origin: null });
  const s1 = await ada.mutation(api.segments.add, { meetingId: id, source: "tab", start: 0.5, end: 2.1, asrText: "we shipped the release", model: "moonshine-tiny", decodeMs: 120 });
  const s2 = await ada.mutation(api.segments.add, { meetingId: id, source: "mic", start: 2.4, end: 3.9, asrText: "great what is next", model: "moonshine-tiny", decodeMs: 90 });
  assert.equal(s1.text, s1.asrText, "a new segment's text is what recognition produced");
  await ada.mutation(api.meetings.update, { id, durationS: 4.2, status: "stopped", endedAt: 1_767_000_004_200 });

  // Editing keeps recognition output; setting the text back clears the edit.
  const edited = await ada.mutation(api.segments.edit, { id: s1.id, text: "We shipped the 2.0 release." });
  assert.equal(edited.asrText, "we shipped the release");
  assert.ok(edited.editedAt !== null);
  const reverted = await ada.mutation(api.segments.edit, { id: s1.id, text: "we shipped the release" });
  assert.equal(reverted.editedAt, null);
  await ada.mutation(api.segments.edit, { id: s1.id, text: "We shipped the 2.0 release." });

  const segs = await ada.query(api.segments.of, { meetingId: id });
  assert.deepEqual(segs.map((s: any) => s.id), [s1.id, s2.id], "time order");
  assert.equal((await ada.query(api.meetings.get, { id })).status, "stopped");

  // Generated output is its own record.
  await ada.mutation(api.summaries.add, { meetingId: id, createdAt: 1, method: "extractive-v1", highlights: [{ segmentId: s1.id, start: 0.5, text: "We shipped the 2.0 release." }], terms: [{ term: "release", count: 1, sourceIds: [] }], sources: [], basedOn: { segments: 2, digest: "d" } });
  const r = await ada.mutation(api.research.put, { meetingId: id, createdAt: 2, kind: "search", status: "running", detail: { query: "release" } });
  assert.equal(await ada.mutation(api.research.put, { id: r, meetingId: id, createdAt: 2, kind: "search", status: "done", detail: { query: "release", results: [] } }), r);
  assert.equal((await ada.query(api.research.of, { meetingId: id }))[0].status, "done");
  assert.equal((await ada.query(api.segments.of, { meetingId: id }))[0].text, "We shipped the 2.0 release.", "research never changes the transcript");

  // Another person sees none of it and can change none of it.
  const bob = as("grace");
  assert.equal((await bob.query(api.meetings.list, {})).length, 0);
  assert.equal(await bob.query(api.meetings.get, { id }), null);
  assert.equal((await bob.query(api.segments.of, { meetingId: id })).length, 0);
  // A viewer may not write at all.
  await assert.rejects(grace.mutation(api.meetings.create, { title: "x", startedAt: 0, sources: ["tab"], model: "m", origin: null }), code("FORBIDDEN"));

  // Preferences.
  assert.deepEqual(await ada.query(api.preferences.get, {}), {});
  await ada.mutation(api.preferences.set, { values: { model: "moonshine-base", partials: true } });
  assert.deepEqual(await ada.query(api.preferences.get, {}), { model: "moonshine-base", partials: true });

  // A copy (archive / import): new ids, same text, summaries cite the same segments.
  const copy = await ada.mutation(api.meetings.importCopy, {
    meeting: { title: "Standup (copy)", startedAt: 1, endedAt: null, durationS: 4.2, sources: ["tab"], model: "moonshine-tiny" },
    segments: segs.map((s: any) => ({ ref: s.id, source: s.source, start: s.start, end: s.end, asrText: s.asrText, text: s.text, editedAt: s.editedAt, model: s.model })),
    summaries: await ada.query(api.summaries.of, { meetingId: id }),
  });
  const copied = await ada.query(api.segments.of, { meetingId: copy });
  assert.deepEqual(copied.map((s: any) => [s.asrText, s.text]), segs.map((s: any) => [s.asrText, s.text]));
  const [copiedSummary] = await ada.query(api.summaries.of, { meetingId: copy });
  assert.equal(copiedSummary.highlights[0].segmentId, copied[0].id, "a summary cites the copy's segment");

  // Deleting a meeting deletes everything recorded or generated for it, and nothing else.
  assert.deepEqual(await ada.mutation(api.meetings.remove, { id }), { segments: 2, summaries: 1, research: 1 });
  assert.equal(await ada.query(api.meetings.get, { id }), null);
  assert.equal((await ada.query(api.segments.of, { meetingId: id })).length, 0);
  assert.equal((await ada.query(api.segments.of, { meetingId: copy })).length, 2);
  await assert.rejects(ada.mutation(api.segments.add, { meetingId: id, source: "tab", start: 0, end: 1, asrText: "x", model: "m", decodeMs: 0 }), code("NOT_FOUND"));
}
