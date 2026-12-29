/**
 * The compiled application on AppBoundry's production host (`appboundry run felt-transcribe.app`), through FeltKit's
 * own client over HTTP, under the same data contract as every other host. Sessions are operator-issued (the host's
 * identity model); the tokens are read from files and never printed.
 *
 *   APPBOUNDRY_URL=http://127.0.0.1:8811 SESSIONS=<dir with sess-ada.json, sess-grace.json> npx tsx tests/hosts/appboundry-host.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@feltdb/feltkit/client";
import { api } from "../../feltkit/_generated/api.js";
import { dataContract } from "../contract.js";

const url = process.env.APPBOUNDRY_URL!;
const dir = process.env.SESSIONS!;
const clients = new Map<string, ReturnType<typeof createClient>>();
const as = (user: string) => {
  if (!clients.has(user)) {
    const token = JSON.parse(readFileSync(join(dir, `sess-${user}.json`), "utf8")).token as string;
    let held: string | null = token;
    clients.set(user, createClient({ url, session: "bearer", tokens: { get: () => held, set: (v: string | null) => { held = v; } } as never }));
  }
  return clients.get(user)!;
};
const session = await as("ada").session();
console.log(`host ${url}: signed in as ${session.principal?.id} (${session.principal?.roles.join(",")}), environment ${session.environment.name}`);
await dataContract(as as never, api);
console.log("data contract: passed on AppBoundry's production host");
