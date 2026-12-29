/**
 * This browser's own IndexedDB database `felt-transcribe`, apart from the application's data (which FeltDB keeps, in
 * its own `feltdb:<namespace>` database, through the application's functions). It holds two things:
 *
 *   settings   the key store's wrapping CryptoKey and sealed secrets (src/ai/keystore.ts): credentials are not
 *              application data, never go through the application's functions and never reach FeltDB or an instance
 *   meetings…  what versions before the FeltKit data model kept; `migrateLegacy` copies it into the application once
 *              and leaves it in place (nothing is deleted: the person can still export it from an older build)
 */
import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { Meeting, Segment, Summary } from "./db";

interface Legacy extends DBSchema {
  meetings: { key: string; value: Meeting; indexes: { startedAt: number } };
  segments: { key: string; value: Segment; indexes: { meeting: string } };
  summaries: { key: string; value: Summary; indexes: { meeting: string } };
  settings: { key: string; value: unknown };
  research: { key: string; value: { meetingId: string }; indexes: { meeting: string } };
}

let dbp: Promise<IDBPDatabase<Legacy>> | null = null;
export function localDb(): Promise<IDBPDatabase<Legacy>> {
  return (dbp ??= openDB<Legacy>("felt-transcribe", 2, {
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

export async function localGet<T>(key: string, fallback: T): Promise<T> {
  const v = await (await localDb()).get("settings", key);
  return v === undefined ? fallback : (v as T);
}
export async function localSet(key: string, value: unknown) { await (await localDb()).put("settings", value, key); }
export async function localDelete(key: string) { await (await localDb()).delete("settings", key); }

/**
 * Copies meetings kept by earlier versions into the application (meetings:importCopy: segments with their recognition
 * output and edits, summaries citing them), once. Returns how many were copied. `importCopy` is the application's own
 * function, so this works on whichever host runs it.
 */
export async function migrateLegacy(importCopy: (args: unknown) => Promise<string>, done: () => Promise<boolean>, markDone: () => Promise<void>): Promise<number> {
  if (await done()) return 0;
  const d = await localDb();
  let copied = 0;
  for (const m of await d.getAll("meetings")) {
    const segs = (await d.getAllFromIndex("segments", "meeting", m.id)).sort((a, b) => a.start - b.start);
    await importCopy({
      meeting: { title: m.title || "Meeting", startedAt: m.startedAt, endedAt: m.endedAt, durationS: m.durationS, sources: m.sources, model: m.model || "unknown" },
      segments: segs.map((s) => ({ ref: s.id, source: s.source, start: s.start, end: s.end, asrText: s.asrText, text: s.text, editedAt: s.editedAt, model: s.model || m.model || "unknown" })),
      summaries: await d.getAllFromIndex("summaries", "meeting", m.id),
    });
    copied += 1;
  }
  const legacySettings = await localGet<Record<string, unknown> | null>("user", null);
  await markDone();
  if (legacySettings) await localDelete("user");
  return copied;
}

/** The settings earlier versions kept here (before preferences were application data), if any. */
export const legacySettings = () => localGet<Record<string, unknown> | null>("user", null);
