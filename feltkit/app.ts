/**
 * Felt Transcribe's application: its collections and roles. The same compiled application runs in the browser
 * extension (FeltKit's browser artifact host, on FeltDB over IndexedDB) and on a FeltKit or AppBoundry instance; the
 * frontend calls the same functions on either and does not know which.
 *
 * Every record belongs to the person who made it (`owner`), and every function reads and writes only the caller's.
 * Recognition output is kept apart from the person's edits: a segment's `asrText` is written once, by `segments:add`,
 * and no function changes it. Generated summaries and research are their own records, citing what they used.
 *
 * Not here, by design: API credentials (they stay in the extension's own key store, never in application data), the
 * speech model (in the browser's Cache Storage) and audio (never stored).
 */
import { feltkit, s } from "@feltdb/feltkit";

export const app = feltkit({
  name: "felt-transcribe",
  description: "Local-first meeting transcription: meetings, transcripts, summaries and research, kept by whoever runs it.",
  roles: {
    // People may ask the research agent (on an instance that runs it) to investigate a passage they send it.
    member: ["transcripts.*", "research.*", "feltkit.agent.read", "feltkit.agent.write", "feltkit.workers.write"],
    viewer: ["transcripts.read"],
    // The research agent's worker: it searches and reports its answer, nothing else. It never reads transcripts:
    // what it knows of a meeting is the passage the person sent.
    researcher: ["research.search", "research.answer", "feltkit.agent.write"],
  },
  /**
   * "Ask EVE about this": an EVE agent (agent/) the instance runs, optional and replaceable. It works through two
   * capabilities (feltkit/research.ts): AppPort Search, and its answer. Its model is the one the person lends for
   * the session from the extension, with their own key, which never enters the agent (sessionModels).
   * Neither the extension nor an AppBoundry artifact runs it.
   */
  eve: {
    research: {
      displayName: "EVE research",
      roles: ["researcher"],
      capabilities: ["research.search", "research.answer"],
      sessionModels: { providers: ["anthropic"] },
      sessions: "owner",
    },
  },
  auth: { accounts: { roles: ["member"] } },
  dev: {
    users: [
      { id: "ada", name: "Ada Lovelace", roles: ["member"] },
      { id: "grace", name: "Grace Hopper", roles: ["viewer"] },
    ],
  },
});

export const SOURCE = s.enum(["tab", "mic"]);
export const STATUS = s.enum(["recording", "paused", "stopped", "interrupted"]);

export const meetings = app.collection(
  "meetings",
  {
    owner: s.string(),
    title: s.string({ minLength: 1, maxLength: 200 }),
    startedAt: s.number(),
    endedAt: s.nullable(s.number()),
    /** Seconds of recorded audio (pauses excluded): the clock segment times are on. */
    durationS: s.number({ minimum: 0 }),
    sources: s.array(SOURCE),
    model: s.string({ maxLength: 120 }),
    /** Where it was captured (the tab's site), when the person allowed it to be kept. */
    origin: s.nullable(s.string({ maxLength: 500 })),
    status: STATUS,
  },
  { indexes: [{ fields: ["owner", "startedAt"] }] },
);

export const segments = app.collection(
  "segments",
  {
    owner: s.string(),
    meetingId: s.string(),
    source: SOURCE,
    start: s.number({ minimum: 0 }),
    end: s.number({ minimum: 0 }),
    /** What the speech model transcribed. Never rewritten. */
    asrText: s.string({ maxLength: 20_000 }),
    /** What the transcript says: asrText until the person edits it. */
    text: s.string({ maxLength: 20_000 }),
    editedAt: s.nullable(s.number()),
    model: s.string({ maxLength: 120 }),
    decodeMs: s.number({ minimum: 0 }),
  },
  { indexes: [{ fields: ["meetingId", "start"] }] },
);

const SourceRef = s.object({
  id: s.string(),
  title: s.string(),
  url: s.optional(s.string()),
  type: s.string(),
  matchedTerms: s.array(s.string()),
  retrievedAt: s.string(),
  searchBase: s.string(),
});

export const summaries = app.collection(
  "summaries",
  {
    owner: s.string(),
    meetingId: s.string(),
    createdAt: s.number(),
    /** How it was made: always shown with it. */
    method: s.literal("extractive-v1"),
    highlights: s.array(s.object({ segmentId: s.string(), start: s.number(), text: s.string() })),
    terms: s.array(s.object({ term: s.string(), count: s.number(), sourceIds: s.array(s.string()) })),
    sources: s.array(SourceRef),
    /** The transcript as it stood, so a later edit is visible. */
    basedOn: s.object({ segments: s.number(), digest: s.string() }),
  },
  { indexes: [{ fields: ["meetingId", "createdAt"] }] },
);

/**
 * A research artifact about a passage ("Search this", "Ask EVE about this"): attributable output, never a change to
 * the transcript. `detail` is the artifact as the frontend made it (src/research/types.ts), validated there.
 */
export const research = app.collection(
  "research",
  {
    owner: s.string(),
    meetingId: s.string(),
    createdAt: s.number(),
    kind: s.enum(["search", "eve"]),
    status: s.enum(["running", "done", "failed"]),
    detail: s.record(s.unknown()),
  },
  { indexes: [{ fields: ["meetingId", "createdAt"] }] },
);

/** The person's settings (one record each). */
export const preferences = app.collection("preferences", { owner: s.string(), values: s.record(s.unknown()) }, { unique: [["owner"]] });
