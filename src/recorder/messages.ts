/** Messages between the side panel, the service worker and the offscreen document (chrome.runtime). */
import type { EngineSettings } from "../engine/protocol";
import type { Meeting } from "../store/db";
import type { RecorderEvent } from "./types";

export type ToOffscreen =
  | { to: "offscreen"; type: "start"; /** null: no tab; "": the tab, chosen in Chrome's picker */ streamId: string | null; mic: boolean; meeting: Meeting; settings: EngineSettings }
  | { to: "offscreen"; type: "pause"; value: boolean }
  | { to: "offscreen"; type: "stop" }
  | { to: "offscreen"; type: "state" };

export type ToBackground =
  | { to: "background"; type: "ensure-offscreen" }
  | { to: "background"; type: "close-offscreen" }
  /** A tabCapture stream id for the offscreen document, made in the service worker as Chrome's sample does. */
  | { to: "background"; type: "stream-id"; tabId: number };

/** Broadcast by the offscreen document to every extension page. */
export interface RecorderBroadcast { from: "recorder"; event: RecorderEvent }

export const OFFSCREEN_PATH = "extension/offscreen.html";
