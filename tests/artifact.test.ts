/**
 * The compiled application (felt-transcribe.app, as `npm run build:appboundry` makes it and the extension ships it)
 * under the same data contract as tests/data.test.ts, on FeltKit's reference artifact host.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createArtifactTestApp } from "@feltdb/feltkit/testing";
import { api } from "../feltkit/_generated/api.js";
import { dataContract } from "./contract.js";

const ARTIFACT = new URL("../felt-transcribe.app", import.meta.url).pathname;

test("the data contract on the compiled artifact", { skip: !existsSync(ARTIFACT) && "build it first: npm run build:appboundry" }, async () => {
  const t = await createArtifactTestApp(ARTIFACT);
  try {
    await dataContract((user) => t.as(user), api);
    assert.deepEqual(t.host.manifest.collections.map((c: { name: string }) => c.name).sort(), ["meetings", "preferences", "research", "segments", "summaries"]);
    // The application's backend can reach no credential: it imports nothing, and is granted no network, no services
    // and no filesystem (docs/CREDENTIALS.md, "The compiled application").
    const grants = (t.host.manifest as any).permissions;
    assert.equal(grants.network, "none");
    assert.equal(grants.filesystem, "none");
    assert.deepEqual(grants.services, []);
    const { readFileSync } = await import("node:fs");
    assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(readFileSync(new URL("../felt-transcribe.app/module.wasm", import.meta.url)))), []);
  } finally {
    await t.close();
  }
});
