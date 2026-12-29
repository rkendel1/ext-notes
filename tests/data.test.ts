/**
 * The application's data, as every host runs it (createTestApp: FeltKit's runtime; tests/artifact.test.ts runs the
 * same assertions on the compiled artifact).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestApp } from "@feltdb/feltkit/testing";
import { api } from "../feltkit/_generated/api.js";
import { dataContract } from "./contract.js";

test("the data contract on FeltKit's runtime", async () => {
  const t = await createTestApp();
  try {
    await dataContract((user) => t.as(user), api);
  } finally {
    await t.close();
  }
});
