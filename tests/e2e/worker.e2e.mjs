/**
 * The built recognition worker (dist/extension/assets/asr-worker-*.js) on its own, in Chromium: real meeting audio
 * fed in real time (100 ms chunks), every message it sends timestamped. Fails if it stops consuming audio, starves
 * finals, or falls behind. Independent of the extension's capture and messaging.
 *
 *   node tests/e2e/worker.e2e.mjs [seconds=60] [speed=1]
 */
import { createRequire } from "node:module";
import http from "node:http";
import { createReadStream, readdirSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
const { chromium } = createRequire(import.meta.url)("playwright-core");
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DIST = join(ROOT, "dist", "extension");
const seconds = Number(process.argv[2] ?? 60), speed = Number(process.argv[3] ?? 1);
const TYPES = { ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".onnx": "application/octet-stream", ".wav": "audio/wav", ".html": "text/html" };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p === "/page.html") { res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>worker</title>"); return; }
  // /hf/<model>/resolve/main/<file>: a local mirror of the model (huggingface.co rate-limits repeated test downloads).
  const mirror = /^\/hf\/(.+?)\/resolve\/main\/(.+)$/.exec(p);
  const file = mirror ? join(process.env.MODEL_MIRROR ?? "/home/user/assets/models", mirror[1], mirror[2]) : p.startsWith("/fixtures/") ? join(ROOT, "tests", p) : join(DIST, p);
  try { statSync(file); } catch { res.writeHead(404).end(); return; }
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }); createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/`;
const worker = readdirSync(join(DIST, "assets")).find((f) => f.startsWith("asr-worker-") && f.endsWith(".js"));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", headless: true });
const page = await browser.newPage();
page.on("pageerror", (e) => console.error("pageerror", e.message));
await page.goto(`${base}page.html`);
const result = await page.evaluate(async ({ base, worker, seconds, speed }) => {
  const b = await (await fetch(`${base}fixtures/meeting-tab.wav`)).arrayBuffer(); const v = new DataView(b); let o = 12, audio;
  while (o < b.byteLength) { const id = String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3)); const sz = v.getUint32(o + 4, true); if (id === "data") { audio = new Float32Array(sz / 2); for (let i = 0; i < audio.length; i++) audio[i] = v.getInt16(o + 8 + i * 2, true) / 32768; break; } o += 8 + sz; }
  audio = audio.subarray(0, seconds * 16000);
  const w = new Worker(`${base}assets/${worker}`, { type: "module" });
  const log = []; const t0 = performance.now();
  w.onmessage = ({ data }) => log.push({ t: +((performance.now() - t0) / 1000).toFixed(2), ...data, ...(data.type === "progress" ? {} : {}) });
  w.onerror = (e) => log.push({ t: (performance.now() - t0) / 1000, type: "onerror", message: e.message });
  w.postMessage({ type: "init", settings: { model: "onnx-community/moonshine-tiny-ONNX", runtimeBase: base, modelHost: `${base}hf/`, vadModelUrl: `${base}models/silero_vad_legacy.onnx`, offline: false, partialIntervalMs: 1000, maxUtteranceS: 20, agc: true } });
  await new Promise((r) => { const i = setInterval(() => { if (log.some((m) => m.type === "ready" || m.type === "error")) { clearInterval(i); r(); } }, 100); });
  const feedStart = performance.now();
  for (let i = 0; i < audio.length; i += 1600) {
    w.postMessage({ type: "audio", source: "tab", samples: audio.slice(i, i + 1600) });
    const due = feedStart + ((i + 1600) / 16000) * 1000 / speed;
    await new Promise((r) => setTimeout(r, Math.max(0, due - performance.now())));
  }
  w.postMessage({ type: "flush", source: "tab" });
  await new Promise((r) => { const i = setInterval(() => { if (log.some((m) => m.type === "flushed") || performance.now() - feedStart > (seconds / speed + 60) * 1000) { clearInterval(i); r(); } }, 200); });
  return { feedS: (performance.now() - feedStart) / 1000, log: log.filter((m) => m.type !== "progress") };
}, { base, worker, seconds, speed });
await browser.close(); server.close();
const finals = result.log.filter((m) => m.type === "final"), stats = result.log.filter((m) => m.type === "stats"), partials = result.log.filter((m) => m.type === "partial");
const summary = { audioS: seconds, speed, feedS: +result.feedS.toFixed(1), finals: finals.length, partials: partials.length, lastFinalEnd: finals.at(-1)?.end, flushed: result.log.some((m) => m.type === "flushed"), errors: result.log.filter((m) => m.type === "error" || m.type === "onerror"), stats: stats.map((s) => `${s.t}s arrived=${JSON.stringify(s.arrivedS)} vad=${s.vadMsPerAudioS} dec=${s.decodeMsPerAudioS} q=${s.finalsQueued}`), decodeMs: finals.map((f) => f.decodeMs) };
console.log(JSON.stringify(summary, null, 1));
mkdirSync(join(ROOT, "tests", "evidence"), { recursive: true });
writeFileSync(join(ROOT, "tests", "evidence", `worker-${seconds}s-x${speed}.json`), JSON.stringify({ summary, log: result.log }, null, 1));
assert.deepEqual(summary.errors, []);
assert.ok(summary.flushed, "every utterance finished");
assert.ok(summary.lastFinalEnd > seconds - 25, `finals reach the end of the audio (last ends at ${summary.lastFinalEnd}s of ${seconds}s)`);
console.log("PASS");
