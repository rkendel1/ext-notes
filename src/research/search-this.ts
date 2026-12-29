/**
 * Search this: AppPort/Search, invoked directly with the passage. No model is involved.
 *
 * AppPort Search matches terms (its REST `q`), so the query is built deterministically: the passage's content words,
 * then the content words of the person's instructions, in order, without repeats, at most 24. The artifact records
 * the exact query sent, so what was searched is never a guess.
 */
import { searchContext } from "../context/search";
import { putResearch } from "../store/db";
import { secretStatus, useSecret } from "../ai/keystore";
import { SEARCH_INSTRUCTION, type PassageInput, type SearchArtifact } from "./types";

const STOP = new Set("a an and are as at be but by can could do for from had has have how i if in into is it its just me my no not of on or our so than that the their them then there these they this to too up was we were what when where which who why will with would you your yeah okay um uh like really think know mean going get got say said thing things kind sort also maybe something lot bit way please look find search prioritize official sources".split(" "));

export function queryFor(input: PassageInput): string {
  const words = (s: string) => (s.toLowerCase().match(/[a-z][a-z0-9'-]*[a-z0-9]/g) ?? []).filter((w) => w.length >= 3 && !STOP.has(w));
  return [...new Set([...words(input.text), ...words(input.instructions ?? "")])].slice(0, 24).join(" ");
}

export async function searchThis(input: PassageInput, searchBase: string): Promise<SearchArtifact> {
  if (!searchBase || !(await secretStatus("search")).saved) throw new Error("Search this needs your AppPort Search address and key (Settings → Context).");
  const query = queryFor(input);
  if (!query) throw new Error("The selection has no words to search for.");
  const started: SearchArtifact = { id: "", meetingId: input.meetingId, createdAt: Date.now(), input, instruction: SEARCH_INSTRUCTION, status: "running", kind: "search", query, searchBase, results: [] };
  const base: SearchArtifact = { ...started, id: await putResearch(started) };
  try {
    const { results, notice } = await useSecret("search", searchBase, (apiKey) => searchContext({ baseUrl: searchBase, apiKey }, query, 10));
    const done: SearchArtifact = { ...base, status: "done", results, ...(notice ? { notice } : {}) };
    await putResearch(done);
    return done;
  } catch (e) {
    const failed: SearchArtifact = { ...base, status: "failed", error: (e as Error).message };
    await putResearch(failed);
    return failed;
  }
}
