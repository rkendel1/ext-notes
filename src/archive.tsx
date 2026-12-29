/**
 * Optional: keep a copy of a transcript on the FeltKit instance the extension is connected to. The instance runs the
 * same application, so the copy is the application's own `meetings:importCopy` there (a new meeting of the paired
 * person; the copy here stays). Shown only when there is an instance; rendered inside that instance's provider.
 *
 * No sign-in here: the extension is paired with the instance once, with a session token the instance issued
 * (the extension's options page). Unpaired, this says so and offers the options page.
 */
import { useState } from "react";
import { useMutation, useSession } from "@feltdb/feltkit/react";
import { api } from "../feltkit/_generated/api";
import { openExtensionOptions } from "./host";
import type { Meeting, Segment, Summary } from "./store/db";

export function Archive({ meeting, segments, summaries, onError }: { meeting: Meeting; segments: Segment[]; summaries: Summary[]; onError: (e: string) => void }) {
  const { session } = useSession();
  const archive = useMutation(api.meetings.importCopy);
  const [done, setDone] = useState<string | null>(null);
  const principal = session?.principal;
  return (
    <section className="card" data-testid="archive">
      <h2>Archive on your FeltKit instance</h2>
      {principal ? (
        <div className="row">
          <span className="small muted">Paired as {principal.displayName ?? principal.id}. A copy is kept by the application on that instance; the copy here stays.</span>
          <button className="btn" onClick={() => archive({
            meeting: { title: meeting.title, startedAt: meeting.startedAt, endedAt: meeting.endedAt, durationS: meeting.durationS, sources: meeting.sources, model: meeting.model },
            segments: segments.map((s) => ({ ref: s.id, source: s.source, start: s.start, end: s.end, asrText: s.asrText, text: s.text, editedAt: s.editedAt, model: s.model })),
            summaries: summaries as never,
          }).then(() => setDone(new Date().toLocaleTimeString()), (e) => onError((e as Error).message))}>Archive a copy</button>
          {done ? <span className="small">Archived at {done}.</span> : null}
        </div>
      ) : (
        <div className="row"><span className="small muted">Optional. This extension is not paired with the instance yet: pair it once with a session token the instance issued.</span><button className="btn" onClick={openExtensionOptions}>Pair…</button></div>
      )}
    </section>
  );
}
