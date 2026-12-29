import { fail } from "@feltdb/feltkit";

/** A record of the caller's, or NOT_FOUND (another person's record is not distinguishable from a missing one). */
export function mine<T extends { owner: string }>(record: T | null | undefined, owner: string, what: string): T {
  if (!record || record.owner !== owner) fail("NOT_FOUND", `No such ${what}.`);
  return record;
}
