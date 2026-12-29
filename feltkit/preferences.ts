import { s } from "@feltdb/feltkit";
import { app, preferences } from "./app.js";

/** The caller's settings ({} until they change one). */
export const get = app.query({
  access: "transcripts.read",
  returns: s.record(s.unknown()),
  handler: async (ctx) => (await ctx.db.find(preferences, { owner: ctx.auth.requirePrincipal().id }))[0]?.values ?? {},
});

/** Replace the caller's settings. */
export const set = app.mutation({
  access: "transcripts.write",
  args: { values: s.record(s.unknown()) },
  returns: s.boolean(),
  retry: { conflicts: 3 },
  handler: async (ctx, { values }) => {
    const owner = ctx.auth.requirePrincipal().id;
    const [row] = await ctx.db.find(preferences, { owner });
    if (row) await ctx.db.replace(preferences, row.id, { owner, values });
    else await ctx.db.insert(preferences, { owner, values });
    return true;
  },
});
