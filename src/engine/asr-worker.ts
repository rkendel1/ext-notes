/**
 * Recognition worker: one per recording, shared by its audio sources (the tab, the microphone).
 *
 * Per source, Silero VAD (vad-web's FrameProcessor) cuts the 16 kHz stream into utterances. A finished utterance is
 * decoded once and reported `final`, with its start and end on that source's clock. While someone speaks, the open
 * utterance is re-decoded every `partialIntervalMs` and reported `partial` (never stored). Both sources share one
 * model and one decode queue: finals always run before partials, and partials are skipped while finals wait, so a
 * slow machine falls behind on previews, not on the transcript.
 *
 * Models: transformers.js (Moonshine by default), on ONNX Runtime Web served from this app's own files. With
 * `offline` set the model is read from the browser's cache only; no request for it is ever made.
 */
/// <reference lib="webworker" />
import { pipeline, env, type AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";
import * as ort from "onnxruntime-web/webgpu";
import { FrameProcessor, Message } from "@ricky0123/vad-web";
import { SileroLegacy } from "@ricky0123/vad-web/dist/models";
// @ts-expect-error plain JS module with JSDoc types
import { createAgc } from "./agc.js";
import type { EngineSettings, FromWorker, SourceId, ToWorker } from "./protocol";

const SR = 16000;
const FRAME = 1536; // Silero legacy frame (96 ms)
const post = (m: FromWorker) => (self as unknown as Worker).postMessage(m);

interface Source {
  id: SourceId;
  fp: FrameProcessor;
  agc: (x: Float32Array) => Float32Array;
  pending: Float32Array; // samples not yet a whole frame
  frames: number; // frames processed
  openStartFrame: number | null;
  received: number; // samples received
  lastPartialAt: number;
  events: Array<{ msg: Message; audio?: Float32Array }>;
}

let settings: EngineSettings;
let asr: AutomaticSpeechRecognitionPipeline | null = null;
let isMoonshine = true;
const sources = new Map<SourceId, Source>();
const finals: Array<{ source: SourceId; start: number; audio: Float32Array }> = [];
const inbox: Array<ToWorker> = [];
let busy = false;
/** Samples that arrived per source (counted on arrival) and samples VAD has consumed: their gap is the lag. */
const arrived = new Map<SourceId, number>();
const stats = { vadMs: 0, decodeMs: 0, audioSamples: 0, partialsSkipped: 0, since: performance.now() };
/**
 * Partials cost: a decode never yields (single-threaded ONNX Runtime), so while it runs no audio is taken in. Bound it
 * like a reference implementation does (AIex7/Local-Whisper-Captions decodes only the latest seconds, and keeps only
 * the latest audio while busy; the idea, not its code, which carries no license): decode at most the last
 * PARTIAL_WINDOW_S of the open utterance, wait at least twice the last partial's decode time between partials, and
 * skip them while the stream is behind real time.
 */
const PARTIAL_WINDOW_S = 8;
let lastPartialMs = 0;
let firstAudioAt: number | null = null;
/** Audio messages handled per step before a waiting final gets its turn: 20 × 100 ms. */
const AUDIO_PER_STEP = 20;

async function init(s: EngineSettings) {
  settings = s;
  const t0 = performance.now();
  env.allowRemoteModels = !s.offline; // installed: cache only, never the network
  if (s.modelHost) env.remoteHost = s.modelHost.replace(/\/?$/, "/");
  // transformers.js refuses "no local and no remote"; offline, local lookups point at a path this app does not
  // serve, so a file missing from the cache fails instead of reaching anywhere.
  env.allowLocalModels = s.offline;
  env.localModelPath = new URL("models/", s.runtimeBase).href;
  env.useBrowserCache = true;
  // ONNX Runtime's WebAssembly is served by this app (public/ort), never a CDN or a blob: URL.
  const wasm = env.backends.onnx.wasm!;
  wasm.wasmPaths = new URL("ort/", s.runtimeBase).href;
  wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = wasm.wasmPaths;
  ort.env.wasm.numThreads = 1;
  isMoonshine = s.model.includes("moonshine");
  asr = (await pipeline("automatic-speech-recognition", s.model, {
    device: "wasm",
    dtype: { encoder_model: "q8", decoder_model_merged: "q8" },
    progress_callback: (p: any) => p.status === "progress" && post({ type: "progress", file: p.file, loaded: p.loaded, total: p.total }),
  })) as AutomaticSpeechRecognitionPipeline;
  post({ type: "ready", loadMs: Math.round(performance.now() - t0), device: "wasm" });
}

const vadModel = (() => {
  let bytes: Promise<ArrayBuffer> | null = null;
  return () => (bytes ??= fetch(settings.vadModelUrl).then((r) => { if (!r.ok) throw new Error(`VAD model: HTTP ${r.status}`); return r.arrayBuffer(); }));
})();

async function addSource(id: SourceId): Promise<Source> {
  const model = await SileroLegacy.new(ort as never, vadModel);
  const fp = new FrameProcessor(model.process, model.reset_state, { positiveSpeechThreshold: 0.5, negativeSpeechThreshold: 0.35, redemptionMs: 600, preSpeechPadMs: 200, minSpeechMs: 250, submitUserSpeechOnPause: true }, FRAME / 16);
  fp.resume();
  const src: Source = { id, fp, agc: settings.agc ? createAgc({ sampleRate: SR }) : (x: Float32Array) => x, pending: new Float32Array(0), frames: 0, openStartFrame: null, received: 0, lastPartialAt: 0, events: [] };
  sources.set(id, src);
  return src;
}

function closeUtterance(src: Source, audio: Float32Array, endFrame: number) {
  if (src.openStartFrame === null) return;
  // SpeechEnd's audio runs from the first padded frame to the frame that ended speech.
  const start = Math.max(0, (endFrame - audio.length / FRAME) * FRAME) / SR;
  finals.push({ source: src.id, start, audio });
  src.openStartFrame = null;
  post({ type: "speech", source: src.id, speaking: false });
}

/** Every VAD event, from a frame or from endSegment (which reports the open utterance as SpeechEnd, and returns {}). */
function handle(src: Source, e: { msg: Message; audio?: Float32Array }) {
  if (e.msg === Message.SpeechStart) { src.openStartFrame = src.frames - src.fp.audioBuffer.length; post({ type: "speech", source: src.id, speaking: true }); }
  else if (e.msg === Message.SpeechEnd && e.audio) closeUtterance(src, e.audio, src.frames);
  else if (e.msg === Message.VADMisfire) { src.openStartFrame = null; post({ type: "speech", source: src.id, speaking: false }); }
}

async function vad(src: Source, samples: Float32Array) {
  const input = src.agc(samples);
  const all = new Float32Array(src.pending.length + input.length);
  all.set(src.pending); all.set(input, src.pending.length);
  let off = 0;
  for (; off + FRAME <= all.length; off += FRAME) {
    src.events.length = 0;
    await src.fp.process(all.slice(off, off + FRAME), (e) => src.events.push(e as never));
    src.frames++;
    for (const e of src.events) handle(src, e);
    // A long monologue (or continuous crosstalk) is finalized in pieces, so nothing waits on one huge decode.
    if (src.openStartFrame !== null && src.fp.audioBuffer.length * FRAME >= settings.maxUtteranceS * SR) {
      src.fp.endSegment((e) => handle(src, e as never));
    }
  }
  src.pending = all.slice(off);
}

/** How far behind real time the slowest source is: wall time since its first audio minus the audio taken in. */
function behindS(): number {
  if (firstAudioAt === null) return 0;
  const wall = (performance.now() - firstAudioAt) / 1000;
  return Math.max(0, ...[...sources.values()].map((src) => wall - src.received / SR));
}

function reportLag(src: Source) {
  const unprocessed = (arrived.get(src.id) ?? 0) - src.received;
  const queued = finals.reduce((a, q) => a + (q.source === src.id ? q.audio.length : 0), 0);
  post({ type: "lag", source: src.id, seconds: +((unprocessed + queued) / SR).toFixed(2) });
}

async function decode(audio: Float32Array): Promise<{ text: string; ms: number }> {
  const t0 = performance.now();
  const dur = audio.length / SR;
  // Moonshine emits ~6.5 tokens per second of speech; the cap stops a rare repetition loop from running on.
  const out = (await asr!(audio, isMoonshine ? { max_new_tokens: Math.ceil(dur * 6.5) + 8 } : {})) as { text: string };
  const ms = performance.now() - t0;
  stats.decodeMs += ms;
  return { text: out.text.trim(), ms: Math.round(ms) };
}

async function step() {
  // 1. Audio through VAD, and flushes: a bounded amount, so finals are never starved by a stream that keeps coming.
  for (let n = 0; inbox.length && n < AUDIO_PER_STEP; n++) {
    const m = inbox.shift()!;
    if (m.type === "audio") {
      const src = sources.get(m.source) ?? (await addSource(m.source));
      src.received += m.samples.length;
      const t0 = performance.now();
      await vad(src, m.samples);
      stats.vadMs += performance.now() - t0;
      stats.audioSamples += m.samples.length;
      reportLag(src);
    } else if (m.type === "flush") {
      const src = sources.get(m.source);
      if (src) src.fp.endSegment((e) => handle(src, e as never));
      finals.push({ source: m.source, start: -1, audio: new Float32Array(0) }); // marker: flushed once its finals are out
    }
  }
  // 2. One final, or else one partial.
  const f = finals.shift();
  if (f) {
    if (f.start < 0) { post({ type: "flushed", source: f.source }); return; }
    try {
      const { text, ms } = await decode(f.audio);
      if (text) post({ type: "final", source: f.source, start: +f.start.toFixed(2), end: +(f.start + f.audio.length / SR).toFixed(2), text, decodeMs: ms });
    } catch (e) {
      // One utterance that cannot be decoded is reported and skipped; the recording continues.
      post({ type: "error", source: f.source, message: `An utterance could not be transcribed: ${(e as Error).message}`, fatal: false });
    }
    return;
  }
  if (settings.partialIntervalMs > 0) {
    if (inbox.length || behindS() > 1) { stats.partialsSkipped++; return; } // behind: previews wait, the transcript does not
    const now = performance.now();
    for (const src of sources.values()) {
      if (src.openStartFrame === null || now - src.lastPartialAt < Math.max(settings.partialIntervalMs, 2 * lastPartialMs)) continue;
      src.lastPartialAt = now;
      const all = src.fp.audioBuffer.map((b: { frame: Float32Array }) => b.frame);
      const frames = all.slice(-Math.ceil((PARTIAL_WINDOW_S * SR) / FRAME));
      const clipped = frames.length < all.length;
      if (!frames.length) continue;
      const audio = new Float32Array(frames.length * FRAME);
      frames.forEach((fr: Float32Array, i: number) => audio.set(fr, i * FRAME));
      try {
        const { text, ms } = await decode(audio);
        lastPartialMs = ms;
        if (text && src.openStartFrame !== null) post({ type: "partial", source: src.id, start: +((src.openStartFrame * FRAME) / SR).toFixed(2), text: clipped ? `… ${text}` : text });
      } catch {
        /* a preview that fails is simply not shown */
      }
      return;
    }
  }
}

function reportStats() {
  const audioS = stats.audioSamples / SR;
  if (audioS > 0) post({ type: "stats", vadMsPerAudioS: Math.round(stats.vadMs / audioS), decodeMsPerAudioS: Math.round(stats.decodeMs / audioS), finalsQueued: finals.length, partialsSkipped: stats.partialsSkipped, arrivedS: Object.fromEntries([...arrived].map(([k, v]) => [k, +(v / SR).toFixed(1)])) });
}
setInterval(reportStats, 5000);

async function pump() {
  if (busy) return;
  busy = true;
  try {
    // Between steps, give the event loop a turn: audio that arrived during a decode is delivered then.
    const yieldToEvents = () => new Promise((r) => setTimeout(r, 0));
    while (inbox.length || finals.length) { await step(); await yieldToEvents(); }
    await step(); // a partial, if one is due
  } catch (e) {
    post({ type: "error", message: (e as Error).message, fatal: true });
  } finally {
    busy = false;
  }
}

self.onmessage = async ({ data }: MessageEvent<ToWorker>) => {
  if (data.type === "init") {
    try { await init(data.settings); } catch (e) { post({ type: "error", message: `The speech model could not be loaded: ${(e as Error).message}`, fatal: true }); }
    return;
  }
  if (!asr) return;
  if (data.type === "audio") { arrived.set(data.source, (arrived.get(data.source) ?? 0) + data.samples.length); firstAudioAt ??= performance.now(); }
  inbox.push(data);
  void pump();
};
// Partials need a tick even when no audio arrives (a speaker pauses mid-sentence).
setInterval(() => void pump(), 250);
