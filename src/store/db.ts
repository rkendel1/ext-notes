/**
 * The application's data, through its FeltKit functions (feltkit/): meetings, their transcript segments, generated
 * summaries, research and settings. Whoever hosts the application keeps them: in the extension, FeltKit's browser
 * artifact host runs the compiled application on FeltDB over IndexedDB (src/host.ts); on the web, the page's FeltKit
 * instance. This module does not know which: it calls the same functions through the client it is given.
 *
 * A segment keeps what recognition produced (`asrText`, which no function changes) apart from what the person made of
 * it (`text`). Summaries and research are their own records, citing what they used.
 */
import type { createClient } from "@feltdb/feltkit/client";
import { api } from "../../feltkit/_generated/api";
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

type Client = ReturnType<typeof createClient>;
let client: Client | null = null;
let ready: Promise<Client> | null = null;
/** The client of whatever hosts the application (src/host.ts). Set once per document. */
export function useAppClient(c: Client | Promise<Client>) {
  ready = Promise.resolve(c).then((value) => (client = value));
}
export async function appClient(): Promise<Client> {
  if (client) return client;
  if (!ready) throw new Error("The application's host is not open in this document.");
  return ready;
}
const q = async <T>(fn: any, args: unknown = {}): Promise<T> => (await appClient()).query(fn, args as never) as Promise<T>;
const m = async <T>(fn: any, args: unknown = {}): Promise<T> => (await appClient()).mutation(fn, args as never) as Promise<T>;

export const listMeetings = () => q<Meeting[]>(api.meetings.list);
export const getMeeting = async (id: string) => (await q<Meeting | null>(api.meetings.get, { id })) ?? undefined;
export const createMeeting = async (fields: Pick<Meeting, "title" | "startedAt" | "sources" | "model" | "origin">): Promise<Meeting> => {
  const id = await m<string>(api.meetings.create, fields);
  return { ...fields, id, endedAt: null, durationS: 0, status: "recording" };
};
export const updateMeeting = (id: string, patch: Partial<Pick<Meeting, "title" | "endedAt" | "durationS" | "status" | "sources">>) => m<Meeting>(api.meetings.update, { id, ...patch });
/** Deletes a meeting and everything recorded or generated for it (one transaction). */
export const deleteMeeting = (id: string) => m<{ segments: number; summaries: number; research: number }>(api.meetings.remove, { id });

export const segmentsOf = (meetingId: string) => q<Segment[]>(api.segments.of, { meetingId });
export const addSegment = (s: Pick<Segment, "meetingId" | "source" | "start" | "end" | "asrText" | "model" | "decodeMs">) => m<Segment>(api.segments.add, s);
export const editSegment = (id: string, text: string) => m<Segment>(api.segments.edit, { id, text });

export const summariesOf = (meetingId: string) => q<Summary[]>(api.summaries.of, { meetingId });
export const addSummary = ({ id: _ignored, ...s }: Summary) => m<string>(api.summaries.add, s);

type ResearchRow = { id: string; meetingId: string; createdAt: number; kind: "search" | "eve"; status: "running" | "done" | "failed"; detail: Record<string, unknown> };
export async function researchOf(meetingId: string): Promise<ResearchArtifact[]> {
  return (await q<ResearchRow[]>(api.research.of, { meetingId })).map((r) => ({ ...(r.detail as object), id: r.id, meetingId: r.meetingId, createdAt: r.createdAt, kind: r.kind, status: r.status }) as ResearchArtifact);
}
/** Records an artifact (no id: a new one) and returns its id. */
export async function putResearch(a: ResearchArtifact): Promise<string> {
  const { id, meetingId, createdAt, kind, status, ...detail } = a;
  return m<string>(api.research.put, { ...(id ? { id } : {}), meetingId, createdAt, kind, status, detail: JSON.parse(JSON.stringify(detail)) });
}

export const getPreferences = () => q<Record<string, unknown>>(api.preferences.get);
export const setPreferences = (values: Record<string, unknown>) => m<boolean>(api.preferences.set, { values });

/** What the browser will let this app keep (navigator.storage), for the settings screen. */
export async function storageEstimate(): Promise<{ usage: number; quota: number; persisted: boolean }> {
  const e = await navigator.storage?.estimate?.();
  return { usage: e?.usage ?? 0, quota: e?.quota ?? 0, persisted: (await navigator.storage?.persisted?.()) ?? false };
}
