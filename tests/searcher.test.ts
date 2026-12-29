/** Search through the person's FeltKit instance: what its research.search returns becomes the results the app keeps. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { explainInstanceError, fromInstance } from "../src/context/searcher.js";

test("the instance's results are shown and kept with where they came from", () => {
  const r = fromInstance({ results: [{ id: "res_1", title: "Browser extensions &amp; FeltKit", url: "https://docs/x", description: "How a &quot;host&quot; works", source: "index" }, { id: "res_2", source: "web" }] }, "your FeltKit instance (https://i.example)", "T");
  assert.deepEqual(r[0], { id: "res_1", title: "Browser extensions & FeltKit", url: "https://docs/x", description: 'How a "host" works', type: "document", matchedTerms: [], labels: [], source: "index", retrievedAt: "T", searchBase: "your FeltKit instance (https://i.example)" });
  assert.equal(r[1]!.title, "res_2");
  assert.equal(r[1]!.source, "web");
});

test("an instance without AppPort Search access says who fixes it", () => {
  assert.match(explainInstanceError("search.query is not configured: net.fetch: search is declared but this deployment does not grant it.", "https://i.example"), /has no AppPort Search to use yet: its operator sets FELTKIT_CREDENTIAL_SEARCH/);
  assert.equal(explainInstanceError("RATE_LIMITED", "https://i.example"), "RATE_LIMITED");
});
