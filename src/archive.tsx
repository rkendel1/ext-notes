/**
 * Optional: keep a copy of a transcript on the FeltKit instance the extension is connected to. The instance runs the
 * same application, so the copy is the application's own `meetings:importCopy` there (a new meeting of the signed-in
 * person, the copy here staying). Shown only when there is an instance; rendered inside that instance's provider.
 * Signing in uses FeltKit's own SignIn component.
 */
import { useState } from "react";
import { SignIn, useMutation, useSession } from "@feltdb/feltkit/react";
import { api } from "../feltkit/_generated/api";
import type { Meeting, Segment, Summary } from "./store/db";

export function Archive({ meeting, segments, summaries, onError }: { meeting: Meeting; segments: Segment[]; summaries: Summary[]; onError: (e: string) => void }) {
  const { session } = useSession();
  const archive = useMutation(api.meetings.importCopy);
  const [done, setDone] = useState<string | null>(null);
  const [signIn, setSignIn] = useState(false);
  const principal = session?.principal;
  return (
    <section className="card" data-testid="archive">
      <h2>Archive on your FeltKit instance</h2>
      {principal ? (
        <div className="row">
          <span className="small muted">Signed in as {principal.displayName ?? principal.id}. A copy is kept by the application on that instance; the copy here stays.</span>
          <button className="btn" onClick={() => archive({
            meeting: { title: meeting.title, startedAt: meeting.startedAt, endedAt: meeting.endedAt, durationS: meeting.durationS, sources: meeting.sources, model: meeting.model },
            segments: segments.map((s) => ({ ref: s.id, source: s.source, start: s.start, end: s.end, asrText: s.asrText, text: s.text, editedAt: s.editedAt, model: s.model })),
            summaries: summaries as never,
          }).then(() => setDone(new Date().toLocaleTimeString()), (e) => onError((e as Error).message))}>Archive a copy</button>
          {done ? <span className="small">Archived at {done}.</span> : null}
        </div>
      ) : signIn ? <SignIn bare title="Sign in to archive" onSignedIn={() => setSignIn(false)} /> : (
        <div className="row"><span className="small muted">Optional. Sign in on the instance to keep copies there.</span><button className="btn" onClick={() => setSignIn(true)}>Sign in</button></div>
      )}
    </section>
  );
}
