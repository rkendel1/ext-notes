import { fail, s } from "@feltdb/feltkit";
import { app, meetings, research, segments, SOURCE, STATUS, summaries } from "./app.js";
import { mine } from "./own.js";

const Meeting = s.object({
  id: s.string(),
  title: s.string(),
  startedAt: s.number(),
  endedAt: s.nullable(s.number()),
  durationS: s.number(),
  sources: s.array(SOURCE),
  model: s.string(),
  origin: s.nullable(s.string()),
  status: STATUS,
});
const view = ({ id, title, startedAt, endedAt, durationS, sources, model, origin, status }: any) => ({ id, title, startedAt, endedAt, durationS, sources, model, origin, status });

/** The caller's meetings, newest first. */
export const list = app.query({
  access: "transcripts.read",
  returns: s.array(Meeting),
  capability: { name: "meetings.list", description: "List your meetings, newest first." },
  handler: async (ctx) => (await ctx.db.find(meetings, { owner: ctx.auth.requirePrincipal().id }, { orderBy: [{ field: "startedAt", direction: "desc" }] })).map(view),
});

export const get = app.query({
  access: "transcripts.read",
  args: { id: s.string() },
  returns: s.nullable(Meeting),
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(meetings, id);
    return row && row.owner === ctx.auth.requirePrincipal().id ? view(row) : null;
  },
});

/** A new meeting, when recording starts. */
export const create = app.mutation({
  access: "transcripts.write",
  args: { title: s.string({ minLength: 1, maxLength: 200 }), startedAt: s.number(), sources: s.array(SOURCE), model: s.string({ maxLength: 120 }), origin: s.nullable(s.string({ maxLength: 500 })) },
  returns: s.string(),
  handler: async (ctx, a) => ctx.db.insert(meetings, { ...a, owner: ctx.auth.requirePrincipal().id, endedAt: null, durationS: 0, status: "recording" }),
});

/** What changes while and after recording: its clock, status, title, sources. */
export const update = app.mutation({
  access: "transcripts.write",
  args: { id: s.string(), title: s.optional(s.string({ minLength: 1, maxLength: 200 })), endedAt: s.optional(s.nullable(s.number())), durationS: s.optional(s.number({ minimum: 0 })), status: s.optional(STATUS), sources: s.optional(s.array(SOURCE)) },
  returns: Meeting,
  retry: { conflicts: 3 },
  handler: async (ctx, { id, ...changes }) => {
    const row = mine(await ctx.db.get(meetings, id), ctx.auth.requirePrincipal().id, "meeting");
    const patch = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
    await ctx.db.patch(meetings, id, patch);
    return view({ ...row, ...patch });
  },
});

/** Deletes a meeting and everything recorded or generated for it, in one transaction. */
export const remove = app.mutation({
  access: "transcripts.write",
  args: { id: s.string() },
  returns: s.object({ segments: s.number(), summaries: s.number(), research: s.number() }),
  handler: async (ctx, { id }) => {
    mine(await ctx.db.get(meetings, id), ctx.auth.requirePrincipal().id, "meeting");
    const counts = { segments: 0, summaries: 0, research: 0 };
    for (const [name, collection] of [["segments", segments], ["summaries", summaries], ["research", research]] as const) {
      for (const r of await ctx.db.find(collection as typeof segments, { meetingId: id })) { await ctx.db.delete(collection as typeof segments, r.id); counts[name] += 1; }
    }
    await ctx.db.delete(meetings, id);
    return counts;
  },
});

/**
 * A copy of a meeting made elsewhere (another instance, a JSON export), as a new meeting of the caller's: its
 * segments keep their recognition output and edits, and summaries keep citing the same segments (under their new ids).
 */
export const importCopy = app.mutation({
  access: "transcripts.write",
  args: {
    meeting: s.object({ title: s.string({ minLength: 1, maxLength: 200 }), startedAt: s.number(), endedAt: s.nullable(s.number()), durationS: s.number({ minimum: 0 }), sources: s.array(SOURCE), model: s.string({ maxLength: 120 }) }),
    segments: s.array(s.object({ ref: s.string(), source: SOURCE, start: s.number({ minimum: 0 }), end: s.number({ minimum: 0 }), asrText: s.string({ maxLength: 20_000 }), text: s.string({ maxLength: 20_000 }), editedAt: s.nullable(s.number()), model: s.string({ maxLength: 120 }) }), { maxItems: 20_000 }),
    summaries: s.optional(s.array(s.record(s.unknown()), { maxItems: 100 })),
  },
  returns: s.string(),
  capability: { name: "meetings.import", description: "Keep a copy of a meeting transcript (from Felt Transcribe) as a new meeting of yours." },
  handler: async (ctx, a) => {
    const owner = ctx.auth.requirePrincipal().id;
    const meetingId = await ctx.db.insert(meetings, { ...a.meeting, owner, origin: null, status: "stopped" });
    const ids = new Map<string, string>();
    for (const { ref, ...seg } of a.segments) ids.set(ref, await ctx.db.insert(segments, { ...seg, owner, meetingId, decodeMs: 0 }));
    for (const raw of a.summaries ?? []) {
      const sum = raw as any;
      if (sum.method !== "extractive-v1") fail("INVALID_ARGUMENT", "Only extractive-v1 summaries can be imported.");
      const highlights = (sum.highlights ?? []).filter((h: any) => ids.has(h.segmentId)).map((h: any) => ({ ...h, segmentId: ids.get(h.segmentId)! }));
      await ctx.db.insert(summaries, { owner, meetingId, createdAt: Number(sum.createdAt) || Date.now(), method: "extractive-v1", highlights, terms: sum.terms ?? [], sources: sum.sources ?? [], basedOn: sum.basedOn ?? { segments: a.segments.length, digest: "" } });
    }
    return meetingId;
  },
});
