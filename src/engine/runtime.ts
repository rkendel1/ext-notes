/**
 * Runs one recording: starts the session, writes every final segment to the application as it arrives (so a
 * closed panel, a crash or a closed browser loses at most the utterance in progress), keeps the meeting's state,
 * and reports RecorderEvents. Used by the web recorder in the page and by the extension's offscreen document.
 */
import { startSession, type Session, type SessionSource } from "./session";
import type { EngineSettings } from "./protocol";
import { addSegment, updateMeeting, type Meeting } from "../store/db";
import type { RecorderEvent, RecordingState } from "../recorder/types";

export interface Recording {
  state(): RecordingState;
  pause(value: boolean): Promise<void>;
  stop(): Promise<void>;
}

export async function runRecording(meeting: Meeting, settings: EngineSettings, sources: SessionSource[], emit: (e: RecorderEvent) => void): Promise<Recording> {
  let status: RecordingState["status"] = "loading-model";
  let message: string | undefined;
  let lagS = 0;
  let engine: RecordingState["engine"];
  let recordedMs = 0;
  let runningSince: number | null = null;
  const elapsed = () => (recordedMs + (runningSince ? performance.now() - runningSince : 0)) / 1000;
  const state = (): RecordingState => ({ meetingId: meeting.id, status, startedAt: meeting.startedAt, elapsedS: +elapsed().toFixed(1), sources: meeting.sources, model: meeting.model, lagS, ...(engine ? { engine } : {}), ...(message ? { message } : {}) });
  const publish = () => emit({ type: "state", state: state() });
  const save = async (patch: Partial<Pick<Meeting, "status" | "endedAt" | "durationS">>) => { Object.assign(meeting, patch); await updateMeeting(meeting.id, patch); };

  await save({ status: "recording" });
  publish();
  let session: Session;
  try {
    session = await startSession(settings, sources, (e) => {
      switch (e.type) {
        case "progress": emit(e); break;
        case "stats": engine = { vadMsPerAudioS: e.vadMsPerAudioS, decodeMsPerAudioS: e.decodeMsPerAudioS, finalsQueued: e.finalsQueued, partialsSkipped: e.partialsSkipped, arrivedS: e.arrivedS }; break;
        case "partial": emit({ type: "partial", meetingId: meeting.id, source: e.source, start: e.start, text: e.text }); break;
        case "speech": emit({ type: "speech", meetingId: meeting.id, source: e.source, speaking: e.speaking }); break;
        case "lag": if (Math.abs(e.seconds - lagS) >= 0.5 || (e.seconds === 0 && lagS !== 0)) { lagS = e.seconds; publish(); } break;
        case "final": {
          // Written in arrival order (one host call at a time); the application assigns the id.
          void addSegment({ meetingId: meeting.id, source: e.source, start: e.start, end: e.end, asrText: e.text, model: settings.model, decodeMs: e.decodeMs }).then(
            (segment) => { void save({ durationS: +elapsed().toFixed(1) }); emit({ type: "final", meetingId: meeting.id, segment }); },
            (error) => emit({ type: "notice", meetingId: meeting.id, message: `A transcript segment could not be saved: ${(error as Error).message}` }),
          );
          break;
        }
        case "source-ended": emit({ type: "notice", meetingId: meeting.id, message: e.source === "tab" ? "The tab's audio ended (the tab was closed or navigated). The microphone, if on, is still being transcribed." : "The microphone stopped." }); break;
        case "restarted": emit({ type: "notice", meetingId: meeting.id, message: `Recognition restarted after a failure (${e.count}). Speech during the restart may be missing.` }); break;
        case "error": if (e.fatal) { status = "error"; message = e.message; publish(); } else emit({ type: "notice", meetingId: meeting.id, message: e.message }); break;
      }
    });
  } catch (e) {
    for (const s of sources) for (const t of s.stream.getTracks()) t.stop();
    status = "error"; message = (e as Error).message;
    await save({ status: "interrupted", endedAt: Date.now() });
    publish();
    throw e;
  }
  status = "recording"; runningSince = performance.now(); message = undefined;
  publish();
  const tick = setInterval(publish, 1000);

  return {
    state,
    async pause(value) {
      if (status !== "recording" && status !== "paused") return;
      session.pause(value);
      if (value && runningSince) { recordedMs += performance.now() - runningSince; runningSince = null; }
      if (!value && !runningSince) runningSince = performance.now();
      status = value ? "paused" : "recording";
      await save({ status: value ? "paused" : "recording", durationS: +elapsed().toFixed(1) });
      publish();
    },
    async stop() {
      status = "stopping"; publish();
      if (runningSince) { recordedMs += performance.now() - runningSince; runningSince = null; }
      await session.stop();
      clearInterval(tick);
      status = "stopped";
      await save({ status: "stopped", endedAt: Date.now(), durationS: +elapsed().toFixed(1) });
      publish();
    },
  };
}
