/**
 * "Ask EVE about this": the research agent on the person's own FeltKit instance investigates a passage. EVE decides
 * its own searches and cites its sources; this module sends the passage, reads what the agent did, and keeps the
 * result as a research artifact beside the transcript (never in it).
 *
 * The model is the person's: the one chosen in Settings, with their key, lent for this one session (the instance
 * keeps it in memory for the session and never hands it to the agent; docs/CREDENTIALS.md). The key leaves the
 * extension only for an instance the person allowed it to go to.
 *
 * Optional and replaceable: it needs a connected instance that runs an agent named "research" with the
 * `research.search` and `research.answer` capabilities. Everything else in the app works without it.
 */
import type { FeltKitClient } from "../host";
import { useSecret } from "../ai/keystore";
import { keyService, providerById } from "../ai/providers";
import { putResearch } from "../store/db";
import { EVE_INSTRUCTION, type Citation, type EveArtifact, type PassageInput } from "./types";

export const AGENT = "research";

type Fact = { type: string; data?: Record<string, any> };

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** The message the agent receives: the passage, its context, the meeting, and the instruction. */
export function messageFor(input: PassageInput): string {
  return [
    EVE_INSTRUCTION,
    "",
    `Meeting: ${input.meetingTitle}`,
    `Passage (${clock(input.start)}–${clock(input.end)}):`,
    `"""${input.text}"""`,
    "",
    "Transcript before it:",
    `"""${input.context.before || "(start of the meeting)"}"""`,
    "Transcript after it:",
    `"""${input.context.after || "(end of the meeting)"}"""`,
    ...(input.instructions ? ["", `The person's instructions: ${input.instructions}`] : []),
  ].join("\n");
}

/** What the agent did in the session, read from its facts: its searches, what they returned, and its answer. */
export function readSession(facts: Fact[]): { searches: string[]; retrieved: Map<string, { title: string; url?: string }>; answer: { answer: string; uncertainties?: string; citations: Citation[] } | null; failed: string | null; settled: boolean } {
  const calls = new Map<string, { tool: string; input: any }>();
  const searches: string[] = [];
  const retrieved = new Map<string, { title: string; url?: string }>();
  let answer: ReturnType<typeof readSession>["answer"] = null;
  let failed: string | null = null;
  let settled = false;
  const valueOf = (o: any) => (o && typeof o === "object" && "value" in o && !("results" in o) && !("answer" in o) ? o.value : o);
  for (const f of facts) {
    const d = f.data ?? {};
    if (f.type === "call.requested") {
      const tool = String(d.capability?.name ?? "");
      calls.set(String(d.callId), { tool, input: d.input });
      if (tool === "research_search" && typeof d.input?.q === "string") searches.push(d.input.q);
    } else if (f.type === "call.settled") {
      const call = calls.get(String(d.callId));
      if (!call || d.outcome !== "completed") continue;
      const out = valueOf(d.output);
      if (call.tool === "research_search") for (const r of out?.results ?? []) retrieved.set(String(r.id), { title: String(r.title ?? r.id), ...(r.url ? { url: String(r.url) } : {}) });
      if (call.tool === "research_answer" && typeof out?.answer === "string") answer = { answer: out.answer, ...(out.uncertainties ? { uncertainties: String(out.uncertainties) } : {}), citations: Array.isArray(out.citations) ? out.citations : [] };
    } else if (f.type === "turn.settled") {
      settled = true;
      if (d.outcome && d.outcome !== "completed") failed = `The agent's turn ended: ${typeof d.outcome === "string" ? d.outcome : JSON.stringify(d.outcome)}${d.error?.message ? ` (${d.error.message})` : ""}`;
    } else if (f.type === "model.settled" && d.outcome && d.outcome !== "completed" && d.error?.message) {
      failed = `The model call failed: ${d.error.message}`;
    }
  }
  return { searches, retrieved, answer, failed, settled };
}

/** Each citation checked against what the agent's searches actually returned in this session. */
export function verifyCitations(citations: Citation[], retrieved: Map<string, { title: string; url?: string }>): Citation[] {
  return citations.map((c) => {
    const found = retrieved.get(c.sourceId);
    if (!found) return { ...c, note: `${c.note ? `${c.note} ` : ""}[not among the sources the agent retrieved: unverified]` };
    return { sourceId: c.sourceId, title: found.title, ...(found.url ? { url: found.url } : {}), ...(c.note ? { note: c.note } : {}) };
  });
}

export async function askEve(instance: FeltKitClient, input: PassageInput, settings: { modelProvider: string; modelId: string }, options: { timeoutMs?: number } = {}): Promise<EveArtifact> {
  const provider = providerById(settings.modelProvider);
  if (!settings.modelId) throw new Error("Choose a model in Settings → AI model first.");
  const instanceUrl = instance.url;
  const started: EveArtifact = { id: "", meetingId: input.meetingId, createdAt: Date.now(), input, instruction: EVE_INSTRUCTION, status: "running", kind: "eve", instance: instanceUrl, recordId: "", citations: [], searches: [], model: `${provider.id}/${settings.modelId}` };
  const base: EveArtifact = { ...started, id: await putResearch(started) };
  const finish = async (a: EveArtifact) => { await putResearch(a); return a; };
  try {
    const agent = instance.agent(AGENT);
    const status = await agent.status();
    if (status.state !== "ready") throw new Error(`The instance's research agent is ${status.state}${status.detail ? `: ${status.detail}` : ""}.`);
    if (!status.activated) await agent.activate();
    // The key goes only to an instance the person allowed it to (Settings → AI model), for this session.
    const { sessionId } = await useSecret(keyService(provider.id), instanceUrl, (key) => agent.start(messageFor(input), { model: { provider: provider.id as "anthropic", model: settings.modelId, key } }));
    await putResearch({ ...base, sessionId, recordId: sessionId });
    const read = await new Promise<ReturnType<typeof readSession>>((resolve, reject) => {
      let facts: Fact[] = [];
      const timer = setTimeout(() => { stop(); reject(new Error("The agent did not answer in time; its session stays on the instance.")); }, options.timeoutMs ?? 300_000);
      const stop = agent.follow(sessionId, (more) => {
        facts = more as Fact[]; // the whole history each time it grows
        const now = readSession(facts);
        if (now.answer || now.settled || now.failed) { clearTimeout(timer); stop(); resolve(now); }
      }, (e) => { clearTimeout(timer); stop(); reject(e); });
    });
    if (!read.answer) return finish({ ...base, sessionId, recordId: sessionId, status: "failed", searches: read.searches, error: read.failed ?? "The agent finished without reporting an answer." });
    return finish({ ...base, sessionId, recordId: sessionId, status: "done", answer: read.answer.answer, ...(read.answer.uncertainties ? { uncertainties: read.answer.uncertainties } : {}), citations: verifyCitations(read.answer.citations, read.retrieved), searches: read.searches });
  } catch (e) {
    return finish({ ...base, status: "failed", error: (e as Error).message });
  }
}
