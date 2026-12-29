import { s } from "@feltdb/feltkit";
import { app, meetings, summaries } from "./app.js";
import { mine } from "./own.js";

const fields = summaries.shape;
const Summary = s.object({ id: s.string(), meetingId: s.string(), createdAt: s.number(), method: fields.method, highlights: fields.highlights, terms: fields.terms, sources: fields.sources, basedOn: fields.basedOn });
const view = ({ id, meetingId, createdAt, method, highlights, terms, sources, basedOn }: any) => ({ id, meetingId, createdAt, method, highlights, terms, sources, basedOn });

/** A meeting's generated summaries, newest first. */
export const of = app.query({
  access: "transcripts.read",
  args: { meetingId: s.string() },
  returns: s.array(Summary),
  handler: async (ctx, { meetingId }) => {
    const owner = ctx.auth.requirePrincipal().id;
    return (await ctx.db.find(summaries, { meetingId }, { orderBy: [{ field: "createdAt", direction: "desc" }] })).filter((r) => r.owner === owner).map(view);
  },
});

/** A summary the person generated: a separate record, citing the segments and sources it used. */
export const add = app.mutation({
  access: "transcripts.write",
  args: { meetingId: s.string(), createdAt: s.number(), method: fields.method, highlights: fields.highlights, terms: fields.terms, sources: fields.sources, basedOn: fields.basedOn },
  returns: s.string(),
  handler: async (ctx, a) => {
    const owner = ctx.auth.requirePrincipal().id;
    mine(await ctx.db.get(meetings, a.meetingId), owner, "meeting");
    return ctx.db.insert(summaries, { ...a, owner });
  },
});
