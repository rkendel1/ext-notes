/**
 * The local record: meetings, their transcript segments, generated summaries and settings, in this browser's
 * IndexedDB (through `idb`). It is the authority for the local-first product; exports are copies of it.
 *
 * A segment keeps what recognition produced (`asrText`, never changed) apart from what the person made of it
 * (`text`, editable). Generated summaries are separate records that cite the segments and sources they used.
 */
import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { SourceId } from "../engine/protocol";
import type { ResearchArtifact } from "../research/types";

export interface Meeting {
  id: string;
  title: string;
  startedAt: number; // epoch ms
  endedAt: number | null;
  /** Seconds of recorded audio (pauses excluded): the clock segment times are on. */
  durationS: number;
  sources: SourceId[];
  model: string;
  /** Where it was captured, if the person allowed it to be kept (the tab's site). */
  origin: string | null;
  status: "recording" | "paused" | "stopped" | "interrupted";
}

export interface Segment {
  id: string;
  meetingId: string;
  source: SourceId;
  start: number; // seconds on the meeting's clock
  end: number;
  /** What the speech model transcribed. Never rewritten. */
  asrText: string;
  /** What the transcript says: asrText until the person edits it. */
  text: string;
  editedAt: number | null;
  model: string;
  decodeMs: number;
}

export interface SourceRef {
  /** The AppPort Search result id, and where it points. */
  id: string;
  title: string;
  url?: string;
  type: string;
  matchedTerms: string[];
  retrievedAt: string;
  searchBase: string;
}

export interface Summary {
  id: string;
  meetingId: string;
  createdAt: number;
  /** How it was made: always shown with it. */
  method: "extractive-v1";
  /** Sentences quoted from the transcript, each with the segment it came from. */
  highlights: Array<{ segmentId: string; start: number; text: string }>;
  /** Terms found in the transcript, with the selected sources that mention them. */
  terms: Array<{ term: string; count: number; sourceIds: string[] }>;
  /** External context the person chose to include. */
  sources: SourceRef[];
  /** The transcript as it stood (segment ids and their text hash), so a later edit is visible. */
  basedOn: { segments: number; digest: string };
}

interface Schema extends DBSchema {
  meetings: { key: string; value: Meeting; indexes: { startedAt: number } };
  segments: { key: string; value: Segment; indexes: { meeting: string } };
  summaries: { key: string; value: Summary; indexes: { meeting: string } };
  settings: { key: string; value: unknown };
  research: { key: string; value: ResearchArtifact; indexes: { meeting: string } };
}

let dbp: Promise<IDBPDatabase<Schema>> | null = null;
export function db(): Promise<IDBPDatabase<Schema>> {
  return (dbp ??= openDB<Schema>("felt-transcribe", 2, {
    upgrade(d, oldVersion) {
      if (oldVersion < 1) {
        d.createObjectStore("meetings", { keyPath: "id" }).createIndex("startedAt", "startedAt");
        d.createObjectStore("segments", { keyPath: "id" }).createIndex("meeting", "meetingId");
        d.createObjectStore("summaries", { keyPath: "id" }).createIndex("meeting", "meetingId");
        d.createObjectStore("settings");
      }
      if (oldVersion < 2) d.createObjectStore("research", { keyPath: "id" }).createIndex("meeting", "meetingId");
    },
  }));
}

export const newId = (): string => crypto.randomUUID();

export async function listMeetings(): Promise<Meeting[]> {
  return (await (await db()).getAllFromIndex("meetings", "startedAt")).reverse();
}
export async function getMeeting(id: string) { return (await db()).get("meetings", id); }
export async function putMeeting(m: Meeting) { await (await db()).put("meetings", m); }
export async function segmentsOf(meetingId: string): Promise<Segment[]> {
  return (await (await db()).getAllFromIndex("segments", "meeting", meetingId)).sort((a, b) => a.start - b.start || a.source.localeCompare(b.source));
}
export async function addSegment(s: Segment) { await (await db()).put("segments", s); }
export async function editSegment(id: string, text: string): Promise<Segment> {
  const d = await db();
  const s = await d.get("segments", id);
  if (!s) throw new Error("That segment no longer exists.");
  const next = { ...s, text, editedAt: text === s.asrText ? null : Date.now() };
  await d.put("segments", next);
  return next;
}
export async function summariesOf(meetingId: string): Promise<Summary[]> {
  return (await (await db()).getAllFromIndex("summaries", "meeting", meetingId)).sort((a, b) => b.createdAt - a.createdAt);
}
export async function putSummary(s: Summary) { await (await db()).put("summaries", s); }
/** Deletes a meeting and everything recorded or generated for it. */
export async function deleteMeeting(id: string) {
  const d = await db();
  const tx = d.transaction(["meetings", "segments", "summaries", "research"], "readwrite");
  for (const store of ["segments", "summaries", "research"] as const) for (const key of await tx.objectStore(store).index("meeting").getAllKeys(id)) await tx.objectStore(store).delete(key);
  await tx.objectStore("meetings").delete(id);
  await tx.done;
}
export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const v = await (await db()).get("settings", key);
  return v === undefined ? fallback : (v as T);
}
export async function setSetting(key: string, value: unknown) { await (await db()).put("settings", value, key); }
/** What the browser will let this app keep (navigator.storage), for the settings screen. */
export async function storageEstimate(): Promise<{ usage: number; quota: number; persisted: boolean }> {
  const e = await navigator.storage?.estimate?.();
  return { usage: e?.usage ?? 0, quota: e?.quota ?? 0, persisted: (await navigator.storage?.persisted?.()) ?? false };
}

export async function researchOf(meetingId: string): Promise<ResearchArtifact[]> {
  return (await (await db()).getAllFromIndex("research", "meeting", meetingId)).sort((a, b) => b.createdAt - a.createdAt);
}
export async function putResearch(a: ResearchArtifact) { await (await db()).put("research", a); }
