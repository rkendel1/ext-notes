/**
 * Key handling (docs/CREDENTIALS.md), tested as an attacker would try it: storage edited to re-point a key, a key
 * asked for the wrong destination, and a server that echoes the key back in its error.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { CredentialRefused, newWrappingKey, open, originOf, redact, seal } from "../src/ai/sealed.js";
import { searchContext } from "../src/context/search.js";

const KEY = "app_live_CANARY_8f3k2j5h7g9d1s4a6q8w0e2r";
const SEARCH = "https://search.example.com";

test("sealed: the key opens for its own service and origin, and the stored form does not contain it", async () => {
  const w = await newWrappingKey();
  const sealed = await seal(w, "search", `${SEARCH}/v1/search?q=x`, KEY);
  assert.equal(sealed.origin, SEARCH, "bound to the origin, not the path");
  assert.equal(sealed.hint, KEY.slice(-4));
  const stored = JSON.stringify(sealed);
  assert.ok(!stored.includes(KEY) && !stored.includes(KEY.slice(0, 12)), "no plaintext in what is stored");
  assert.deepEqual(await open(w, "search", sealed, `${SEARCH}/anything`), { key: KEY, rebind: false });
});

test("sealed: another destination is refused before anything is decrypted", async () => {
  const w = await newWrappingKey();
  const sealed = await seal(w, "search", SEARCH, KEY);
  const decrypt = crypto.subtle.decrypt;
  let decrypted = 0;
  (crypto.subtle as any).decrypt = (...a: unknown[]) => { decrypted += 1; return (decrypt as any).apply(crypto.subtle, a); };
  try {
    for (const other of ["https://evil.example.com", "https://search.example.com:8443", "http://search.example.com"]) {
      await assert.rejects(open(w, "search", sealed, other), CredentialRefused);
    }
    assert.equal(decrypted, 0, "the key is never in memory for a request it must not go to");
  } finally {
    (crypto.subtle as any).decrypt = decrypt;
  }
});

test("sealed: storage edited to re-point the key, or to use it for another service, does not open", async () => {
  const w = await newWrappingKey();
  const sealed = await seal(w, "search", SEARCH, KEY);
  const repointed = { ...sealed, origin: "https://evil.example.com" };
  await assert.rejects(open(w, "search", repointed, "https://evil.example.com"), /could not be opened/);
  await assert.rejects(open(w, "model.anthropic", sealed, SEARCH), /could not be opened/);
  const flipped = { ...sealed, data: sealed.data.map((b, i) => (i === 0 ? b ^ 1 : b)) };
  await assert.rejects(open(w, "search", flipped, SEARCH), /could not be opened/);
  await assert.rejects(open(await newWrappingKey(), "search", sealed, SEARCH), /could not be opened/, "another browser profile's wrapping key");
});

test("sealed: the wrapping key cannot be exported; keys go only over HTTPS or to this computer", async () => {
  const w = await newWrappingKey();
  assert.equal(w.extractable, false);
  await assert.rejects(crypto.subtle.exportKey("raw", w));
  assert.throws(() => originOf("http://search.example.com"), CredentialRefused);
  assert.throws(() => originOf("not a url"), CredentialRefused);
  assert.equal(originOf("http://127.0.0.1:8787/x"), "http://127.0.0.1:8787");
  await assert.rejects(seal(w, "search", SEARCH, "   "), /empty/);
});

test("sealed: a key from an earlier version (no origin) is bound on first use", async () => {
  const w = await newWrappingKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, w, new TextEncoder().encode(KEY)));
  const v1 = { iv: [...iv], data: [...data], hint: "6q8w", savedAt: 1 };
  assert.deepEqual(await open(w, "search", v1, SEARCH), { key: KEY, rebind: true });
});

test("redact: the key, and the encodings a server could echo it in, are removed", () => {
  const echoed = [KEY, encodeURIComponent(KEY), btoa(KEY), btoa(`:${KEY}`).replace(/=+$/, ""), JSON.stringify({ k: KEY })];
  for (const text of echoed) assert.ok(!redact(`401: ${text}`, [KEY]).includes(KEY.slice(4, 20)) && !redact(text, [KEY]).includes(btoa(KEY).slice(0, 16)), text);
  assert.equal(redact("nothing here", [KEY, null, ""]), "nothing here");
});

test("a Search server that echoes the key in its error: the message the app shows and stores has no key", async () => {
  const server = createServer((req, res) => {
    const auth = String(req.headers.authorization ?? req.headers["x-api-key"] ?? "");
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { code: "UNAUTHORIZED", message: `bad key ${auth} (${btoa(auth.replace(/^Bearer /, ""))})` } }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const error = await searchContext({ baseUrl: base, apiKey: KEY }, "release").then(() => null, (e: Error) => e);
    assert.ok(error, "the query was refused");
    assert.match(error!.message, /refused the query \(401/);
    assert.match(error!.message, /\[redacted\]/, "the echoed key was there, and is removed");
    assert.ok(!error!.message.includes(KEY) && !error!.message.includes(btoa(KEY)), error!.message);
  } finally {
    server.close();
  }
});

test("the key store has no function that returns a key", async () => {
  const exported = Object.keys(await import("../src/ai/keystore.js")).sort();
  assert.deepEqual(exported, ["allowDestination", "removeSecret", "saveSecret", "secretStatus", "useSecret"]);
});

test("sealed: a second destination the person allowed (their instance) opens; storage cannot add one", async () => {
  const w = await newWrappingKey();
  const INSTANCE = "https://feltkit.example.org";
  const single = await seal(w, "model.anthropic", "https://api.anthropic.com", KEY);
  await assert.rejects(open(w, "model.anthropic", single, INSTANCE), CredentialRefused, "not allowed yet");
  const both = await seal(w, "model.anthropic", "https://api.anthropic.com", KEY, 1, [INSTANCE]);
  assert.deepEqual(both.also, [INSTANCE]);
  assert.equal((await open(w, "model.anthropic", both, INSTANCE)).key, KEY);
  assert.equal((await open(w, "model.anthropic", both, "https://api.anthropic.com")).key, KEY);
  await assert.rejects(open(w, "model.anthropic", both, "https://evil.example.com"), CredentialRefused);
  // Adding a destination by editing storage: the record no longer opens, for any destination.
  const planted = { ...single, also: ["https://evil.example.com"] };
  await assert.rejects(open(w, "model.anthropic", planted, "https://evil.example.com"), /could not be opened/);
  await assert.rejects(open(w, "model.anthropic", planted, "https://api.anthropic.com"), /could not be opened/);
});
