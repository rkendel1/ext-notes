/**
 * A FeltKit instance of this application for proofs: `feltkit dev` on a fixed port, with its research agent (real
 * EVE), its AppPort Search credential, and its Anthropic provider pointed at a stand-in. The machine's FELTDB_*
 * settings are removed so the instance keeps its state in the project (.feltkit/development).
 */
import { spawn } from "node:child_process";
import { join } from "node:path";

export async function startInstance({ root, port, providerUrl, searchKey }) {
  const url = `http://127.0.0.1:${port}`;
  let output = "";
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("FELTDB_")));
  Object.assign(env, { FELTKIT_MODEL_ANTHROPIC_URL: providerUrl, FELTKIT_CREDENTIAL_SEARCH: searchKey, BROWSER: "none" });
  const child = spawn(process.execPath, [join(root, "node_modules/@feltdb/feltkit/bin/feltkit.js"), "dev", "--port", String(port)], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  child.stdout.on("data", (c) => (output += c));
  child.stderr.on("data", (c) => (output += c));
  const signIn = async (userId = "ada") => {
    const r = await fetch(`${url}/api/auth/dev`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId }) });
    const body = await r.json();
    if (!body.token) throw new Error("dev sign-in gave no bearer token");
    return body.token;
  };
  const stop = async () => {
    if (child.exitCode !== null) return;
    try { process.kill(-child.pid, "SIGTERM"); } catch { /* gone */ }
    await new Promise((r) => (child.exitCode !== null ? r() : child.once("exit", r)));
  };
  for (let i = 0; i < 240; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    if (child.exitCode !== null) throw new Error(`feltkit dev exited (${child.exitCode}):\n${output.slice(-3000)}`);
    if (!(await fetch(`${url}/api/session`).then((r) => r.ok, () => false))) continue;
    const token = await signIn().catch(() => null);
    if (!token) continue;
    const status = await fetch(`${url}/api/eve/research`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json()).catch(() => null);
    if (status?.state === "ready") return { url, pid: child.pid, signIn, stop, log: () => output };
    if (status?.state === "failed") { await stop(); throw new Error(`the research agent failed to start: ${status.detail ?? ""}\n${output.slice(-3000)}`); }
  }
  await stop();
  throw new Error(`the instance or its agent did not become ready:\n${output.slice(-3000)}`);
}
