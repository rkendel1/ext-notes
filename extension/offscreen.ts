/**
 * The extension's offscreen document: where a recording runs while the side panel is open or closed. It owns the
 * captured streams and the recognition worker, writes segments to the local record, and broadcasts progress.
 * The same recording code runs in the web app's page (src/engine/runtime.ts).
 */
import { runRecording, type Recording } from "../src/engine/runtime";
import { appClient } from "../src/host";
import { useAppClient } from "../src/store/db";
import type { RecorderEvent } from "../src/recorder/types";
import type { RecorderBroadcast, ToOffscreen } from "../src/recorder/messages";
import type { SessionSource } from "../src/engine/session";

// This document hosts the application too (the same compiled application, on the same FeltDB state as the side
// panel), so a recording keeps writing its transcript while the panel is closed.
useAppClient(appClient());

declare const chrome: any;
let rec: Recording | null = null;

const broadcast = (event: RecorderEvent) => {
  const m: RecorderBroadcast = { from: "recorder", event };
  chrome.runtime.sendMessage(m).catch(() => undefined); // nobody listening (the panel is closed): fine
};

/**
 * The meeting tab's audio. First chrome.tabCapture's stream (one click, no picker); a captured tab is muted for the
 * person, so it is played again (playback). If Chrome will not open that stream, the browser's own tab picker
 * (getDisplayMedia; this document is created with the DISPLAY_MEDIA reason) is used instead: the person picks the
 * meeting tab, and its sound is not muted, so it is not played again.
 */
async function tabSource(streamId: string, meetingId: string): Promise<SessionSource> {
  if (streamId) {
    try {
      const tab = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } } as never, video: false });
      return { id: "tab", stream: tab, playback: true };
    } catch (e) {
      broadcast({ type: "notice", meetingId, message: `Chrome did not open the tab's audio directly (${(e as Error).name}). Choose the meeting tab in Chrome's picker, with "Share tab audio" on.` });
    }
  }
  const display = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, preferCurrentTab: false, selfBrowserSurface: "exclude", systemAudio: "exclude" } as DisplayMediaStreamOptions);
  display.getVideoTracks().forEach((t) => t.stop());
  if (!display.getAudioTracks().length) throw new Error('No audio was shared. Choose the meeting tab and keep "Share tab audio" on.');
  return { id: "tab", stream: new MediaStream(display.getAudioTracks()), playback: false };
}

async function start(m: Extract<ToOffscreen, { type: "start" }>) {
  if (rec && !["stopped", "error"].includes(rec.state().status)) throw new Error("A recording is already running.");
  const sources: SessionSource[] = [];
  if (m.streamId !== null) {
    sources.push(await tabSource(m.streamId, m.meeting.id));
  }
  if (m.mic) {
    try {
      sources.push({ id: "mic", stream: await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }), playback: false });
    } catch (e) {
      if (!sources.length) throw new Error(`The microphone is not available to the extension (${(e as Error).name}). Allow it in the panel's settings.`);
      broadcast({ type: "notice", meetingId: m.meeting.id, message: `The microphone is not available to the extension (${(e as Error).name}); only the tab is transcribed.` });
    }
  }
  m.meeting.sources = sources.map((s) => s.id);
  rec = await runRecording(m.meeting, m.settings, sources, broadcast);
}

chrome.runtime.onMessage.addListener((m: ToOffscreen, _sender: unknown, reply: (v: unknown) => void) => {
  if (m?.to !== "offscreen") return false;
  (async () => {
    switch (m.type) {
      case "start": return start(m).then(() => ({ ok: true }), (e) => ({ ok: false, error: (e as Error).message }));
      case "pause": await rec?.pause(m.value); return { ok: true };
      case "stop": await rec?.stop(); return { ok: true };
      case "state": return rec?.state() ?? null;
    }
  })().then(reply, (e) => reply({ ok: false, error: (e as Error).message }));
  return true; // answered asynchronously
});
