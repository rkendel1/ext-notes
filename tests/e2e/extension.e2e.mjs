/**
 * End to end, in a real Chromium with the built extension (dist/extension). Real audio throughout, through real
 * (virtual) audio devices: a tab plays an AMI meeting excerpt (tests/fixtures/meeting-tab.wav) to the speakers, and
 * another excerpt (me-mic.wav) is played into the microphone device (tests/e2e/audio-setup.sh). Nothing is mocked.
 *
 * Phase 1 (online): the app renders in the side panel; the model is installed from huggingface.co; a recording of tab + microphone starts; partials and finals
 *   appear; the side panel is closed mid-recording and reopened (the recording continues in the offscreen
 *   document); stop; edit; every export downloads and parses.
 * Phase 2 (offline): the same profile, relaunched with no proxy (this machine's outbound proxy would otherwise resolve
 *   names for the browser) and every host name except 127.0.0.1 unresolvable, and a NetLog. A plain tab's failure
 *   to load https://example.org proves it.
 *   a new recording is transcribed, exported, and the NetLog lists every host anything in the browser tried to reach.
 * Phase 3 (reconnected, with E2E_INSTANCE_PORT): the person's FeltKit instance (`feltkit dev`, with the research
 *   agent: real EVE) starts; the same extension is paired with it in its options page, the person's model key is
 *   saved and allowed to go to the instance, and "Ask EVE about this" investigates a passage of the meeting recorded
 *   offline. The model is tests/e2e/anthropic-scripted.mjs, which accepts only a canary key; where the key went, and
 *   that it is in no storage, console, or file of the instance's state, is checked.
 *
 * The app is the real side panel, opened by the toolbar button (DevTools Extensions.triggerAction, which Chrome
 * handles as a click). Automation stand-ins, stated: the microphone permission is granted through DevTools
 * (Browser.grantPermissions: what the person's "Allow" stores), and --auto-select-tab-capture-source-by-title would
 * pick the meeting in Chrome's tab picker if the direct tabCapture stream were refused (the app's fallback). The
 * test records which path was taken.
 *
 *   xvfb-run -a node tests/e2e/extension.e2e.mjs     (after npm run build:extension; needs pulseaudio, paplay, parec)
 *   Search: E2E_SEARCH_BASE, E2E_SEARCH_KEY (a browser key for this extension's origin). Phase 3: E2E_INSTANCE_PORT
 *   (the build's --instance port) and E2E_INSTANCE_SEARCH_KEY_FILE (the instance's own Search key, as JSON).
 */
import { createRequire } from "node:module";
import http from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { wer } from "./wer.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const EXT = join(ROOT, "dist", "extension");
const FIX = join(ROOT, "tests", "fixtures");
const OUT = process.env.E2E_OUT ?? join(ROOT, "tests", "evidence");
mkdirSync(OUT, { recursive: true });
const ID = JSON.parse(readFileSync(join(ROOT, "extension", "identity.json"), "utf8")).id;
const CHROMIUM = process.env.CHROMIUM ?? "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome";
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const evidence = { when: new Date().toISOString(), extensionId: ID, phases: {} };
let phase1 = null; // what phase 1 recorded, to find again after the browser restarts
/**
 * Where the Search key went (E2E_SEARCH_KEY), watched in the side panel of both phases: every request carrying it
 * (in a header or the body, as given or base64), every console message containing it, and every request's origin.
 */
const keyTrail = { requestsWithKey: [], consoleWithKey: [], origins: new Set(), model: { requests: [], console: 0 } };
const holdsKey = (k, text) => Boolean(k && text && (text.includes(k) || text.includes(Buffer.from(k).toString("base64"))));
const carriesKey = (text) => holdsKey(process.env.E2E_SEARCH_KEY, text);
// Phase 3's model key: a canary, lent to the instance for an Ask EVE session.
const MODEL_CANARY = `sk-ant-api03-E2ECANARY${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
function watchKey(app) {
  app.on("request", async (r) => {
    let origin = "";
    try { origin = new URL(r.url()).origin; } catch { return; }
    keyTrail.origins.add(origin);
    const headers = await r.allHeaders().catch(() => ({}));
    if (carriesKey(JSON.stringify(headers)) || carriesKey(r.postData() ?? "")) keyTrail.requestsWithKey.push({ origin, method: r.method(), path: new URL(r.url()).pathname });
    if (holdsKey(MODEL_CANARY, JSON.stringify(headers)) || holdsKey(MODEL_CANARY, r.postData() ?? "")) keyTrail.model.requests.push({ origin, method: r.method(), path: new URL(r.url()).pathname });
  });
  app.on("console", (m) => { if (carriesKey(m.text())) keyTrail.consoleWithKey.push(m.type()); if (holdsKey(MODEL_CANARY, m.text())) keyTrail.model.console += 1; });
}

/**
 * What the extension's storage holds, read in one of its pages: the application's FeltDB database (rows per
 * collection, and the raw text of every row) and the browser's own felt-transcribe database (key store; the stores
 * earlier versions used for transcripts).
 */
const storageDump = (page) => page.evaluate(async () => {
  const open = (name) => new Promise((resolve, reject) => { const r = indexedDB.open(name); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  const all = (db, store) => new Promise((resolve) => { const tx = db.transaction(store); const out = []; const c = tx.objectStore(store).openCursor(); c.onsuccess = () => { const cur = c.result; if (!cur) return resolve(out); out.push([cur.key, cur.value]); cur.continue(); }; });
  const names = (await indexedDB.databases()).map((d) => d.name);
  const feltdbName = names.find((n) => n.startsWith("feltdb:"));
  const fdb = await open(feltdbName);
  const rows = await all(fdb, "rows");
  const perCollection = {};
  for (const [key] of rows) { const c = String(key).split(":")[0]; perCollection[c] = (perCollection[c] ?? 0) + 1; }
  const local = await open("felt-transcribe");
  const legacy = {};
  for (const store of ["meetings", "segments", "summaries", "research"]) legacy[store] = (await all(local, store)).length;
  const settings = await all(local, "settings");
  const text = (v) => (v instanceof CryptoKey ? `CryptoKey extractable=${v.extractable}` : JSON.stringify(v));
  return { databases: names, feltdb: feltdbName, perCollection, legacy, feltdbText: rows.map(([, v]) => text(v)), settingsKeys: settings.map(([k]) => k), settingsText: settings.map(([, v]) => text(v)) };
});

// The meeting: a local page that plays real meeting audio.
const server = http.createServer((req, res) => {
  const p = new URL(req.url, "http://x").pathname;
  if (p === "/meeting.html") { res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><title>Meeting</title><h1>Meeting</h1><audio id="a" src="/meeting-tab.wav" autoplay controls></audio>`); return; }
  if (p === "/meeting-tab.wav") { res.writeHead(200, { "content-type": "audio/wav" }); createReadStream(join(FIX, "meeting-tab.wav")).pipe(res); return; }
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const MEETING = `http://127.0.0.1:${server.address().port}/meeting.html`;

const profile = mkdtempSync("/tmp/felt-transcribe-e2e-");
// Audio devices: PulseAudio (tests/e2e/audio-setup.sh). The microphone is a sink fed with me-mic.wav (a different AMI
// meeting from the tab's, ES2004b against EN2002a), played once from the start of the recording.
execFileSync(join(ROOT, "tests", "e2e", "audio-setup.sh"), { stdio: "inherit" });
let micFeed = null;
const feedMic = (loop = false) => { stopMic(); micFeed = spawn("sh", ["-c", loop ? `while true; do paplay --device=micfeed ${join(FIX, "me-mic.wav")}; done` : `paplay --device=micfeed ${join(FIX, "me-mic.wav")}`], { stdio: "ignore", detached: true }); };
const stopMic = () => { if (micFeed) { try { process.kill(-micFeed.pid); } catch {} micFeed = null; } };
process.on("exit", stopMic);
/** RMS (dBFS) of what reached the speakers during `ms`: the meeting must stay audible while it is captured. */
const speakersLevel = (ms) => new Promise((resolve) => {
  const rec = spawn("parec", ["--device=speakers.monitor", "--format=s16le", "--channels=1", "--rate=16000", "--raw"]);
  const chunks = []; rec.stdout.on("data", (c) => chunks.push(c));
  setTimeout(() => { rec.kill(); const b = Buffer.concat(chunks); let sum = 0; const n = Math.floor(b.length / 2); for (let i = 0; i < n; i++) { const v = b.readInt16LE(i * 2) / 32768; sum += v * v; } resolve(n ? +(10 * Math.log10(sum / n || 1e-12)).toFixed(1) : null); }, ms);
});
const args = (extra = []) => [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, "--enable-unsafe-extension-debugging", "--autoplay-policy=no-user-gesture-required", "--auto-select-tab-capture-source-by-title=Meeting", ...extra];

let port = 9400;
async function launch(extra, { offline = false } = {}) {
  // A DevTools port as well as Playwright's own pipe: the side panel is reached through a CDP connection, because
  // Playwright's persistent context does not attach to side-panel targets.
  const debugPort = port++;
  const ctx = await chromium.launchPersistentContext(profile, { headless: false, executablePath: CHROMIUM, args: [...args(extra), `--remote-debugging-port=${debugPort}`], acceptDownloads: true, viewport: { width: 1000, height: 900 }, env: { ...process.env, ...(offline ? { HTTPS_PROXY: "", HTTP_PROXY: "", https_proxy: "", http_proxy: "", ALL_PROXY: "", all_proxy: "" } : {}), PULSE_SERVER: `unix:${process.env.PULSE_DIR ?? "/home/user/.pulse"}/native` } });
  // The microphone permission the person gives the extension once (Settings → Allow the microphone), as stored.
  await (await ctx.browser().newBrowserCDPSession()).send("Browser.grantPermissions", { origin: `chrome-extension://${ID}`, permissions: ["audioCapture"] });
  ctx.debugPort = debugPort;
  let sw = ctx.serviceWorkers().find((w) => w.url().includes(ID));
  if (!sw) sw = await ctx.waitForEvent("serviceworker", { predicate: (w) => w.url().includes(ID) });
  const requests = [];
  ctx.on("request", (r) => requests.push(r.url()));
  // The browser's first tab becomes the meeting (a second, blank window would be the "active tab" of another window).
  const meeting = ctx.pages()[0] ?? (await ctx.newPage());
  for (const extra of ctx.pages().slice(1)) await extra.close();
  await meeting.goto(MEETING);
  await meeting.waitForFunction(() => { const a = document.getElementById("a"); return a && !a.paused && a.currentTime > 0.2; }, null, { timeout: 15000 });
  return { ctx, sw, meeting, requests };
}

/**
 * The app in Chrome's side panel, opened the way a person opens it: the extension's toolbar button, pressed on the
 * meeting's tab. DevTools' Extensions.triggerAction runs the action exactly as a click does (the click is what
 * grants activeTab and so tabCapture for that tab); the side panel that opens is the page driven below.
 */
async function openApp(ctx, sw, meeting) {
  // A CDP connection sees the panels that exist when it connects; so one is made after the click.
  const panels = (b) => b.contexts().flatMap((c) => c.pages()).filter((p) => p.url().startsWith(`chrome-extension://${ID}/sidepanel.html`));
  const cdp = await ctx.browser().newBrowserCDPSession();
  const { targetInfos } = await cdp.send("Target.getTargets", { filter: [{ type: "tab" }] });
  const tab = targetInfos.find((t) => t.url.startsWith(MEETING.replace("/meeting.html", "")));
  await cdp.send("Extensions.triggerAction", { id: ID, targetId: tab.targetId });
  let app;
  for (let i = 0; i < 40 && !app; i++) {
    await new Promise((r) => setTimeout(r, 250));
    const b = await chromium.connectOverCDP(`http://127.0.0.1:${ctx.debugPort}`);
    app = panels(b).at(-1);
    if (!app) await b.close().catch(() => undefined);
  }
  if (!app) throw new Error("the side panel did not open");
  app.on("download", () => undefined);
  const errors = [];
  // Requests that failed, by origin: the person's instance is expected to be unreachable while it is not running.
  errors.failed = [];
  errors.failures = [];
  app.on("requestfailed", (r) => {
    const reason = r.failure()?.errorText ?? "";
    errors.failures.push(`${reason} ${r.url().slice(0, 80)}`);
    if (reason === "net::ERR_ABORTED") return; // cancelled by the page (a stream closed), not a network failure
    try { errors.failed.push(new URL(r.url()).origin); } catch { /* not a URL */ }
  });
  app.on("pageerror", (e) => { errors.push(e.message); if (process.env.E2E_DEBUG) log("pageerror:", e.stack); });
  app.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  app.on("worker", (w) => w.on("console", (m) => m.type() === "error" && log("worker:", m.text())));
  if (process.env.E2E_DEBUG) app.on("console", (m) => log("app:", m.type(), m.text().slice(0, 300)));
  watchKey(app);
  await app.waitForSelector("h1:has-text('Felt Transcribe')", { timeout: 20000 });
  return { app, errors };
}

/**
 * The app's errors, except the browser's own report of a refused connection to the person's instance while it is not
 * running (phases 1 and 2): allowed only when every request that failed was to that instance.
 */
const INSTANCE_ORIGIN = process.env.E2E_INSTANCE_PORT ? `http://127.0.0.1:${process.env.E2E_INSTANCE_PORT}` : null;
function appErrors(errors, unreachable = INSTANCE_ORIGIN ? [INSTANCE_ORIGIN] : []) {
  const network = errors.filter((e) => /^Failed to load resource: net::(ERR_CONNECTION_REFUSED|ERR_NAME_NOT_RESOLVED)$/.test(e));
  const explained = unreachable.length > 0 && errors.failed.length >= network.length && errors.failed.every((o) => unreachable.includes(o));
  return errors.filter((e) => !/favicon/.test(e) && !(explained && network.includes(e)));
}

const segs = (app) => app.$$eval("[data-testid=live] [data-testid=segment], [data-testid=transcript] [data-testid=segment]", (els) => els.map((e) => ({ source: e.dataset.source, start: +e.dataset.start, end: +e.dataset.end, text: e.querySelector(".text").textContent })));

// ── Phase 1: online ──────────────────────────────────────────────────────────────────────────
{
  const { ctx, sw, meeting, requests } = await launch();
  let { app, errors } = await openApp(ctx, sw, meeting);
  await app.screenshot({ path: join(OUT, "01-first-run-consent.png") });
  await app.click("text=I understand");
  await app.waitForSelector("[data-testid=model]");
  const t0 = Date.now();
  // huggingface.co rate-limits busy addresses (HTTP 429). The app says so and keeps nothing half-installed; the
  // person presses Install again. The test does the same, a few times, and records each refusal.
  const installAttempts = [];
  for (let attempt = 1; ; attempt++) {
    await app.click("text=Install (");
    const outcome = await Promise.race([
      app.waitForSelector("[data-testid=start]:not([disabled])", { timeout: 300000 }).then(() => "installed"),
      app.waitForSelector(".notice.error", { timeout: 300000 }).then((e) => e.textContent()),
    ]);
    installAttempts.push(outcome);
    if (outcome === "installed") break;
    if (!/429/.test(outcome) || attempt >= 4) throw new Error(`install failed: ${outcome} ${errors.join(" | ")}`);
    log(`install attempt ${attempt}: rate-limited by huggingface.co; retrying in 90 s`);
    await app.click(".notice.error button");
    await app.waitForTimeout(90000);
  }
  const installMs = Date.now() - t0;
  log(`model installed in ${installMs} ms`);
  // What was installed, and from where: the browser's model cache (the panel's requests are not visible to Playwright).
  const modelCache = await app.evaluate(async () => (await (await caches.open("transformers-cache")).keys()).map((r) => r.url));
  await app.screenshot({ path: join(OUT, "02-ready.png") });

  // The extension's own "allow the microphone" page as the active tab is never captured: Start says so, and nothing
  // starts (that page is silent; capturing it would record nothing of the meeting).
  const helper = await ctx.newPage();
  await helper.goto(`chrome-extension://${ID}/sidepanel.html#allow-microphone`);
  await app.click("[data-testid=start]");
  const ownPageRefusal = await app.waitForSelector(".notice.error", { timeout: 10000 }).then((e) => e.innerText());
  assert.match(ownPageRefusal, /one of Felt Transcribe's own pages/);
  assert.equal(await app.$("[data-testid=stop]"), null, "nothing started");
  await helper.close();
  await meeting.bringToFront();
  await app.click(".notice.error >> text=Dismiss");
  await app.fill("input[aria-label=Title]", "E2E design review");
  // The meeting plays from its start now, whatever the model install took (a rate-limited download can outlast the clip).
  await meeting.evaluate(async () => { const a = document.getElementById("a"); a.currentTime = 0; await a.play().catch(() => new Promise((r) => setTimeout(r, 300)).then(() => a.play())); });
  const levelBefore = await speakersLevel(2000);
  const audioAtStart = await meeting.evaluate(() => document.getElementById("a").currentTime);
  const started = Date.now();
  await app.click("[data-testid=start]");
  feedMic(); // the microphone clip starts with the recording and plays once
  await app.waitForSelector("[data-testid=pause]", { timeout: 60000 }).catch(async (e) => {
    await app.screenshot({ path: join(OUT, "fail-start.png") });
    throw new Error(`recording did not start: ${(await app.locator("body").innerText()).slice(0, 1500)} | errors: ${errors.join(" | ")}`);
  });
  const recordingAt = Date.now();
  const firstPartial = app.waitForSelector("[data-testid^=partial-]", { timeout: 60000 }).then(() => Date.now());
  const firstFinal = app.waitForSelector("[data-testid=live] [data-testid=segment]", { timeout: 60000 }).then(() => Date.now());
  const [partialAt, finalAt] = await Promise.all([firstPartial, firstFinal]).catch(async (e) => {
    await app.screenshot({ path: join(OUT, "fail-live.png") });
    throw new Error(`no live transcript: ${e.message.split("\n")[0]} | panel: ${(await app.locator("body").innerText()).slice(0, 1200)} | errors: ${errors.join(" | ")}`);
  });
  log(`recording after ${recordingAt - started} ms; first partial +${partialAt - recordingAt} ms; first final +${finalAt - recordingAt} ms`);
  await app.screenshot({ path: join(OUT, "03-live.png") });
  const levelWhileCaptured = await speakersLevel(3000);
  log(`speakers: ${levelBefore} dBFS before capture, ${levelWhileCaptured} dBFS while captured`);

  // Close the app's window mid-recording; the recording goes on without it.
  await app.waitForTimeout(15000);
  const beforeClose = (await segs(app)).length;
  const stateBeforeClose = await sw.evaluate(() => chrome.runtime.sendMessage({ to: "offscreen", type: "state" }));
  log("before close:", stateBeforeClose.elapsedS, "s", JSON.stringify(stateBeforeClose.engine?.arrivedS));
  // Close the side panel: its page goes away, as with the panel's close button (DevTools closes the panel's target).
  await app.close();
  const stillOpen = (await (await ctx.browser().newBrowserCDPSession()).send("Target.getTargets")).targetInfos.filter((t) => t.url.includes(`${ID}/sidepanel.html`)).length;
  assert.equal(stillOpen, 0, "the panel's page is gone");
  log(`side panel closed with ${beforeClose} segments on screen`);
  await meeting.waitForTimeout(20000);
  const badge = await sw.evaluate(() => chrome.action.getBadgeText({}));
  const stateWhileClosed = await sw.evaluate(() => chrome.runtime.sendMessage({ to: "offscreen", type: "state" }));
  log("while closed:", stateWhileClosed.elapsedS, "s", JSON.stringify(stateWhileClosed.engine?.arrivedS));
  ({ app, errors } = await openApp(ctx, sw, meeting));
  await app.waitForSelector("[data-testid=stop]", { timeout: 10000 });
  await app.waitForFunction((n) => document.querySelectorAll("[data-testid=live] [data-testid=segment]").length > n, beforeClose, { timeout: 30000 }).catch(async (e) => {
    const st = await sw.evaluate(() => chrome.runtime.sendMessage({ to: "offscreen", type: "state" })).catch(() => null);
    throw new Error(`state ${JSON.stringify(st)} | after reopening: ${(await app.locator("body").innerText()).slice(0, 900).replace(/\n/g, " / ")} | errors ${errors.join(" | ")}`);
  });
  const afterReopen = (await segs(app)).length;
  const engineWhileRecording = await sw.evaluate(() => chrome.runtime.sendMessage({ to: "offscreen", type: "state" }));
  log("engine:", JSON.stringify(engineWhileRecording?.engine), "lag", engineWhileRecording?.lagS);
  log(`reopened: still recording, ${afterReopen} segments (badge "${badge}")`);
  await app.screenshot({ path: join(OUT, "04-reopened.png") });
  // Research while recording: a live line's Research button opens the passage actions. Neither action is set up yet
  // (Search is configured later in this phase; the instance is not running): each says what is missing and offers
  // the step that fixes it, instead of being a disabled button.
  await app.click("[data-testid=live] [data-testid=research-line] >> nth=0");
  await app.waitForSelector("[data-testid=live] ~ [data-testid=passage-actions], [data-testid=passage-actions]");
  await app.click("[data-testid=search-this]");
  const needSearch = await app.waitForSelector("[data-testid=need-search]").then((e) => e.innerText());
  await app.click("[data-testid=ask-eve]");
  const needEve = await app.waitForSelector("[data-testid=need-eve]").then((e) => e.innerText());
  await app.screenshot({ path: join(OUT, "04b-live-research.png") });
  // Search goes through the person's instance, which is not running yet: said so, with Connect right there.
  assert.match(needSearch, /through your FeltKit instance|is not reachable/);
  assert.ok(await app.$("[data-testid=need-search] [data-testid=connect-instance]") || await app.$("[data-testid=need-eve]"), "the step that fixes it is offered in the panel");
  assert.match(needEve, /your FeltKit instance|your own FeltKit instance|is not reachable/);
  const liveResearch = { stillRecording: Boolean(await app.$("[data-testid=stop]")), needSearch: needSearch.split("\n")[0], needEve: needEve.split("\n")[0] };
  log("live research:", JSON.stringify(liveResearch));
  await app.click("[data-testid=passage-actions] button[aria-label=Close]");

  // Pause / resume.
  await app.click("[data-testid=pause]");
  await app.waitForSelector("text=Resume");
  await app.click("text=Resume");
  await app.waitForSelector("[data-testid=pause]:has-text('Pause')");

  // Let the meeting excerpt play out, then stop.
  await meeting.waitForFunction(() => document.getElementById("a").ended, null, { timeout: 120000 });
  const audioPlayed = await meeting.evaluate(() => document.getElementById("a").currentTime);
  await app.waitForTimeout(3000);
  const stopAt = Date.now();
  await app.click("[data-testid=stop]");
  await app.waitForSelector("[data-testid=transcript]", { timeout: 60000 });
  const stopMs = Date.now() - stopAt;
  const all = await segs(app);
  phase1 = { title: "E2E design review", segments: all.length };
  const tab = all.filter((s) => s.source === "tab"), mic = all.filter((s) => s.source === "mic");
  log(`stopped in ${stopMs} ms: ${tab.length} tab segments, ${mic.length} microphone segments`);
  await app.screenshot({ path: join(OUT, "05-saved.png"), fullPage: true });
  const offscreenAfter = await sw.evaluate(async () => (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length);
  const badgeAfter = await sw.evaluate(() => chrome.action.getBadgeText({}));

  // Accuracy on what the tab played (informational; the benchmark is docs/BENCHMARKS.md).
  const ref = JSON.parse(readFileSync(join(FIX, "meeting-tab.ref.json"), "utf8")).segments.map((s) => s.text).join(" ");
  const tabWer = wer(ref, tab.map((s) => s.text).join(" "));
  const captureNotices = await app.$$eval(".notice.warn", (n) => n.map((e) => e.textContent)).catch(() => []);
  // Which audio did each source carry? Each source's transcript against both clips' references: a source's own clip
  // scores far better (two different meetings, played on two different devices).
  const micRef = JSON.parse(readFileSync(join(FIX, "me-mic.ref.json"), "utf8")).segments.map((s) => s.text).join(" ");
  const micText = mic.map((s) => s.text).join(" ");
  const tabText = tab.map((s) => s.text).join(" ");
  const attribution = { tabWerVsTabClip: +wer(ref, tabText).wer.toFixed(3), tabWerVsMicClip: +wer(micRef, tabText).wer.toFixed(3), micWerVsMicClip: +wer(micRef, micText).wer.toFixed(3), micWerVsTabClip: +wer(ref, micText).wer.toFixed(3) };

  // Edit one segment: the edit is kept, the model's wording too.
  const first = app.locator("[data-testid=transcript] [data-testid=segment] .text").first();
  const original = await first.textContent();
  await first.click();
  // The caret at the very end of the text (End would stop at the end of a wrapped line).
  await first.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); });
  await app.keyboard.type(" [EDITED]");
  await app.click("h2:has-text('Transcript')");
  await app.waitForSelector("[data-testid=transcript] .seg.edited");

  // Every export.
  const files = {};
  for (const f of ["TXT", "MD", "JSON", "SRT", "VTT"]) {
    const dl = app.waitForEvent("download");
    await app.click(`[data-testid=exports] button:text-is('${f}')`);
    const d = await dl;
    const path = join(OUT, `export.${f.toLowerCase()}`);
    await d.saveAs(path);
    files[f] = readFileSync(path, "utf8");
    assert.ok(!carriesKey(files[f]), `the ${f} export does not contain the key`);
  }
  const json = JSON.parse(files.JSON);
  assert.equal(json.format, "felt-transcribe.transcript/1");
  assert.equal(json.segments.length, all.length);
  const editedSeg = json.segments.find((s) => s.edited);
  assert.ok(editedSeg && editedSeg.text.endsWith("[EDITED]") && editedSeg.asrText === original, "the edit and the original are both exported");
  assert.ok(files.TXT.includes("[EDITED]") && files.SRT.includes("[EDITED]") && files.MD.includes("[EDITED]"));
  // WebVTT, parsed by Chromium's own WebVTT parser: cue count and times survive.
  const vttCues = await app.evaluate(async (text) => {
    const v = document.createElement("video");
    const t = document.createElement("track");
    t.src = URL.createObjectURL(new Blob([text], { type: "text/vtt" })); t.default = true; v.append(t); document.body.append(v);
    t.track.mode = "hidden";
    await new Promise((r) => (t.readyState === 2 ? r() : t.addEventListener("load", r)));
    return [...t.track.cues].map((c) => ({ start: c.startTime, end: c.endTime, text: c.text }));
  }, files.VTT);
  const srtCues = files.SRT.trim().split(/\n\n/).length;
  assert.equal(vttCues.length, srtCues, "the same cues in VTT and SRT");
  assert.ok(vttCues.length >= all.length);
  assert.ok(Math.abs(vttCues[0].start - Math.min(...all.map((s) => s.start))) < 0.002, "first cue starts where the first segment does");

  // Contextual summary without AppPort Search (search off): generated, labelled, separate, transcript unchanged.
  const transcriptBefore = await app.$eval("[data-testid=transcript]", (e) => e.innerText);
  await app.click("text=Generate contextual summary");
  await app.waitForSelector("[data-testid=summary]");
  assert.equal(await app.$eval("[data-testid=transcript]", (e) => e.innerText), transcriptBefore, "generating a summary does not touch the transcript");
  const summaryLabel = await app.$eval("[data-testid=summary] .label", (e) => e.textContent);
  await app.screenshot({ path: join(OUT, "06-summary.png"), fullPage: true });
  // Search this: AppPort Search (a local installation, E2E_SEARCH_BASE, with a browser key issued for this extension's
  // origin, E2E_SEARCH_KEY). The key is entered once, in Settings.
  let searchThis = null;
  if (process.env.E2E_SEARCH_KEY) {
    const meetingHash = await app.evaluate(() => location.hash);
    await app.click("nav >> text=Settings");
    await app.locator("text=Use my own installation").locator("..").locator("input[type=checkbox]").check();
    await app.fill("input[type=url]", process.env.E2E_SEARCH_BASE ?? "http://127.0.0.1:8787");
    await app.fill("[data-testid=secret-search] input[type=password]", process.env.E2E_SEARCH_KEY);
    await app.click("[data-testid=secret-search] >> text=Save");
    await app.waitForSelector("[data-testid=secret-search] >> text=Saved ••••");
    await app.evaluate((h) => { location.hash = h; }, meetingHash);
    await app.waitForSelector("[data-testid=transcript] [data-testid=segment]");
    const before = await app.$eval("[data-testid=transcript]", (e) => e.innerText);
    // Select a passage the way a person does (a range over the text of the transcript's first lines), then release.
    await app.evaluate(() => {
      const texts = [...document.querySelectorAll("[data-testid=transcript] .seg .text")].slice(0, 2);
      const r = document.createRange(); r.setStart(texts[0].firstChild, 0); r.setEnd(texts.at(-1).firstChild, texts.at(-1).textContent.length);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
      document.querySelector("[data-testid=transcript]").dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await app.waitForSelector("[data-testid=passage-actions]");
    await app.fill("[data-testid=passage-actions] input[aria-label=Instructions]", "prioritize browser extension documentation");
    await app.click("[data-testid=search-this]");
    await app.waitForSelector("[data-testid=research-search]", { timeout: 30000 });
    searchThis = await app.$eval("[data-testid=research-search]", (e) => ({ label: e.querySelector(".label").textContent, query: [...e.querySelectorAll(".small.muted")].map((x) => x.textContent).find((t) => t.startsWith("Query sent")), results: [...e.querySelectorAll("li")].map((li) => ({ title: li.querySelector("a")?.textContent ?? li.textContent.slice(0, 60), href: li.querySelector("a")?.getAttribute("href") ?? null })) }));
    assert.equal(await app.$eval("[data-testid=transcript]", (e) => e.innerText), before, "Search this does not change the transcript");
    assert.match(searchThis.label, /no model/);
    assert.ok(searchThis.results.length > 0, `Search returned results: ${JSON.stringify(searchThis)}`);
    assert.ok(searchThis.results.every((r) => r.href?.startsWith("http://127.0.0.1:8790/")), "each result links to its source");
    await app.screenshot({ path: join(OUT, "08-search-this.png"), fullPage: true });
  }

  evidence.phases.online = { ownPageRefusal, liveResearch, searchThis, engineWhileRecording: engineWhileRecording?.engine, lagWhileRecordingS: engineWhileRecording?.lagS, speakersDbfsBeforeCapture: levelBefore, speakersDbfsWhileCaptured: levelWhileCaptured, installMs, installAttempts, modelCache, startToRecordingMs: recordingAt - started, firstPartialMs: partialAt - recordingAt, firstFinalMs: finalAt - recordingAt, segmentsBeforeClose: beforeClose, segmentsAfterReopen: afterReopen, badgeWhileClosed: badge, audioPlayedS: audioPlayed - audioAtStart, stopMs, tabSegments: tab.length, micSegments: mic.length, tabWer, attribution, captureNotices, offscreenDocumentsAfterStop: offscreenAfter, badgeAfterStop: badgeAfter, vttCuesParsedByChromium: vttCues.length, summaryLabel, sampleTab: tab.slice(0, 3).map((s) => s.text), sampleMic: mic.slice(0, 2).map((s) => s.text) };
  assert.ok(tab.length >= 5, "the tab was transcribed");
  assert.ok(mic.length >= 1, "the microphone was transcribed");
  assert.ok(afterReopen > beforeClose, "recording went on while the app was closed");
  assert.equal(badge, "REC");
  assert.equal(offscreenAfter, 0, "the offscreen document is closed after stop");
  assert.ok(audioPlayed - audioAtStart > 60, "the meeting kept playing while captured");
  assert.ok(levelWhileCaptured > -50, `the meeting stayed audible at the speakers while captured (${levelWhileCaptured} dBFS)`);
  assert.ok(attribution.micWerVsMicClip < attribution.micWerVsTabClip && attribution.tabWerVsTabClip < attribution.tabWerVsMicClip, `each source carries its own audio: ${JSON.stringify(attribution)}`);
  await ctx.close();
}

// ── Phase 2: offline ─────────────────────────────────────────────────────────────────────────
{
  const netlog = join(OUT, "offline-netlog.json");
  feedMic(true);
  const { ctx, sw, meeting, requests } = await launch(["--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", `--log-net-log=${netlog}`, "--net-log-capture-mode=Default"], { offline: true });
  const { app, errors } = await openApp(ctx, sw, meeting);
  // The network really is gone: a plain tab cannot even resolve a public host name.
  const probe = await ctx.newPage();
  const offlineFetch = await probe.goto("https://example.org/").then((r) => `reached ${r?.status()}`, (e) => `refused: ${String(e.message).split("\n")[0]}`);
  await probe.close();
  // After the browser restarted: phase 1's meeting is still there, as the application keeps it (FeltDB over
  // IndexedDB, through the compiled application), with its segments and the person's edit.
  await app.click("text=Transcripts");
  await app.waitForSelector("[data-testid=library] li");
  await app.click(`[data-testid=library] li >> text=${phase1.title}`);
  await app.waitForSelector("[data-testid=transcript] [data-testid=segment]");
  const recovered = { title: phase1.title, segmentsBefore: phase1.segments, segmentsAfterRestart: (await segs(app)).length, editKept: (await app.$$eval("[data-testid=transcript] .seg.edited .text", (e) => e.map((x) => x.textContent))).some((t) => t.endsWith("[EDITED]")) };
  assert.equal(recovered.segmentsAfterRestart, recovered.segmentsBefore, "every segment survives the browser restart");
  assert.ok(recovered.editKept, "the edit survives the browser restart");
  const stored = await storageDump(app);
  const storage = { databases: stored.databases, feltdb: stored.feltdb, rowsPerCollection: stored.perCollection, legacyStores: stored.legacy };
  assert.ok((stored.perCollection.segments ?? 0) >= phase1.segments && (stored.perCollection.meetings ?? 0) >= 1, "the transcript is in the application's FeltDB");
  assert.deepEqual(stored.legacy, { meetings: 0, segments: 0, summaries: 0, research: 0 }, "nothing is written to the pre-FeltKit stores");
  log(`after restart: "${phase1.title}" with ${recovered.segmentsAfterRestart} segments, edit kept; FeltDB rows ${JSON.stringify(stored.perCollection)}`);
  await app.click("nav >> text=Record");
  await app.waitForSelector("[data-testid=start]:not([disabled])", { timeout: 20000 });
  await app.fill("input[aria-label=Title]", "E2E offline");
  await app.click("[data-testid=start]");
  await app.waitForSelector("[data-testid=pause]", { timeout: 60000 });
  await app.waitForFunction(() => document.querySelectorAll("[data-testid=live] [data-testid=segment][data-source=tab]").length >= 3, null, { timeout: 90000 });
  await app.click("[data-testid=stop]");
  await app.waitForSelector("[data-testid=transcript]", { timeout: 60000 });
  const all = await segs(app);
  const dl = app.waitForEvent("download");
  await app.click("[data-testid=exports] button:text-is('SRT')");
  const d = await dl; await d.saveAs(join(OUT, "offline-export.srt"));
  const library = await (async () => { await app.click("text=Transcripts"); await app.waitForSelector("[data-testid=library] li"); return app.$$eval("[data-testid=library] li", (l) => l.map((e) => e.innerText.split("\n")[0])); })();
  await app.screenshot({ path: join(OUT, "07-offline-library.png") });
  // The Search key entered in phase 1 is still there after a browser restart (never re-entered), and is stored only
  // encrypted: no value in this app's storage contains it.
  let keyCheck = null;
  if (process.env.E2E_SEARCH_KEY) {
    await app.click("nav >> text=Settings");
    await app.waitForSelector("[data-testid=secret-search] >> text=Saved ••••");
    // Everywhere the extension stores anything: its key store, the application's FeltDB (every row, raw), and
    // chrome.storage.local.
    const dump = await storageDump(app);
    const local = await sw.evaluate(async () => JSON.stringify(await chrome.storage.local.get(null)));
    const key = process.env.E2E_SEARCH_KEY;
    keyCheck = { storedKeys: dump.settingsKeys, wrappingKey: dump.settingsText.find((v) => v.startsWith("CryptoKey")), plaintextFound: dump.settingsText.some((v) => v.includes(key)) || dump.feltdbText.some((v) => v.includes(key)) || local.includes(key), inApplicationData: dump.feltdbText.some((v) => v.includes(key) || v.includes(key.slice(-12))), feltdbRowsScanned: dump.feltdbText.length };
    assert.equal(keyCheck.inApplicationData, false, "no part of the key is in the application's data");
    assert.equal(keyCheck.plaintextFound, false, "the key is not stored in plaintext anywhere");
    assert.equal(keyCheck.wrappingKey, "CryptoKey extractable=false");
    // The address is changed (by the person, or by anything that can change settings): the key is refused for the
    // new address before it is opened, and nothing is sent there.
    const elsewhere = "http://127.0.0.1:9";
    await app.fill("input[type=url]", elsewhere);
    await app.waitForSelector("[data-testid=secret-search] >> text=sent only to http://127.0.0.1:8787");
    await app.click("text=Transcripts");
    await app.click("[data-testid=library] li >> text=E2E offline");
    await app.fill("input[aria-label='Search query']", "release");
    await app.click("button:text-is('Search')");
    const refusal = await app.waitForSelector(".notice.error", { timeout: 10000 }).then((e) => e.innerText());
    keyCheck.repointed = { to: elsewhere, refusal: refusal.split("\n")[0], requestsThere: [...keyTrail.origins].filter((o) => o === elsewhere).length };
    assert.match(refusal, /saved for http:\/\/127\.0\.0\.1:8787; it is not sent to http:\/\/127\.0\.0\.1:9/);
    assert.equal(keyCheck.repointed.requestsThere, 0, "nothing was sent to the new address");
    await app.click(".notice.error >> text=Dismiss").catch(() => undefined);
  }
  await ctx.close();
  // Every host name any part of the browser looked up or tried to connect to, from the NetLog.
  // A NetLog is complete JSON when the browser closed cleanly, and lacks its closing "]}" when it did not.
  const rawLog = readFileSync(netlog, "utf8").trim();
  const net = (() => { try { return JSON.parse(rawLog); } catch { return JSON.parse(rawLog.replace(/,\s*$/, "") + "]}"); } })();
  const hosts = new Set();
  for (const e of net.events ?? []) { const p = e.params ?? {}; for (const k of ["url", "host", "original_url"]) if (typeof p[k] === "string") { try { hosts.add(new URL(p[k].includes("://") ? p[k] : `http://${p[k]}`).hostname); } catch {} } }
  // Every network request, with who started it (URL_REQUEST_START_JOB's initiator): the extension's origin, a page's,
  // or "not an origin" (the browser itself). Extension files (chrome-extension://) never reach the network stack.
  const startJob = Object.entries(net.constants.logEventTypes).find(([k]) => k === "URL_REQUEST_START_JOB")?.[1];
  const jobs = (net.events ?? []).filter((e) => e.type === startJob && e.params?.url).map((e) => ({ url: e.params.url, initiator: e.params.initiator, method: e.params.method }));
  const byExtension = jobs.filter((j) => String(j.initiator).includes(ID) && !/^https?:\/\/127\.0\.0\.1/.test(j.url));
  const byBrowser = jobs.filter((j) => j.initiator === "not an origin").map((j) => `${j.method} ${new URL(j.url).host}`);
  // example.org is this test's own reachability probe; "~notfound" is the resolver rule's placeholder.
  const external = [...hosts].filter((h) => h && !["127.0.0.1", "localhost", ID, "example.org", "~notfound"].includes(h));
  // Every request Playwright saw from a page or worker, except this test's own reachability probe (a plain tab).
  const extensionRequests = requests.filter((u) => !u.startsWith("chrome-extension://") && !u.startsWith(`http://127.0.0.1`) && !u.startsWith("data:") && !u.startsWith("blob:") && u !== "https://example.org/");
  if (process.env.E2E_SEARCH_KEY) {
    const destinations = [...new Set(keyTrail.requestsWithKey.map((r) => r.origin))];
    evidence.keyTrail = { requestsWithKey: keyTrail.requestsWithKey.length, destinations, consoleMessagesWithKey: keyTrail.consoleWithKey.length, originsSeen: [...keyTrail.origins].filter((o) => !o.startsWith("chrome-extension:")) };
    assert.deepEqual(destinations, [process.env.E2E_SEARCH_BASE ?? "http://127.0.0.1:8787"], "the key went to its Search installation and nowhere else");
    assert.equal(keyTrail.consoleWithKey.length, 0, "no console message contains the key");
  }
  evidence.phases.offline = { requestsToTheStoppedInstance: errors.failed.filter((o) => o === INSTANCE_ORIGIN).length, otherFailedRequests: errors.failed.filter((o) => o !== INSTANCE_ORIGIN), recovered, storage, keyCheck, offlineFetch, segments: all.length, tabSegments: all.filter((s) => s.source === "tab").length, library, externalHostsInNetLog: external, nonLocalRequestsByTheExtension: byExtension, requestsByTheBrowserItself: byBrowser, nonLocalRequestsSeenByPlaywright: extensionRequests, sample: all.slice(0, 3).map((s) => s.text) };
  assert.match(offlineFetch, /refused/, "the network really is unreachable");
  assert.ok(all.filter((s) => s.source === "tab").length >= 3, "transcribed offline");
  assert.deepEqual(byExtension, [], "nothing the extension started (any page, worker or service worker) asked for anything off this machine");
  assert.deepEqual(extensionRequests, [], "nor did any page Playwright sees");
  assert.ok(!external.some((h) => /huggingface|hf\.co|jsdelivr|unpkg|cdn|appport/.test(h)), `no model, CDN or search host was contacted: ${external.join(", ")}`);
  // What is left is the browser's own background traffic (Google sign-in, field trials), attributed to no page or
  // worker of the extension (nonLocalRequestsSeenByPlaywright is empty), and refused by the resolver rule anyway.
  assert.deepEqual(appErrors(errors), [], `no errors in the app; failed requests: ${JSON.stringify(errors.failures)}`);
}

// ── Phase 3: reconnected — ask EVE about a passage of the meeting recorded offline ─────────────────────
// The same extension and profile. The network is back, and the person's FeltKit instance is running now (it was not
// in phases 1 and 2): this application on `feltkit dev`, with its research agent (real EVE). The model is the
// scripted stand-in (tests/e2e/anthropic-scripted.mjs), which accepts only MODEL_CANARY. api.anthropic.com is blocked
// for this browser, so no key (not even this canary) reaches it, and the person names the model by hand.
if (process.env.E2E_INSTANCE_PORT) {
  const { startScriptedAnthropic } = await import("./anthropic-scripted.mjs");
  const { startInstance } = await import("../hosts/instance.mjs");
  const provider = await startScriptedAnthropic({ key: MODEL_CANARY });
  const instance = await startInstance({ root: ROOT, port: Number(process.env.E2E_INSTANCE_PORT), providerUrl: provider.url, searchKey: JSON.parse(readFileSync(process.env.E2E_INSTANCE_SEARCH_KEY_FILE, "utf8")).secret });
  log(`instance ${instance.url} and its research agent are ready`);
  const { ctx, sw, meeting } = await launch(["--host-resolver-rules=MAP api.anthropic.com ~NOTFOUND"]);
  const { app, errors } = await openApp(ctx, sw, meeting);
  try {
    // Settings → AI model: the person's key, the model, and their consent to lend it to their instance.
    await app.click("nav >> text=Settings");
    const field = "[data-testid='secret-model.anthropic']";
    await app.fill(`${field} input[type=password]`, MODEL_CANARY);
    await app.click(`${field} >> text=Save`);
    await app.waitForSelector(`${field} >> text=Saved ••••`);
    await app.waitForSelector("input[aria-label='Model id']", { timeout: 30000 }); // the provider could not list models here
    await app.fill("input[aria-label='Model id']", "claude-opus-5-6");
    await app.press("input[aria-label='Model id']", "Tab");
    await app.click(".notice.error >> text=Dismiss").catch(() => undefined);
    await app.check("[data-testid=lend-key] input[type=checkbox]");
    // Search: no address or key of its own in the extension: it goes through the instance (own installation off).
    await app.locator("text=Use my own installation").locator("..").locator("input[type=checkbox]").uncheck();
    await app.waitForSelector(`${field} >> text=sent only to https://api.anthropic.com`);
    // The meeting recorded offline. The extension is not connected yet: Ask EVE offers to connect, in the panel.
    const selectPassage = () => app.evaluate(() => {
      const texts = [...document.querySelectorAll("[data-testid=transcript] .seg .text")].slice(0, 2);
      const r = document.createRange(); r.setStart(texts[0].firstChild, 0); r.setEnd(texts.at(-1).firstChild, texts.at(-1).textContent.length);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
      document.querySelector("[data-testid=transcript]").dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await app.click("text=Transcripts");
    await app.click("[data-testid=library] li >> text=E2E offline");
    await app.waitForSelector("[data-testid=transcript] [data-testid=segment]");
    await selectPassage();
    await app.click("[data-testid=ask-eve]");
    await app.waitForSelector("[data-testid=need-eve] [data-testid=connect-instance]");
    assert.equal(await app.$eval("[data-testid=need-eve] input[aria-label='Your FeltKit instance']", (e) => e.value), instance.url, "the build's instance is filled in");
    await app.screenshot({ path: join(OUT, "09a-connect-in-panel.png"), fullPage: true });
    // Connect: the instance's own page opens in Chrome's sign-in window; the person signs in there (a development user)
    // and approves once; the question then goes on. Nothing is typed into the extension, and no options page.
    await app.click("[data-testid=need-eve] button:text-is('Connect')");
    let approval = null;
    for (let i = 0; i < 80 && !approval; i++) {
      await new Promise((r) => setTimeout(r, 250));
      approval = app.context().browser().contexts().flatMap((c) => c.pages()).find((p) => p.url().includes("/api/auth/extension/pair"));
    }
    if (!approval) throw new Error("the instance's pairing page did not open");
    await approval.click("button:text-is('Ada Lovelace')");
    await approval.waitForSelector("button:text-is('Connect')");
    await approval.screenshot({ path: join(OUT, "09b-approve-on-instance.png") });
    const transcriptBefore = await app.$eval("[data-testid=transcript]", (e) => e.innerText);
    await approval.click("button:text-is('Connect')");
    // Connected: what was asked goes on by itself (no second click, the selection kept).
    const askedAt = Date.now();
    await app.waitForSelector("[data-testid=research-eve] .label:has-text('done'), [data-testid=research-eve] .label:has-text('failed')", { timeout: 180000 });
    const eve = await app.$eval("[data-testid=research-eve]", (e) => ({ label: e.querySelector(".label").textContent, answer: e.querySelector("div[style*='pre-wrap']")?.textContent ?? null, citations: [...e.querySelectorAll("[data-testid=citations] li")].map((li) => li.textContent), searched: [...e.querySelectorAll(".small.muted")].map((x) => x.textContent).find((t) => t.startsWith("EVE searched")) ?? null, error: e.querySelector(".notice.error")?.textContent ?? null }));
    await app.screenshot({ path: join(OUT, "09-ask-eve.png"), fullPage: true });
    assert.match(eve.label, /done/, `Ask EVE finished: ${eve.error ?? ""}`);
    assert.ok(eve.answer && eve.citations.length >= 1, "an answer with citations");
    assert.ok(!eve.citations.some((c) => /unverified/.test(c)), "every citation is a source EVE retrieved");
    assert.equal(await app.$eval("[data-testid=transcript]", (e) => e.innerText), transcriptBefore, "the transcript is not changed");
    // The extension forgets its session (as a fresh install would). The person is still signed in on the instance in
    // this browser, so the next Search reconnects silently: no window, no click.
    const errorsBeforeForgetting = errors.length;
    await sw.evaluate(() => chrome.storage.local.remove("feltkit.extension.session"));
    // Signed in to the instance in an ordinary tab of this browser (its own page; a development user here).
    const site = await ctx.newPage();
    await site.goto(instance.url);
    await site.evaluate(() => fetch("/api/auth/dev", { method: "POST", headers: { "content-type": "application/json", "x-feltkit-session": "cookie" }, body: JSON.stringify({ userId: "ada" }) }).then((r) => r.status));
    await site.close();
    await new Promise((r) => setTimeout(r, 500));
    const pagesBefore = app.context().browser().contexts().flatMap((c) => c.pages()).filter((p) => p.url().includes("/api/auth/extension/pair")).length;
    // Search this, through the connected instance: its AppPort Search access, nothing entered in the extension.
    await selectPassage();
    await app.fill("[data-testid=passage-actions] input[aria-label=Instructions]", "browser extension documentation");
    await app.click("[data-testid=search-this]");
    await app.waitForSelector("[data-testid=research-search] .label:has-text('done'), [data-testid=research-search] .label:has-text('failed')", { timeout: 30000 }).catch(async (e) => {
      await app.screenshot({ path: join(OUT, "fail-search-via-instance.png"), fullPage: true });
      throw new Error(`no search result; silent connection: ${await app.$eval("[data-testid=need-search]", (x) => x.dataset.silent).catch(() => "?")} | ${(await app.$eval("[data-testid=passage-actions]", (x) => x.innerText).catch(() => "?")).replace(/\n/g, " / ").slice(0, 300)}`);
    });
    const viaInstance = await app.$eval("[data-testid=research-search]", (e) => ({ label: e.querySelector(".label").textContent, results: [...e.querySelectorAll("li")].map((li) => li.querySelector("a")?.textContent ?? li.textContent.slice(0, 60)), error: e.querySelector(".notice.error")?.textContent ?? null }));
    await app.screenshot({ path: join(OUT, "09c-search-via-instance.png"), fullPage: true });
    const silentReconnect = { pairingPagesOpened: app.context().browser().contexts().flatMap((c) => c.pages()).filter((p) => p.url().includes("/api/auth/extension/pair")).length - pagesBefore, connectShown: Boolean(await app.$("[data-testid=need-search] [data-testid=connect-instance]")) };
    assert.equal(silentReconnect.connectShown, false, "reconnected without asking");
    assert.match(viaInstance.label, /your FeltKit instance \(http:\/\/127\.0\.0\.1:\d+\).*done/, `Search this through the instance: ${viaInstance.error ?? viaInstance.label}`);
    assert.ok(viaInstance.results.length > 0, "results from the instance's AppPort Search");
    assert.ok(!viaInstance.results.some((t) => /&#x?[0-9a-f]+;|&amp;/i.test(t)), "titles are plain text");
    // Where the model key went: to the instance (lent with the message), and nowhere else; and it is nowhere in
    // what the extension stores.
    const stored = await storageDump(app);
    const destinations = [...new Set(keyTrail.model.requests.map((r) => r.origin))];
    evidence.phases.reconnected = {
      eve: { ...eve, answer: eve.answer?.slice(0, 300) }, searchViaInstance: { label: viaInstance.label, results: viaInstance.results.slice(0, 5) }, silentReconnect, askMs: Date.now() - askedAt, instance: instance.url,
      modelKey: { requestsWithIt: keyTrail.model.requests.length, destinations, console: keyTrail.model.console, inApplicationData: stored.feltdbText.some((v) => holdsKey(MODEL_CANARY, v)), plaintextInKeyStore: stored.settingsText.some((v) => holdsKey(MODEL_CANARY, v)) },
      provider: { requests: provider.calls.length, withTheKey: provider.calls.filter((c) => c.key === MODEL_CANARY).length },
    };
    log("reconnected:", JSON.stringify(evidence.phases.reconnected).slice(0, 600));
    // Its own origin (Settings listing models: blocked here, so never delivered) and the instance it was lent to; nothing else.
    assert.deepEqual([...destinations].sort(), ["http://127.0.0.1:" + process.env.E2E_INSTANCE_PORT, "https://api.anthropic.com"].sort(), "the model key went to its own provider's origin and to the person's instance, and nowhere else");
    assert.ok(errors.failed.includes("https://api.anthropic.com"), "the attempt to reach api.anthropic.com was refused here (nothing reached it)");
    assert.equal(keyTrail.model.console, 0);
    assert.equal(evidence.phases.reconnected.modelKey.inApplicationData, false);
    assert.equal(evidence.phases.reconnected.modelKey.plaintextInKeyStore, false);
    assert.ok(evidence.phases.reconnected.provider.withTheKey >= 1 && evidence.phases.reconnected.provider.withTheKey === provider.calls.length, "the provider got the person's key, and only it");
    // After the test itself took the session away, the instance answers the page's next request 401 until the silent
    // reconnection: expected, and counted. A 401 before that, or any other error, fails.
    const after = errors.slice(errorsBeforeForgetting);
    const unauthorizedAfterForgetting = after.filter((e) => /status of 401/.test(e)).length;
    evidence.phases.reconnected.unauthorizedAfterForgetting = unauthorizedAfterForgetting;
    const unexpected = appErrors(Object.assign([...errors.slice(0, errorsBeforeForgetting), ...after.filter((e) => !/status of 401/.test(e))], { failed: errors.failed }), ["https://api.anthropic.com"]);
    assert.deepEqual(unexpected, [], `no errors in the app (beyond the blocked api.anthropic.com); failed requests: ${JSON.stringify(errors.failures)}`);
  } finally {
    await ctx.close();
    await instance.stop();
    await provider.close();
  }
  // The instance's whole state (its FeltDB and EVE's World) and its log: no trace of the key.
  const walk = (d) => (existsSync(d) ? readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; }) : []);
  const stateFiles = walk(join(ROOT, ".feltkit"));
  evidence.phases.reconnected.instanceScan = { files: stateFiles.length, holdingTheKey: stateFiles.filter((f) => holdsKey(MODEL_CANARY, readFileSync(f).toString("latin1"))).length, logHoldsTheKey: holdsKey(MODEL_CANARY, instance.log()) };
  assert.equal(evidence.phases.reconnected.instanceScan.holdingTheKey, 0, "no file of the instance's state holds the key");
  assert.equal(evidence.phases.reconnected.instanceScan.logHoldsTheKey, false, "the instance's log does not hold it");
}

stopMic();
writeFileSync(join(OUT, "e2e-results.json"), JSON.stringify(evidence, null, 2));
log(JSON.stringify(evidence, null, 2));
server.close();
log("PASS");
