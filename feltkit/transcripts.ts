import { fail, s } from "@feltdb/feltkit";
import { app, transcripts } from "./app.js";

const FORMAT = "felt-transcribe.transcript/1";
const Item = s.object({ id: s.string(), meetingId: s.string(), title: s.string(), startedAt: s.number(), durationS: s.number(), segments: s.number(), model: s.string(), archivedAt: s.number() });

/** Keep a copy of a transcript (its JSON export). Archiving the same meeting again replaces the copy. */
export const archive = app.mutation({
  access: "transcripts.write",
  args: { document: s.string({ minLength: 2, maxLength: 4_000_000 }) },
  returns: s.string(),
  capability: { name: "transcripts.archive", description: "Archive a copy of a transcript exported by Felt Transcribe (JSON, format felt-transcribe.transcript/1)." },
  handler: async (ctx, { document }) => {
    let parsed: any;
    try { parsed = JSON.parse(document); } catch { fail("INVALID_ARGUMENT", "The document is not JSON."); }
    if (parsed?.format !== FORMAT || typeof parsed.meeting?.id !== "string" || !Array.isArray(parsed.segments)) fail("INVALID_ARGUMENT", `The document is not a ${FORMAT} export.`);
    const owner = ctx.auth.requirePrincipal().id;
    const fields = { meetingId: parsed.meeting.id, owner, title: String(parsed.meeting.title || "Meeting").slice(0, 200), startedAt: Date.parse(parsed.meeting.startedAt) || 0, durationS: Number(parsed.meeting.durationS) || 0, segments: parsed.segments.length, model: String(parsed.meeting.model ?? "").slice(0, 120), document, archivedAt: Date.now() };
    const [existing] = await ctx.db.find(transcripts, { owner, meetingId: fields.meetingId });
    if (existing) { await ctx.db.replace(transcripts, existing.id, fields); return existing.id; }
    return ctx.db.insert(transcripts, fields);
  },
});

/** The caller's archived transcripts, newest first. */
export const list = app.query({
  access: "transcripts.read",
  returns: s.array(Item),
  capability: { name: "transcripts.list", description: "List the transcripts you archived, newest first." },
  handler: async (ctx) => {
    const rows = await ctx.db.find(transcripts, { owner: ctx.auth.requirePrincipal().id }, { orderBy: [{ field: "startedAt", direction: "desc" }] });
    return rows.map(({ id, meetingId, title, startedAt, durationS, segments, model, archivedAt }) => ({ id, meetingId, title, startedAt, durationS, segments, model, archivedAt }));
  },
});

/** One archived transcript's JSON export, as it was archived. */
export const get = app.query({
  access: "transcripts.read",
  args: { id: s.string() },
  returns: s.string(),
  capability: { name: "transcripts.get", description: "Read an archived transcript's JSON export." },
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(transcripts, id);
    if (!row || row.owner !== ctx.auth.requirePrincipal().id) fail("NOT_FOUND", "No such archived transcript.");
    return row.document;
  },
});

export const remove = app.mutation({
  access: "transcripts.write",
  args: { id: s.string() },
  returns: s.boolean(),
  capability: { name: "transcripts.remove", description: "Delete one of your archived transcripts." },
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(transcripts, id);
    if (!row || row.owner !== ctx.auth.requirePrincipal().id) fail("NOT_FOUND", "No such archived transcript.");
    await ctx.db.delete(transcripts, id);
    return true;
  },
});
