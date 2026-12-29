/**
 * Optional: keep a copy of a transcript on the FeltKit instance the app is connected to (feltkit/transcripts.ts).
 * Shown only when there is an instance. Signing in uses FeltKit's own SignIn component.
 */
import { useState } from "react";
import { SignIn, useMutation, useSession } from "@feltdb/feltkit/react";
import { api } from "../feltkit/_generated/api";
import { toJson } from "./export/formats";
import type { Meeting, Segment, Summary } from "./store/db";

export function Archive({ meeting, segments, summaries, onError }: { meeting: Meeting; segments: Segment[]; summaries: Summary[]; onError: (e: string) => void }) {
  const { session } = useSession();
  const archive = useMutation(api.transcripts.archive);
  const [done, setDone] = useState<string | null>(null);
  const [signIn, setSignIn] = useState(false);
  const principal = session?.principal;
  return (
    <section className="card" data-testid="archive">
      <h2>Archive on your FeltKit instance</h2>
      {principal ? (
        <div className="row">
          <span className="small muted">Signed in as {principal.displayName ?? principal.id}. A copy of the JSON export is stored in the instance's FeltDB; the copy here stays.</span>
          <button className="btn" onClick={() => archive({ document: toJson(meeting, segments, summaries) }).then(() => setDone(new Date().toLocaleTimeString()), (e) => onError((e as Error).message))}>Archive a copy</button>
          {done ? <span className="small">Archived at {done}.</span> : null}
        </div>
      ) : signIn ? <SignIn bare title="Sign in to archive" onSignedIn={() => setSignIn(false)} /> : (
        <div className="row"><span className="small muted">Optional. Sign in on the instance to keep copies there.</span><button className="btn" onClick={() => setSignIn(true)}>Sign in</button></div>
      )}
    </section>
  );
}
