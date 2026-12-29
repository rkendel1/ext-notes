/**
 * The recording capability, as the app sees it. Two implementations, chosen by where the app runs:
 *   web        (feltkit dev / a deployed site): the page captures a shared tab and the microphone and transcribes in
 *              a worker of its own;
 *   extension  (the side panel): Chrome's tabCapture, recording in an offscreen document that outlives the panel.
 * The app's screens use only this interface.
 */
import type { SourceId } from "../engine/protocol";
import type { Segment } from "../store/db";

export interface RecordingState {
  meetingId: string;
  status: "starting" | "loading-model" | "recording" | "paused" | "stopping" | "stopped" | "error";
  startedAt: number;
  /** Seconds recorded, pauses excluded. */
  elapsedS: number;
  sources: SourceId[];
  model: string;
  message?: string;
  lagS: number;
  /** The recognizer's measured cost so far (ms per second of audio); absent until measured. */
  engine?: { vadMsPerAudioS: number; decodeMsPerAudioS: number; finalsQueued: number; partialsSkipped: number; arrivedS: Partial<Record<SourceId, number>> };
}

export type RecorderEvent =
  | { type: "state"; state: RecordingState }
  | { type: "partial"; meetingId: string; source: SourceId; start: number; text: string }
  | { type: "final"; meetingId: string; segment: Segment }
  | { type: "speech"; meetingId: string; source: SourceId; speaking: boolean }
  | { type: "progress"; file: string; loaded: number; total: number }
  | { type: "notice"; meetingId: string; message: string };

export interface StartOptions {
  title: string;
  tab: boolean;
  mic: boolean;
}

export interface Recorder {
  readonly kind: "web" | "extension";
  /** What this host can capture. */
  readonly can: { tab: boolean; mic: boolean };
  start(options: StartOptions): Promise<void>;
  pause(value: boolean): Promise<void>;
  stop(): Promise<void>;
  /** The recording in progress, if any (a reopened side panel reattaches to it). */
  current(): Promise<RecordingState | null>;
  subscribe(listener: (e: RecorderEvent) => void): () => void;
  /** Ask for microphone access where the browser shows its prompt. */
  allowMicrophone(): Promise<boolean>;
}
