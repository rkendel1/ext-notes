import { s } from "@feltdb/feltkit";
import { app, meetings, research } from "./app.js";
import { mine } from "./own.js";

const Artifact = s.object({ id: s.string(), meetingId: s.string(), createdAt: s.number(), kind: research.shape.kind, status: research.shape.status, detail: s.record(s.unknown()) });
const view = ({ id, meetingId, createdAt, kind, status, detail }: any) => ({ id, meetingId, createdAt, kind, status, detail });

/** A meeting's research artifacts, newest first. */
export const of = app.query({
  access: "transcripts.read",
  args: { meetingId: s.string() },
  returns: s.array(Artifact),
  handler: async (ctx, { meetingId }) => {
    const owner = ctx.auth.requirePrincipal().id;
    return (await ctx.db.find(research, { meetingId }, { orderBy: [{ field: "createdAt", direction: "desc" }] })).filter((r) => r.owner === owner).map(view);
  },
});

/** Record a research artifact, or its outcome (`id`: the one it started as). Never touches the transcript. */
export const put = app.mutation({
  access: "transcripts.write",
  args: { id: s.optional(s.string()), meetingId: s.string(), createdAt: s.number(), kind: research.shape.kind, status: research.shape.status, detail: s.record(s.unknown()) },
  returns: s.string(),
  retry: { conflicts: 3 },
  handler: async (ctx, { id, ...a }) => {
    const owner = ctx.auth.requirePrincipal().id;
    mine(await ctx.db.get(meetings, a.meetingId), owner, "meeting");
    if (id) {
      const row = mine(await ctx.db.get(research, id), owner, "research artifact");
      await ctx.db.replace(research, id, { ...a, owner, meetingId: row.meetingId });
      return id;
    }
    return ctx.db.insert(research, { ...a, owner });
  },
});
