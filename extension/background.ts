/**
 * The app's part of the extension's service worker (FeltKit's own part opens the side panel and locks storage).
 * It creates the offscreen document a recording runs in, shows a recording badge on the toolbar button, and
 * closes the document when the panel says the recording has ended. It holds no recording state: the offscreen document does, and the
 * worker may be stopped at any time (the pattern of Chrome's tabcapture-recorder sample, Apache-2.0).
 */
import { OFFSCREEN_PATH, type RecorderBroadcast, type ToBackground } from "../src/recorder/messages";

declare const chrome: any;

async function ensureOffscreen() {
  const existing = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  if (existing.length) return;
  await chrome.offscreen.createDocument({ url: OFFSCREEN_PATH, reasons: ["USER_MEDIA", "DISPLAY_MEDIA"], justification: "Transcribes the meeting tab and microphone the person chose, in this browser." });
}

chrome.runtime.onMessage.addListener((m: ToBackground | RecorderBroadcast, _sender: unknown, reply: (v: unknown) => void) => {
  if ((m as ToBackground)?.to === "background") {
    const msg = m as ToBackground;
    const work: Promise<unknown> =
      msg.type === "ensure-offscreen" ? ensureOffscreen()
      : msg.type === "stream-id" ? chrome.tabCapture.getMediaStreamId({ targetTabId: msg.tabId }).then((streamId: string) => ({ streamId }))
      : chrome.offscreen.closeDocument().catch(() => undefined);
    work.then((v) => reply({ ok: true, ...(v as object) }), (e: Error) => reply({ ok: false, error: e.message }));
    return true;
  }
  if ((m as RecorderBroadcast)?.from === "recorder" && (m as RecorderBroadcast).event.type === "state") {
    const status = (m as RecorderBroadcast).event.type === "state" ? ((m as RecorderBroadcast).event as any).state.status : null;
    const text = status === "recording" ? "REC" : status === "paused" ? "II" : "";
    void chrome.action.setBadgeText({ text });
    if (text) void chrome.action.setBadgeBackgroundColor({ color: status === "recording" ? "#c62828" : "#757575" });
  }
  return false;
});
