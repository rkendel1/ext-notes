/**
 * Proof, with a canary key, that a model key a person lends EVE for a session reaches the provider and nothing else
 * (docs/CREDENTIALS.md, "Session-only secrets"). Everything here is the real thing except the model: a real FeltKit
 * instance (`feltkit dev`) running this application and its real EVE agent (@appport/eve on @appport/eve-world-feltdb),
 * FeltKit's own client, and the real AppPort Search; the model is tests/e2e/anthropic-scripted.mjs, which accepts only
 * the canary and echoes it back.
 *
 *   1. Ask EVE about a passage with the canary lent: EVE searches, answers, cites what it retrieved.
 *   2. A session with no model lent: refused at its model call; the provider is not called.
 *   3. Restart the instance: the first session's key is gone; its next message is refused the same way.
 *   4. The canary, raw and encoded, is searched for in: the instance's whole state directory (FeltDB, EVE's World,
 *      activity, sessions), the server's and the agent's logs, every response this script received, and the
 *      environment and command line of every process in the instance's tree. It must be found in none of them,
 *      and in every request the provider received.
 *
 *   SEARCH_KEY_FILE=… node tests/hosts/eve-canary.mjs      (AppPort Search on 127.0.0.1:8787; output: tests/evidence/eve-canary.json)
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@feltdb/feltkit/client";
import { startScriptedAnthropic } from "../e2e/anthropic-scripted.mjs";

const ROOT = new URL("../..", import.meta.url).pathname;
const PORT = Number(process.env.INSTANCE_PORT ?? 8771);
const URL_ = `http://127.0.0.1:${PORT}`;
const CANARY = `sk-ant-api03-CANARY${randomBytes(18).toString("hex")}`;
const forms = [CANARY, Buffer.from(CANARY).toString("base64").replace(/=+$/, ""), Buffer.from(CANARY).toString("base64url"), encodeURIComponent(CANARY), CANARY.slice(13, 45)];
const holds = (text) => forms.some((f) => text.includes(f));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const evidence = { when: new Date().toISOString(), instance: URL_ };
const responses = [];

const searchKey = JSON.parse(readFileSync(process.env.SEARCH_KEY_FILE ?? "/home/user/assets/search/key.json", "utf8")).secret;
const provider = await startScriptedAnthropic({ key: CANARY });

import { startInstance as launchInstance } from "./instance.mjs";
let server = null;
let serverLog = "";
let instance = null;
async function startInstance() {
  instance = await launchInstance({ root: ROOT, port: PORT, providerUrl: provider.url, searchKey });
  server = { pid: instance.pid };
  return instance.signIn();
}
async function stopInstance() {
  if (!instance) return;
  await instance.stop();
  serverLog += instance.log();
  instance = null;
  server = null;
}
const clientFor = (token) => {
  let held = token;
  const recordingFetch = async (input, init) => {
    const res = await fetch(input, init);
    const copy = res.clone();
    void copy.text().then((t) => responses.push(t), () => undefined);
    return res;
  };
  return createClient({ url: URL_, session: "bearer", tokens: { get: () => held, set: (v) => { held = v; } }, fetch: recordingFetch });
};
const waitFor = (agent, sessionId, done, ms = 180_000) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => { stop(); reject(new Error(`no outcome in ${ms} ms`)); }, ms);
  const stop = agent.follow(sessionId, (facts) => { if (done(facts)) { clearTimeout(timer); stop(); resolve(facts); } }, (e) => { clearTimeout(timer); stop(); reject(e); });
});
const settledTurns = (facts) => facts.filter((f) => f.type === "turn.settled");
const descendants = (pid) => { try { return execFileSync("ps", ["-o", "pid=", "--ppid", String(pid)], { encoding: "utf8" }).split("\n").map((s) => s.trim()).filter(Boolean).flatMap((p) => [p, ...descendants(p)]); } catch { return []; } };

const passage = "we should ship the browser extension as a FeltKit host so the application runs locally";
const message = [
  "Understand the passage in its meeting context. Use AppPort/Search to discover and retrieve relevant information. Analyze the evidence, synthesize findings, explain implications and uncertainties, and return a useful answer with citations.",
  "", "Meeting: Canary proof", "Passage (1:01–1:04):", `"""${passage}"""`, "", "Transcript before it:", `"""the runtime works offline"""`, "Transcript after it:", `"""agreed"""`,
].join("\n");

try {
  log("starting the instance (feltkit dev) and its research agent");
  let token = await startInstance();
  let client = clientFor(token);
  const agent = () => client.agent("research");
  await agent().activate();

  // 1. Asked with the canary lent.
  const model = { provider: "anthropic", model: "claude-opus-5-6", key: CANARY };
  const { sessionId } = await agent().start(message, { model });
  log(`session ${sessionId}: asked with the canary lent`);
  const facts = await waitFor(agent(), sessionId, (f) => settledTurns(f).length >= 1);
  const calls = facts.filter((f) => f.type === "call.requested").map((f) => ({ tool: f.data?.capability?.name, input: f.data?.input }));
  const answer = facts.filter((f) => f.type === "call.settled").map((f) => f.data?.output).find((o) => o && (o.answer || o.value?.answer));
  const reply = facts.filter((f) => f.type === "content.completed" && f.data?.phase === "reply").map((f) => String(f.data.value)).join(" ");
  evidence.asked = { sessionId, tools: calls.map((c) => c.tool), searches: calls.filter((c) => c.tool === "research_search").map((c) => c.input?.q), answer: answer?.answer ?? answer?.value?.answer ?? null, citations: (answer?.citations ?? answer?.value?.citations ?? []).length, reply, turn: settledTurns(facts).at(-1)?.data?.outcome };
  log("asked:", JSON.stringify(evidence.asked).slice(0, 400));
  if (!evidence.asked.answer) throw new Error(`EVE reported no answer: ${JSON.stringify(facts.slice(-6)).slice(0, 1500)}`);
  if (!/\[redacted\]/.test(reply)) throw new Error(`the provider's echo of the key was not seen redacted in the reply: ${reply}`);

  // 2. A session with no model lent: refused at the model call, and the provider never called.
  const before = provider.calls.length;
  const unlent = await agent().start(message);
  const unlentFacts = await waitFor(agent(), unlent.sessionId, (f) => settledTurns(f).length >= 1 || f.some((x) => x.type === "model.settled"));
  evidence.noModelLent = { sessionId: unlent.sessionId, providerCalls: provider.calls.length - before, outcome: settledTurns(unlentFacts).at(-1)?.data?.outcome ?? unlentFacts.find((x) => x.type === "model.settled")?.data?.outcome, error: JSON.stringify(unlentFacts.filter((x) => /settled|failed/.test(x.type)).map((x) => x.data?.error?.message ?? x.data?.outcome)).slice(0, 300) };
  log("no model lent:", JSON.stringify(evidence.noModelLent));

  // 3. Restart: the key lived in the old process only.
  const processes = descendants(server.pid);
  const cmd = (p) => { try { return readFileSync(`/proc/${p}/cmdline`, "latin1").replace(/\0/g, " ").trim(); } catch { return ""; } };
  evidence.processTree = { scanned: processes.length, commands: processes.map((p) => cmd(p).replace(/\/home\/user\/[^ ]*\//g, "…/").slice(0, 120)), agentScanned: processes.some((p) => /eve|\.output\/server/.test(cmd(p))), holding: processes.filter((p) => { try { return holds(readFileSync(`/proc/${p}/environ`, "latin1")) || holds(readFileSync(`/proc/${p}/cmdline`, "latin1")); } catch { return false; } }).length };
  await stopInstance();
  log("instance stopped; starting it again");
  token = await startInstance();
  client = clientFor(token);
  const afterCalls = provider.calls.length;
  await agent().send(sessionId, "One more question about the same passage: what would change if it ran offline?");
  const again = await waitFor(agent(), sessionId, (f) => settledTurns(f).length >= 2);
  evidence.afterRestart = { providerCalls: provider.calls.length - afterCalls, outcome: settledTurns(again).at(-1)?.data?.outcome };
  log("after restart:", JSON.stringify(evidence.afterRestart));
  await stopInstance();
} finally {
  await stopInstance().catch(() => undefined);
  await provider.close();
}

// 4. The canary, everywhere it must not be.
const files = (dir) => (existsSync(dir) ? readdirSync(dir).flatMap((n) => { const p = join(dir, n); const s = statSync(p); return s.isDirectory() ? files(p) : s.size < 512 * 1024 * 1024 ? [p] : []; }) : []);
const stateFiles = files(join(ROOT, ".feltkit"));
evidence.scan = {
  stateFilesScanned: stateFiles.length,
  worldFiles: stateFiles.filter((f) => /eve/.test(f)).length,
  stateFilesHoldingCanary: stateFiles.filter((f) => holds(readFileSync(f).toString("latin1"))).map((f) => f.slice(ROOT.length)),
  serverLogBytes: serverLog.length,
  serverLogHoldsCanary: holds(serverLog),
  responsesScanned: responses.length,
  responsesHoldingCanary: responses.filter(holds).length,
  providerRequests: provider.calls.length,
  providerRequestsWithCanary: provider.calls.filter((c) => c.key === CANARY).length,
  providerRequestsWithAnotherKey: provider.calls.filter((c) => c.key && c.key !== CANARY).length,
  // Control: the same scanner finds the canary where it really is (what the provider received).
  scannerFindsItInTheProvidersRecord: holds(JSON.stringify(provider.calls)),
};
log("scan:", JSON.stringify(evidence.scan));
mkdirSync(join(ROOT, "tests/evidence"), { recursive: true });
writeFileSync(join(ROOT, "tests/evidence/eve-canary.json"), JSON.stringify(evidence, null, 2));
const problems = [
  !evidence.asked?.answer && "no answer",
  evidence.noModelLent?.providerCalls !== 0 && "a session with no model lent reached the provider",
  evidence.afterRestart?.providerCalls !== 0 && "after the restart the provider was called",
  evidence.processTree?.holding && "a process of the instance holds the canary in its environment or command line",
  !evidence.processTree?.agentScanned && "the agent's process was not among those scanned",
  !evidence.scan.scannerFindsItInTheProvidersRecord && "the scanner does not find the canary where it is (control failed)",
  evidence.scan.stateFilesHoldingCanary.length && `state files hold the canary: ${evidence.scan.stateFilesHoldingCanary.join(", ")}`,
  evidence.scan.serverLogHoldsCanary && "the server log holds the canary",
  evidence.scan.responsesHoldingCanary && "a response holds the canary",
  evidence.scan.providerRequestsWithCanary === 0 && "the provider never received the canary",
  evidence.scan.providerRequestsWithAnotherKey && "the provider received another key",
].filter(Boolean);
if (problems.length) { console.error("FAIL:", problems.join("; ")); process.exit(1); }
log("PASS");
