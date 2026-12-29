/**
 * The recorder when the app is a web page: the person shares a tab (the browser's picker, "Share tab audio") and,
 * optionally, the microphone; the page transcribes them itself. The recording lasts as long as the page is open.
 */
import { runRecording, type Recording } from "../engine/runtime";
import { newId, type Meeting } from "../store/db";
import type { Recorder, RecorderEvent, StartOptions } from "./types";
import { engineSettings, loadSettings } from "./settings";
import type { SessionSource } from "../engine/session";

export function webRecorder(): Recorder {
  const listeners = new Set<(e: RecorderEvent) => void>();
  const emit = (e: RecorderEvent) => listeners.forEach((l) => l(e));
  let rec: Recording | null = null;
  return {
    kind: "web",
    can: { tab: typeof navigator.mediaDevices?.getDisplayMedia === "function", mic: typeof navigator.mediaDevices?.getUserMedia === "function" },
    async start(o: StartOptions) {
      const settings = await engineSettings(await loadSettings());
      const sources: SessionSource[] = [];
      if (o.tab) {
        // Chrome only offers a tab's audio together with video; the video track is dropped at once.
        const display = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, preferCurrentTab: false, selfBrowserSurface: "exclude", systemAudio: "include" } as DisplayMediaStreamOptions);
        display.getVideoTracks().forEach((t) => t.stop());
        if (!display.getAudioTracks().length) throw new Error('No audio was shared. Choose a tab and keep "Share tab audio" on.');
        sources.push({ id: "tab", stream: new MediaStream(display.getAudioTracks()), playback: false });
      }
      if (o.mic) sources.push({ id: "mic", stream: await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }), playback: false });
      if (!sources.length) throw new Error("Choose the meeting's tab, the microphone, or both.");
      const meeting: Meeting = { id: newId(), title: o.title, startedAt: Date.now(), endedAt: null, durationS: 0, sources: sources.map((s) => s.id), model: settings.model, origin: null, status: "recording" };
      rec = await runRecording(meeting, settings, sources, emit);
    },
    async pause(v) { await rec?.pause(v); },
    async stop() { await rec?.stop(); rec = null; },
    async current() { return rec?.state() ?? null; },
    subscribe(l) { listeners.add(l); return () => listeners.delete(l); },
    async allowMicrophone() {
      try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((t) => t.stop()); return true; } catch { return false; }
    },
  };
}
