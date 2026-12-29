/**
 * Research about a transcript passage: two actions, one input, two different contracts (docs/RESEARCH.md).
 *
 *   Search this         AppPort/Search, invoked directly. No model. Output: the search results, with their sources.
 *   Ask EVE about this  The EVE agent on the person's FeltKit instance, with their own model key. It decides what to
 *                       search for, retrieves through AppPort/Search (a capability it calls), and answers with
 *                       citations. Output: its answer, and the sources it cites.
 *
 * Neither changes the transcript. Each produces a separate artifact that says what made it, from what, and when.
 */
import type { ContextResult } from "../context/search";

/** What both actions receive. */
export interface PassageInput {
  meetingId: string;
  meetingTitle: string;
  /** The selected words, exactly as selected. */
  text: string;
  /** The segments the selection touches, and the time range they span (seconds on the meeting's clock). */
  segmentIds: string[];
  start: number;
  end: number;
  /** The transcript around the passage, so it can be read in context (up to two segments each side). */
  context: { before: string; after: string };
  /** The person's own instructions ("prioritize official documentation"), if any. */
  instructions?: string;
}

/** The instruction each action adds, recorded with its artifact. */
export const SEARCH_INSTRUCTION = "Search for relevant sources, documentation, references and evidence related to this passage. Return useful results with source links and concise descriptions.";
export const EVE_INSTRUCTION = "Understand the passage in its meeting context. Use AppPort/Search to discover and retrieve relevant information. Analyze the evidence, synthesize findings, explain implications and uncertainties, and return a useful answer with citations.";

export interface Citation { sourceId: string; title: string; url?: string; note?: string }

interface ArtifactBase {
  id: string;
  meetingId: string;
  createdAt: number;
  input: PassageInput;
  instruction: string;
  status: "running" | "done" | "failed";
  error?: string;
}

/** Search this: what AppPort/Search returned, as it returned it. */
export interface SearchArtifact extends ArtifactBase {
  kind: "search";
  query: string;
  searchBase: string;
  results: ContextResult[];
  notice?: string;
}

/** Ask EVE about this: the agent's answer and what it cites, from the instance's record. */
export interface EveArtifact extends ArtifactBase {
  kind: "eve";
  instance: string;
  /** The instance's research record and the agent session that answered. */
  recordId: string;
  sessionId?: string;
  answer?: string;
  uncertainties?: string;
  citations: Citation[];
  /** The searches the agent ran (its queries), from the record. */
  searches: string[];
  model?: string;
  /** True when a scripted model answered (tests and demos without a key): shown with the answer. */
  scripted?: boolean;
}

export type ResearchArtifact = SearchArtifact | EveArtifact;
