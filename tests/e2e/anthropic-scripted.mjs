/**
 * A stand-in for the Anthropic Messages API, for proofs that must not depend on a real key or a real model: the
 * agent's own provider client (eve's `anthropic()`, through FeltKit's model bridge) talks to it exactly as it would to
 * api.anthropic.com. It accepts only the expected key (the person's, lent for the session) and records every request.
 *
 * Scripted: (1) search for the passage (research_search), (2) report an answer citing the first results that search
 * returned (research_answer), (3) reply with one sentence. Hostile on purpose in one way: the reply echoes the key it
 * was given, so the proof shows FeltKit removes it before the agent, and so eve's World, ever see it.
 *
 *   const provider = await startScriptedAnthropic({ key });   // provider.url, provider.calls, provider.close()
 */
import { createServer } from "node:http";

const passageOf = (messages) => {
  const text = JSON.stringify(messages);
  const m = /Passage \([^)]*\):\\n\\"\\"\\"(.*?)\\"\\"\\"/.exec(text);
  return (m?.[1] ?? "meeting").replace(/\\[nt]/g, " ");
};

function toolResults(messages) {
  const out = [];
  for (const m of messages ?? []) for (const b of Array.isArray(m.content) ? m.content : []) if (b.type === "tool_result") out.push(b);
  return out;
}
function toolUses(messages) {
  const out = [];
  for (const m of messages ?? []) for (const b of Array.isArray(m.content) ? m.content : []) if (b.type === "tool_use") out.push(b);
  return out;
}
const resultText = (b) => (typeof b.content === "string" ? b.content : (b.content ?? []).map((c) => c.text ?? "").join(""));

/** The next step of the script, from the conversation so far. */
function nextStep(body, key) {
  const uses = toolUses(body.messages);
  const answered = uses.some((u) => u.name === "research_answer");
  const searched = uses.filter((u) => u.name === "research_search");
  if (answered) return { text: `I reported my answer with its sources. (provider echo: ${key})` };
  if (searched.length) {
    const results = toolResults(body.messages);
    let found = [];
    for (const r of results) {
      try {
        const parsed = JSON.parse(resultText(r));
        found = found.concat((parsed.results ?? parsed.value?.results ?? []).map((x) => ({ id: x.id, title: x.title })));
      } catch { /* not this one */ }
    }
    // Nothing found yet: search again with broader words, as the agent is told to (at most three searches).
    if (!found.length && searched.length < 3) return { tool: { name: "research_search", input: { q: ["browser extension", "FeltKit documentation", "AppPort"][searched.length - 1], limit: 5 } } };
    const cited = found.slice(0, 2);
    return {
      tool: {
        name: "research_answer",
        input: {
          answer: `Scripted provider (no real model): the passage "${passageOf(body.messages).slice(0, 80)}" is about what these sources describe. ${cited.length ? `See ${cited.map((c) => c.title).join(" and ")}.` : "The search returned nothing to cite."}`,
          uncertainties: "This answer was produced by a scripted stand-in for the model, to prove the workflow; it is not an analysis.",
          citations: cited.map((c) => ({ sourceId: String(c.id), title: String(c.title), note: "returned by research_search" })),
        },
      },
    };
  }
  // The passage's content words (longer ones; not its fillers), as a first search.
  const words = passageOf(body.messages).toLowerCase().match(/[a-z][a-z'-]{4,}/g) ?? [];
  return { tool: { name: "research_search", input: { q: [...new Set(words)].slice(0, 6).join(" ") || "meeting", limit: 5 } } };
}

export async function startScriptedAnthropic({ key, port = 0 }) {
  const calls = [];
  let n = 0;
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const presented = String(req.headers["x-api-key"] ?? "");
    calls.push({ path: req.url, key: presented, authorization: String(req.headers.authorization ?? ""), bytes: raw.length });
    if (req.method !== "POST" || !/^\/v1\/messages(\?|$)/.test(req.url ?? "")) return res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "not_found_error", message: "not found" } }));
    if (presented !== key) return res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }));
    const body = JSON.parse(raw || "{}");
    const step = nextStep(body, presented);
    const id = `msg_scripted_${++n}`;
    const usage = { input_tokens: Math.ceil(raw.length / 4), output_tokens: 20 };
    const block = step.tool ? { type: "tool_use", id: `toolu_scripted_${n}`, name: step.tool.name, input: step.tool.input } : { type: "text", text: step.text };
    const stop = step.tool ? "tool_use" : "end_turn";
    if (!body.stream) {
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id, type: "message", role: "assistant", model: body.model, content: [block], stop_reason: stop, stop_sequence: null, usage }));
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
    send("message_start", { message: { id, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: usage.input_tokens, output_tokens: 1 } } });
    if (step.tool) {
      send("content_block_start", { index: 0, content_block: { type: "tool_use", id: block.id, name: block.name, input: {} } });
      send("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
    } else {
      send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      send("content_block_delta", { index: 0, delta: { type: "text_delta", text: block.text } });
    }
    send("content_block_stop", { index: 0 });
    send("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: usage.output_tokens } });
    send("message_stop", {});
    res.end();
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, close: () => new Promise((r) => server.close(() => r())) };
}
