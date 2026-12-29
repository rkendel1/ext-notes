import { fail, s } from "@feltdb/feltkit";
import { app, meetings, segments, SOURCE } from "./app.js";
import { mine } from "./own.js";

export const Segment = s.object({ id: s.string(), meetingId: s.string(), source: SOURCE, start: s.number(), end: s.number(), asrText: s.string(), text: s.string(), editedAt: s.nullable(s.number()), model: s.string(), decodeMs: s.number() });
const view = ({ id, meetingId, source, start, end, asrText, text, editedAt, model, decodeMs }: any) => ({ id, meetingId, source, start, end, asrText, text, editedAt, model, decodeMs });

/** A meeting's transcript, in time order. */
export const of = app.query({
  access: "transcripts.read",
  args: { meetingId: s.string() },
  returns: s.array(Segment),
  capability: { name: "transcripts.read", description: "Read a meeting's transcript segments, in time order." },
  handler: async (ctx, { meetingId }) => {
    const owner = ctx.auth.requirePrincipal().id;
    const rows = await ctx.db.find(segments, { meetingId }, { orderBy: [{ field: "start", direction: "asc" }] });
    return rows.filter((r) => r.owner === owner).sort((a, b) => a.start - b.start || (a.source < b.source ? -1 : a.source > b.source ? 1 : 0)).map(view);
  },
});

/** One final segment from recognition: what the model produced is both its recognition output and its first text. */
export const add = app.mutation({
  access: "transcripts.write",
  args: { meetingId: s.string(), source: SOURCE, start: s.number({ minimum: 0 }), end: s.number({ minimum: 0 }), asrText: s.string({ maxLength: 20_000 }), model: s.string({ maxLength: 120 }), decodeMs: s.number({ minimum: 0 }) },
  returns: Segment,
  retry: { conflicts: 3 },
  handler: async (ctx, a) => {
    const owner = ctx.auth.requirePrincipal().id;
    mine(await ctx.db.get(meetings, a.meetingId), owner, "meeting");
    if (a.end < a.start) fail("INVALID_ARGUMENT", "A segment cannot end before it starts.");
    const fields = { ...a, owner, text: a.asrText, editedAt: null };
    return view({ id: await ctx.db.insert(segments, fields), ...fields });
  },
});

/** The person's edit. Recognition output (`asrText`) is never changed; setting the text back to it clears the edit. */
export const edit = app.mutation({
  access: "transcripts.write",
  args: { id: s.string(), text: s.string({ maxLength: 20_000 }) },
  returns: Segment,
  handler: async (ctx, { id, text }) => {
    const row = mine(await ctx.db.get(segments, id), ctx.auth.requirePrincipal().id, "segment");
    const editedAt = text === row.asrText ? null : Date.now();
    await ctx.db.patch(segments, id, { text, editedAt });
    return view({ ...row, text, editedAt });
  },
});
