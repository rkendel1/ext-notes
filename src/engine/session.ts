/**
 * A transcription session: audio sources → 16 kHz PCM (AudioWorklet) → one recognition worker → events.
 * Runs wherever there is a DOM: the app's page (web) or the extension's offscreen document. Nothing here is
 * browser-extension specific; the streams are handed in.
 *
 * Playback: a captured tab is muted for the person unless its audio is played again, so the tab source is also
 * connected to the output (the pattern of Chrome's tabcapture-recorder sample, Apache-2.0). The microphone never is.
 */
// no-inline: a small asset would become a data: URL, which an extension page may not load as a script.
import workletUrl from "./pcm-worklet.js?url&no-inline";
import type { EngineSettings, FromWorker, SourceId } from "./protocol";

export interface SessionSource {
  id: SourceId;
  stream: MediaStream;
  /** Play this source to the speakers while it is captured (the tab: yes; the microphone: no). */
  playback: boolean;
}

export type SessionEvent = FromWorker | { type: "source-ended"; source: SourceId } | { type: "restarted"; count: number };

export interface Session {
  pause(value: boolean): void;
  /** Finishes every open utterance, waits for its final, and releases the devices. */
  stop(): Promise<void>;
  readonly sources: SourceId[];
}

const MAX_RESTARTS = 3;

export async function startSession(settings: EngineSettings, sources: SessionSource[], onEvent: (e: SessionEvent) => void): Promise<Session> {
  const ctx = new AudioContext();
  await ctx.audioWorklet.addModule(workletUrl);
  if (ctx.state === "suspended") await ctx.resume().catch(() => undefined);

  let worker: Worker;
  let restarts = 0;
  let stopping = false;
  const flushed = new Map<SourceId, () => void>();
  const spawn = () =>
    new Promise<void>((resolve, reject) => {
      worker = new Worker(new URL("./asr-worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
        if (data.type === "ready") resolve();
        if (data.type === "flushed") flushed.get(data.source)?.();
        if (data.type === "error" && data.fatal && !stopping) { reject(new Error(data.message)); }
        onEvent(data);
      };
      // A crashed worker (out of memory, a runtime abort) is replaced; the model is in the browser's cache by then.
      worker.onerror = (e) => {
        e.preventDefault();
        if (stopping) return;
        if (restarts >= MAX_RESTARTS) { onEvent({ type: "error", message: `Recognition stopped after ${restarts} restarts: ${e.message}`, fatal: true }); return; }
        restarts++;
        worker.terminate();
        void spawn().then(() => onEvent({ type: "restarted", count: restarts }), () => undefined);
      };
      worker.postMessage({ type: "init", settings });
    });
  await spawn();

  const nodes: AudioNode[] = [];
  const silent = ctx.createGain();
  silent.gain.value = 0;
  silent.connect(ctx.destination); // keeps the worklets pulled without making them audible
  const worklets: AudioWorkletNode[] = [];
  for (const src of sources) {
    const input = ctx.createMediaStreamSource(src.stream);
    const node = new AudioWorkletNode(ctx, "pcm-16k", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 2, channelCountMode: "max" });
    node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => worker.postMessage({ type: "audio", source: src.id, samples: data }, [data.buffer]);
    input.connect(node);
    node.connect(silent);
    if (src.playback) input.connect(ctx.destination);
    for (const track of src.stream.getAudioTracks()) track.addEventListener("ended", () => onEvent({ type: "source-ended", source: src.id }));
    nodes.push(input, node);
    worklets.push(node);
  }

  return {
    sources: sources.map((s) => s.id),
    pause(value) {
      for (const w of worklets) w.port.postMessage({ type: "pause", value });
    },
    async stop() {
      for (const w of worklets) w.port.postMessage({ type: "pause", value: true });
      await Promise.all(
        sources.map((s) => new Promise<void>((resolve) => { flushed.set(s.id, resolve); worker.postMessage({ type: "flush", source: s.id }); setTimeout(resolve, 30000); })),
      );
      stopping = true;
      worker.terminate();
      for (const n of nodes) n.disconnect();
      for (const s of sources) for (const t of s.stream.getTracks()) t.stop();
      await ctx.close().catch(() => undefined);
    },
  };
}
