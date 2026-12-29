/**
 * The recorder when the app runs in the extension's side panel. Recording happens in an offscreen document, which
 * stays alive when the panel is closed; the panel starts and stops it, and follows it through broadcasts.
 *
 * Tab audio: chrome.tabCapture.getMediaStreamId for the active tab (Chrome allows it for a tab where the person
 * invoked the extension, by its toolbar button), consumed by the offscreen document (Chrome's tabcapture-recorder
 * sample, Apache-2.0); when that is not available, Chrome's tab picker in the offscreen document. The microphone needs the person's permission for the extension, given once in a visible page.
 */
import { createMeeting, updateMeeting } from "../store/db";
import { engineSettings, loadSettings } from "./settings";
import type { Recorder, RecorderEvent, RecordingState, StartOptions } from "./types";
import type { RecorderBroadcast, ToBackground, ToOffscreen } from "./messages";

declare const chrome: any;

const send = <T,>(m: ToOffscreen | ToBackground): Promise<T> => chrome.runtime.sendMessage(m);

export function extensionRecorder(): Recorder {
  const listeners = new Set<(e: RecorderEvent) => void>();
  chrome.runtime.onMessage.addListener((m: RecorderBroadcast) => {
    if (m?.from === "recorder") listeners.forEach((l) => l(m.event));
  });
  const offscreenAlive = async () => (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length > 0;
  return {
    kind: "extension",
    can: { tab: true, mic: true },
    async start(o: StartOptions) {
      const settings = await engineSettings(await loadSettings());
      let streamId: string | null = null;
      if (o.tab) {
        // The meeting is the active tab of the browser window the person last used: the side panel's own window, or,
        // when the app is open in a tab or window of its own, the window behind it (never the app's own tab).
        // Never one of this extension's own pages (its "allow the microphone" tab, the app opened in a tab): they are
        // silent, and capturing one would record nothing of the meeting.
        const self = await chrome.tabs.getCurrent?.();
        const own = chrome.runtime.getURL("");
        const ours = (t: { url?: string; pendingUrl?: string }) => [t.url, t.pendingUrl].some((u) => typeof u === "string" && u.startsWith(own));
        const pick = (tabs: Array<{ id?: number; url?: string; pendingUrl?: string }>) => tabs.find((t) => t.id !== undefined && t.id !== self?.id && !ours(t));
        const active = await chrome.tabs.query({ active: true, lastFocusedWindow: true, windowType: "normal" });
        const tab = pick(active) ?? pick(await chrome.tabs.query({ active: true, windowType: "normal" }));
        if (!tab?.id) throw new Error(active.some(ours) ? "The active tab is one of Felt Transcribe's own pages. Switch to your meeting's tab, then press Start." : "There is no browser tab to capture. Open the meeting in a tab first.");
        const r = await send<{ ok: boolean; streamId?: string; error?: string }>({ to: "background", type: "stream-id", tabId: tab.id });
        // Without a stream id (the toolbar button was not clicked on this tab), the offscreen document asks Chrome's
        // tab picker instead: "" means "use the picker".
        streamId = r?.ok && r.streamId ? r.streamId : "";
      }
      if (!o.tab && !o.mic) throw new Error("Choose the meeting's tab, the microphone, or both.");
      // The meeting is created here; the offscreen document records into it (both documents host the same application
      // on the same FeltDB state).
      const meeting = await createMeeting({ title: o.title, startedAt: Date.now(), sources: [...(o.tab ? ["tab" as const] : []), ...(o.mic ? ["mic" as const] : [])], model: settings.model, origin: null });
      await send({ to: "background", type: "ensure-offscreen" });
      const answer = await send<{ ok: boolean; error?: string }>({ to: "offscreen", type: "start", streamId, mic: o.mic, meeting, settings });
      if (!answer?.ok) {
        await updateMeeting(meeting.id, { status: "interrupted", endedAt: Date.now() }).catch(() => undefined);
        throw new Error(answer?.error ?? "The recording did not start.");
      }
    },
    async pause(value) { await send({ to: "offscreen", type: "pause", value }); },
    async stop() {
      await send({ to: "offscreen", type: "stop" });
      await send({ to: "background", type: "close-offscreen" }); // release the devices' last references and the model
    },
    async current() {
      if (!(await offscreenAlive())) return null;
      return (await send<RecordingState | null>({ to: "offscreen", type: "state" })) ?? null;
    },
    subscribe(l) { listeners.add(l); return () => listeners.delete(l); },
    async allowMicrophone() {
      try {
        (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((t) => t.stop());
        return true;
      } catch {
        // A side panel may not show the browser's prompt: ask in a tab of this extension instead.
        await chrome.tabs.create({ url: chrome.runtime.getURL("sidepanel.html#allow-microphone") });
        return false;
      }
    },
  };
}
