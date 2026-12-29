/**
 * The application's backend, used only when the person connects the app to a FeltKit instance. Transcription,
 * the transcript library and export run in the browser and need none of this (src/). What lives here is an
 * optional archive: a copy of a transcript the person chose to keep on their own instance, in its FeltDB.
 */
import { feltkit, s } from "@feltdb/feltkit";

export const app = feltkit({
  name: "felt-transcribe",
  description: "Local-first meeting transcription in Chrome's side panel. Optional archive on your own FeltKit instance.",
  roles: {
    member: ["transcripts.*"],
    viewer: ["transcripts.read"],
  },
  auth: { accounts: { roles: ["member"] } },
  dev: {
    users: [
      { id: "ada", name: "Ada Lovelace", roles: ["member"] },
      { id: "grace", name: "Grace Hopper", roles: ["viewer"] },
    ],
  },
});

/** One archived transcript: the JSON export as the browser produced it, plus what lists need. */
export const transcripts = app.collection(
  "transcripts",
  {
    meetingId: s.string({ minLength: 1, maxLength: 64 }),
    owner: s.string(),
    title: s.string({ minLength: 1, maxLength: 200 }),
    startedAt: s.number(),
    durationS: s.number(),
    segments: s.number(),
    model: s.string({ maxLength: 120 }),
    /** felt-transcribe.transcript/1 JSON, verbatim. */
    document: s.string({ maxLength: 4_000_000 }),
    archivedAt: s.number(),
  },
  { unique: [["owner", "meetingId"]], indexes: [{ fields: ["owner", "startedAt"] }] },
);
