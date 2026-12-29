// Run: node tests/probes/cryptokey-on-disk.mjs (Playwright Chromium). Evidence for docs/CREDENTIALS.md, "At rest".
// Does Chromium write a non-extractable CryptoKey's material into the profile on disk when it is kept in IndexedDB?
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { chromium } = createRequire(import.meta.url)("playwright");
const raw = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 73 + 41) & 255)); // known bytes
const server = createServer((_, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<p>probe</p>"); }).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const profile = mkdtempSync(join(tmpdir(), "cryptokey-probe-"));
const ctx = await chromium.launchPersistentContext(profile, { headless: true });
const page = await ctx.newPage();
await page.goto(`http://127.0.0.1:${server.address().port}/`);
const stored = await page.evaluate(async (bytes) => {
  const key = await crypto.subtle.importKey("raw", new Uint8Array(bytes), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  const db = await new Promise((r) => { const q = indexedDB.open("probe", 1); q.onupgradeneeded = () => q.result.createObjectStore("s"); q.onsuccess = () => r(q.result); });
  await new Promise((r) => { const tx = db.transaction("s", "readwrite"); tx.objectStore("s").put(key, "k"); tx.oncomplete = r; });
  const back = await new Promise((r) => { const q = db.transaction("s").objectStore("s").get("k"); q.onsuccess = () => r(q.result); });
  let exported = "refused";
  try { await crypto.subtle.exportKey("raw", back); exported = "allowed"; } catch {}
  return { extractable: back.extractable, exported };
}, [...raw]);
await ctx.close(); server.close();
const walk = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const hits = walk(profile).filter((f) => readFileSync(f).includes(raw)).map((f) => f.slice(profile.length + 1));
rmSync(profile, { recursive: true, force: true });
console.log(JSON.stringify({ stored, keyBytesFoundOnDiskIn: hits }, null, 1));
