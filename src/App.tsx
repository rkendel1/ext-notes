/**
 * Felt Transcribe: record a meeting tab and/or the microphone, see it transcribed live, keep it in this browser,
 * edit and export it, and optionally add context from AppPort Search. The same app runs as a web page and in
 * Chrome's side panel; src/host.ts is the only place that knows which.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getRecorder, isExtension, openExtensionOptions } from "./host";
import type { RecorderEvent, RecordingState } from "./recorder/types";
import { DEFAULT_USER_SETTINGS, loadSettings, saveSettings, type UserSettings } from "./recorder/settings";
import { MODELS, install, installedFiles, isInstalled, uninstall } from "./engine/models";
import { addSummary, deleteMeeting, editSegment, getMeeting, listMeetings, segmentsOf, storageEstimate, summariesOf, updateMeeting, type Meeting, type Segment, type Summary } from "./store/db";
import { exportFile, summaryMarkdown, SOURCE_LABEL, type Format } from "./export/formats";
import { extractTerms, summarize } from "./context/summary";
import type { ContextResult } from "./context/search";
import { chooseSearcher } from "./context/searcher";
import { Archive } from "./archive";
import { FeltKitProvider } from "@feltdb/feltkit/react";
import type { FeltKitClient } from "./host";
import { allowDestination, removeSecret, saveSecret, secretStatus, useSecret } from "./ai/keystore";
import { askEve } from "./research/ask-eve";
import { ConnectInstance } from "./connect-instance";
import { PROVIDERS, keyService, modelsFor, providerById, type ModelChoice } from "./ai/providers";
import { passageFromSegment, passageFromSelection } from "./research/passage";
import { searchThis } from "./research/search-this";
import type { PassageInput, ResearchArtifact } from "./research/types";
import { researchOf } from "./store/db";

type View = { name: "record" } | { name: "library" } | { name: "meeting"; id: string } | { name: "settings" } | { name: "allow-microphone" };

const clock = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const parseView = (): View => {
  const h = location.hash;
  if (h === "#allow-microphone") return { name: "allow-microphone" };
  const m = /^#\/meeting\/(.+)$/.exec(h);
  if (m) return { name: "meeting", id: decodeURIComponent(m[1]!) };
  if (h === "#/library") return { name: "library" };
  if (h === "#/settings") return { name: "settings" };
  return { name: "record" };
};
const go = (hash: string) => { location.hash = hash; };

function download(name: string, type: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function App({ instance }: { instance: FeltKitClient | null }) {
  const [view, setView] = useState<View>(parseView);
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_USER_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const [state, setState] = useState<RecordingState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const recorder = useMemo(getRecorder, []);

  useEffect(() => {
    const on = () => setView(parseView());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  useEffect(() => {
    void (async () => {
      const s = await loadSettings();
      setSettings(s);
      setLoaded(true);
      const cur = await recorder.current().catch(() => null);
      setState(cur);
      // A meeting left "recording" with no recorder behind it was interrupted (the page or browser closed).
      for (const m of await listMeetings()) if ((m.status === "recording" || m.status === "paused") && m.id !== cur?.meetingId) await updateMeeting(m.id, { status: "interrupted" });
      // Retention: meetings older than the person's limit are deleted, with everything generated from them.
      if (s.retentionDays > 0) for (const m of await listMeetings()) if (m.status !== "recording" && Date.now() - m.startedAt > s.retentionDays * 86400_000) await deleteMeeting(m.id);
    })();
  }, [recorder]);
  useEffect(() => recorder.subscribe((e) => { if (e.type === "state") setState(e.state); }), [recorder]);

  const update = async (patch: Partial<UserSettings>) => { const next = { ...settings, ...patch }; setSettings(next); await saveSettings(next); };
  const active = state && !["stopped", "error"].includes(state.status);

  if (!loaded) return null;
  if (view.name === "allow-microphone") return <AllowMicrophone />;
  return (
    <div className="app">
      <header className="bar">
        <h1>Felt Transcribe</h1>
        {active ? <span className={`pill ${state!.status === "recording" ? "rec" : ""}`} aria-live="polite"><span className="dot" />{state!.status === "recording" ? "Transcribing" : state!.status === "paused" ? "Paused" : state!.status === "loading-model" ? "Loading model" : state!.status} {clock(state!.elapsedS)}</span> : null}
        <nav>
          <button className={view.name === "record" ? "on" : ""} onClick={() => go("#/")}>Record</button>
          <button className={view.name === "library" || view.name === "meeting" ? "on" : ""} onClick={() => go("#/library")}>Transcripts</button>
          <button className={view.name === "settings" ? "on" : ""} onClick={() => go("#/settings")}>Settings</button>
        </nav>
      </header>
      {error ? <div className="notice error" role="alert">{error} <button className="btn" onClick={() => setError(null)}>Dismiss</button></div> : null}
      {view.name === "record" ? <RecordView settings={settings} update={update} state={state} onError={setError} instance={instance} /> : null}
      {view.name === "library" ? <Library /> : null}
      {view.name === "meeting" ? <MeetingView id={view.id} settings={settings} instance={instance} onError={setError} /> : null}
      {view.name === "settings" ? <SettingsView settings={settings} update={update} onError={setError} instance={instance} /> : null}
    </div>
  );
}

function Consent({ onAccept }: { onAccept: () => void }) {
  return (
    <section className="card">
      <h2>Before you record</h2>
      <p>This app transcribes the audio of a tab you choose and, if you allow it, your microphone. Everything stays in this browser: no audio or text is sent anywhere, and audio is not kept once it is transcribed.</p>
      <p><b>The recording indicator here is only shown to you.</b> Other participants are not told that you are transcribing. In many places you need their consent to record or transcribe a conversation. Tell them, and follow your organization's rules.</p>
      <button className="btn primary" onClick={onAccept}>I understand</button>
    </section>
  );
}

function ModelCard({ settings, update, onError, onInstalled }: { settings: UserSettings; update: (p: Partial<UserSettings>) => Promise<void>; onError: (e: string) => void; onInstalled?: () => void }) {
  const [installed, setInstalled] = useState<boolean | null>(null);
  const [progress, setProgress] = useState<Record<string, { loaded: number; total: number }> | null>(null);
  const refresh = useCallback(() => void isInstalled(settings.model).then(setInstalled), [settings.model]);
  useEffect(refresh, [refresh]);
  const info = MODELS.find((m) => m.id === settings.model) ?? MODELS[0]!;
  const loaded = progress ? Object.values(progress).reduce((a, p) => a + p.loaded, 0) : 0;
  const total = progress ? Object.values(progress).reduce((a, p) => a + p.total, 0) : 0;
  return (
    <section className="card" data-testid="model">
      <h2>Speech model</h2>
      <div className="row">
        <select value={settings.model} onChange={(e) => void update({ model: e.target.value })} disabled={Boolean(progress)} aria-label="Speech model">
          {MODELS.map((m) => <option key={m.id} value={m.id}>{m.label} · {m.downloadMB} MB</option>)}
        </select>
        {installed ? <span className="pill" data-testid="model-ready">Installed · works offline</span> : null}
        {installed === false && !progress ? (
          <button className="btn primary" onClick={() => {
            setProgress({});
            install(settings.model, (p) => setProgress((cur) => ({ ...cur, [p.file]: { loaded: p.loaded, total: p.total } })))
              .then(() => { setProgress(null); refresh(); onInstalled?.(); }, (e) => { setProgress(null); onError(`The model could not be installed: ${(e as Error).message}. Check the connection and try again.`); });
          }}>Install ({info.downloadMB} MB, once)</button>
        ) : null}
      </div>
      <p className="small muted">{info.note} It is downloaded from huggingface.co once, kept in this browser, and runs here. Recognition never sends audio anywhere.</p>
      {progress ? <div className="progress" aria-label="Download progress"><div style={{ width: `${total ? Math.round((100 * loaded) / total) : 2}%` }} /></div> : null}
    </section>
  );
}

function RecordView({ settings, update, state, onError, instance }: { settings: UserSettings; update: (p: Partial<UserSettings>) => Promise<void>; state: RecordingState | null; onError: (e: string) => void; instance: FeltKitClient | null }) {
  const recorder = getRecorder();
  const [tab, setTab] = useState(true);
  const [mic, setMic] = useState(settings.micByDefault);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [finals, setFinals] = useState<Segment[]>([]);
  const [partials, setPartials] = useState<Partial<Record<"tab" | "mic", { start: number; text: string }>>>({});
  const [notices, setNotices] = useState<string[]>([]);
  const [installed, setInstalled] = useState<boolean | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const meetingId = state?.meetingId;
  // Research while recording: a passage of the live transcript, and what was found for this meeting so far.
  const [live, setLive] = useState<Meeting | null>(null);
  const [passage, setPassage] = useState<PassageInput | null>(null);
  const [research, setResearch] = useState<ResearchArtifact[]>([]);
  useEffect(() => {
    setPassage(null);
    if (!meetingId) { setLive(null); setResearch([]); return; }
    void getMeeting(meetingId).then((m) => setLive(m ?? null));
    void researchOf(meetingId).then(setResearch);
  }, [meetingId]);
  const active = state && !["stopped", "error"].includes(state.status);

  const recheck = useCallback(() => void isInstalled(settings.model).then(setInstalled), [settings.model]);
  useEffect(recheck, [recheck, state?.status]);
  // Reattach: the segments already saved for the recording in progress.
  useEffect(() => { if (meetingId) void segmentsOf(meetingId).then(setFinals); }, [meetingId]);
  useEffect(() => recorder.subscribe((e: RecorderEvent) => {
    if (e.type === "final") { setFinals((f) => (f.some((x) => x.id === e.segment.id) ? f : [...f, e.segment].sort((a, b) => a.start - b.start))); setPartials((p) => ({ ...p, [e.segment.source]: undefined })); }
    if (e.type === "partial") setPartials((p) => ({ ...p, [e.source]: { start: e.start, text: e.text } }));
    if (e.type === "speech" && !e.speaking) setTimeout(() => setPartials((p) => ({ ...p, [e.source]: undefined })), 4000);
    if (e.type === "notice") setNotices((n) => [...n.slice(-3), e.message]);
  }), [recorder]);
  // Block body: in current Chrome scrollIntoView() returns a Promise, which React would take for a cleanup function.
  useEffect(() => { if (!passage) void end.current?.scrollIntoView?.({ block: "nearest" }); }, [finals.length, partials, passage]);

  if (!settings.consentAcknowledged) return <Consent onAccept={() => void update({ consentAcknowledged: true })} />;
  const act = (f: () => Promise<void>) => async () => { setBusy(true); try { await f(); } catch (e) { onError((e as Error).message); } finally { setBusy(false); } };
  const start = act(async () => {
    setFinals([]); setPartials({}); setNotices([]);
    await recorder.start({ title: title.trim() || `Meeting ${new Date().toLocaleString()}`, tab, mic });
  });

  return (
    <>
      {installed === false ? <ModelCard settings={settings} update={update} onError={onError} onInstalled={recheck} /> : null}
      <section className="card">
        <h2>Record</h2>
        {!active ? (
          <>
            <div className="row">
              <input type="text" className="grow" placeholder="Title (optional)" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Title" />
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <label className="check"><input type="checkbox" checked={tab} onChange={(e) => setTab(e.target.checked)} disabled={!recorder.can.tab} /> {isExtension ? "This tab's audio" : "A tab's audio (you choose it)"}</label>
              <label className="check"><input type="checkbox" checked={mic} onChange={(e) => setMic(e.target.checked)} disabled={!recorder.can.mic} /> My microphone</label>
              <span className="grow" />
              <button className="btn primary" data-testid="start" disabled={busy || !installed || (!tab && !mic)} onClick={start}>Start</button>
            </div>
            {mic ? <p className="small muted">Use headphones when the microphone is on: otherwise it also hears the meeting, and those words are transcribed twice.</p> : null}
          </>
        ) : (
          <div className="row">
            <span data-testid="status">{state!.status === "loading-model" ? "Loading the model…" : state!.status === "paused" ? "Paused" : state!.status === "stopping" ? "Finishing…" : "Transcribing"}</span>
            <span className="muted small">{state!.sources.map((s) => SOURCE_LABEL[s]).join(" + ")}</span>
            {state!.lagS > 5 ? <span className="pill" title="Recognition is behind real time">{Math.round(state!.lagS)} s behind</span> : null}
            <span className="grow" />
            {state!.status === "recording" || state!.status === "paused" ? <button className="btn" data-testid="pause" disabled={busy} onClick={act(() => recorder.pause(state!.status === "recording"))}>{state!.status === "paused" ? "Resume" : "Pause"}</button> : null}
            <button className="btn danger" data-testid="stop" disabled={busy || state!.status === "stopping"} onClick={act(async () => { const id = state!.meetingId; await recorder.stop(); go(`#/meeting/${encodeURIComponent(id)}`); })}>Stop and save</button>
          </div>
        )}
        {state?.status === "error" ? <div className="notice error">{state.message}</div> : null}
      </section>
      {notices.map((n, i) => <div key={i} className="notice warn">{n}</div>)}
      {active || finals.length ? (
        <section className="card" aria-live="polite">
          <h2>Live transcript</h2>
          <p className="small muted">Every line as it is transcribed. Select lines, or press Research on one, to search or ask EVE while the meeting goes on.</p>
          <div className="transcript" data-testid="live" onMouseUp={() => { if (live) { const p = passageFromSelection(getSelection(), live, finals); if (p) setPassage(p); } }}>
            {finals.map((s) => <SegmentRow key={s.id} s={s} onResearch={live ? (id) => setPassage(passageFromSegment(live, finals, id)) : undefined} />)}
            {(["tab", "mic"] as const).map((src) => partials[src] ? (
              <div key={src} className="seg partial" data-testid={`partial-${src}`}>
                <div className="meta"><b>{SOURCE_LABEL[src]}</b>{clock(partials[src]!.start)}</div>
                <div className="text">{partials[src]!.text} <span className="small">(live, not yet final)</span></div>
              </div>
            ) : null)}
            <div ref={end} />
          </div>
          {!finals.length && !Object.values(partials).some(Boolean) ? <p className="muted small">Waiting for speech…</p> : null}
          {passage ? <PassageActions passage={passage} settings={settings} instance={instance} onClose={() => setPassage(null)} onDone={(a) => { setResearch((r) => [a, ...r.filter((x) => x.id !== a.id)]); setPassage(null); }} onError={onError} /> : null}
        </section>
      ) : null}
      {(active || finals.length) && research.length ? <ResearchPanel artifacts={research} /> : null}
    </>
  );
}

function SegmentRow({ s, onEdit, onResearch }: { s: Segment; onEdit?: (id: string, text: string) => void; onResearch?: (id: string) => void }) {
  return (
    <div className={`seg ${s.editedAt ? "edited" : ""}`} data-testid="segment" data-segment-id={s.id} data-start={s.start} data-end={s.end} data-source={s.source}>
      <div className="meta"><b>{SOURCE_LABEL[s.source]}</b>{clock(s.start)}{onResearch ? <button className="linkish small" data-testid="research-line" title="Search or ask EVE about this line" onClick={() => onResearch(s.id)}>Research</button> : null}</div>
      <div className="text" contentEditable={Boolean(onEdit)} suppressContentEditableWarning spellCheck={Boolean(onEdit)} title={onEdit ? "Click to edit" : undefined}
        onBlur={(e) => { const t = e.currentTarget.textContent ?? ""; if (onEdit && t !== s.text) onEdit(s.id, t); }}>{s.text}</div>
    </div>
  );
}

function Library() {
  const [meetings, setMeetings] = useState<Array<Meeting & { segments: number }> | null>(null);
  useEffect(() => void (async () => setMeetings(await Promise.all((await listMeetings()).map(async (m) => ({ ...m, segments: (await segmentsOf(m.id)).length })))))(), []);
  if (!meetings) return null;
  return (
    <section className="card">
      <h2>Transcripts in this browser</h2>
      {!meetings.length ? <p className="muted">None yet. Recorded meetings appear here, and stay here until you delete them.</p> : null}
      <ul className="list" data-testid="library">
        {meetings.map((m) => (
          <li key={m.id}>
            <a onClick={() => go(`#/meeting/${encodeURIComponent(m.id)}`)}>
              <div>{m.title}</div>
              <div className="small muted">{new Date(m.startedAt).toLocaleString()} · {clock(m.durationS)} · {m.segments} segments{m.status === "interrupted" ? " · interrupted" : m.status === "recording" ? " · recording" : ""}</div>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function MeetingView({ id, settings, instance, onError }: { id: string; settings: UserSettings; instance: FeltKitClient | null; onError: (e: string) => void }) {
  const [meeting, setMeeting] = useState<Meeting | null | undefined>(undefined);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [summaries, setSummaries] = useState<Summary[]>([]);
  const [copied, setCopied] = useState<string | null>(null);
  const [passage, setPassage] = useState<PassageInput | null>(null);
  const [research, setResearch] = useState<ResearchArtifact[]>([]);
  const reload = useCallback(async () => { setMeeting((await getMeeting(id)) ?? null); setSegments(await segmentsOf(id)); setSummaries(await summariesOf(id)); setResearch(await researchOf(id)); }, [id]);
  useEffect(() => void reload(), [reload]);
  if (meeting === undefined) return null;
  if (meeting === null) return <section className="card">This transcript no longer exists. <button className="btn" onClick={() => go("#/library")}>Back</button></section>;

  const exp = (f: Format, withSummary = false) => { const file = exportFile(f, meeting, segments, withSummary ? summaries : []); download(file.name, file.type, file.text); };
  const copy = async (text: string, what: string) => { await navigator.clipboard.writeText(text); setCopied(what); setTimeout(() => setCopied(null), 1500); };
  return (
    <>
      <section className="card">
        <div className="row">
          <input type="text" className="grow" value={meeting.title} aria-label="Title" onChange={(e) => setMeeting({ ...meeting, title: e.target.value })} onBlur={() => void updateMeeting(meeting.id, { title: meeting.title.trim() || "Meeting" }).catch((e) => onError((e as Error).message))} />
        </div>
        <p className="small muted">{new Date(meeting.startedAt).toLocaleString()} · {clock(meeting.durationS)} · {meeting.sources.map((s) => SOURCE_LABEL[s]).join(" + ")} · transcribed in this browser with {MODELS.find((m) => m.id === meeting.model)?.label ?? meeting.model}{meeting.status === "interrupted" ? " · interrupted: what was transcribed before it stopped is here" : ""}</p>
        <div className="row" data-testid="exports">
          <span className="small muted">Export</span>
          {(["txt", "md", "json", "srt", "vtt"] as const).map((f) => <button key={f} className="btn" onClick={() => exp(f)}>{f.toUpperCase()}</button>)}
          <button className="btn" onClick={() => void copy(exportFile("txt", meeting, segments).text, "all")}>{copied === "all" ? "Copied" : "Copy all"}</button>
          <button className="btn" onClick={() => { const t = getSelection()?.toString() ?? ""; if (t) void copy(t, "selection"); else onError("Select some of the transcript first."); }}>{copied === "selection" ? "Copied" : "Copy selection"}</button>
          <span className="grow" />
          <button className="btn danger" onClick={() => { if (confirm("Delete this transcript and everything generated from it? This cannot be undone.")) void deleteMeeting(meeting.id).then(() => go("#/library")); }}>Delete</button>
        </div>
      </section>
      <section className="card">
        <h2>Transcript</h2>
        <p className="small muted">What was transcribed. Click a line to correct it; the model's original wording is kept and included in the JSON export. Select a passage, or press Research on a line, to search or ask EVE about it.</p>
        <div className="transcript" data-testid="transcript" onMouseUp={() => setPassage(passageFromSelection(getSelection(), meeting, segments))} onKeyUp={() => setPassage(passageFromSelection(getSelection(), meeting, segments))}>
          {segments.map((s) => <SegmentRow key={s.id} s={s} onResearch={(sid) => setPassage(passageFromSegment(meeting, segments, sid))} onEdit={(sid, text) => void editSegment(sid, text).then((n) => setSegments((all) => all.map((x) => (x.id === sid ? n : x)))).catch((e) => onError(e.message))} />)}
        </div>
        {!segments.length ? <p className="muted">Nothing was transcribed.</p> : null}
        {passage ? <PassageActions passage={passage} settings={settings} instance={instance} onClose={() => setPassage(null)} onDone={(a) => { setResearch((r) => [a, ...r.filter((x) => x.id !== a.id)]); setPassage(null); }} onError={onError} /> : null}
      </section>
      <ResearchPanel artifacts={research} />
      <ContextPanel meeting={meeting} segments={segments} summaries={summaries} settings={settings} instance={instance} onSaved={reload} onError={onError} onExport={(s) => download(`${meeting.title.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "meeting"}-summary.md`, "text/markdown", summaryMarkdown(s))} onExportWith={() => exp("md", true)} />
      {/* Only a connected extension talks to the instance here: unconnected, it offers to connect (no request is made). */}
      {instance && instance.tokens.get() ? <FeltKitProvider client={instance}><Archive meeting={meeting} segments={segments} summaries={summaries} onError={onError} /></FeltKitProvider> : null}
      {instance && !instance.tokens.get() ? <section className="card" data-testid="archive"><h2>Archive on your FeltKit instance</h2><ConnectInstance why="Optional. Connect this extension to your instance once to keep copies there." /></section> : null}
    </>
  );
}

function ContextPanel({ meeting, segments, summaries, settings, instance, onSaved, onError, onExport, onExportWith }: { instance: FeltKitClient | null; meeting: Meeting; segments: Segment[]; summaries: Summary[]; settings: UserSettings; onSaved: () => Promise<void>; onError: (e: string) => void; onExport: (s: Summary) => void; onExportWith: () => void }) {
  const terms = useMemo(() => extractTerms(segments, 6), [segments]);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<ContextResult[] | null>(null);
  const [notice, setNotice] = useState<string | undefined>();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  useEffect(() => { setQ(terms.slice(0, 4).map((t) => t.term).join(" ")); }, [terms]);
  // Context search goes where Search this goes (context/searcher.ts): the instance, or your own installation.
  const searchOn = Boolean(instance) || settings.searchEnabled;
  const latest = summaries[0];
  return (
    <section className="card" data-testid="context">
      <h2>Context and summary</h2>
      {searchOn ? (
        <>
          <p className="small muted">Search AppPort Search ({settings.searchEnabled ? settings.searchBase : "through your FeltKit instance"}) for related material. Only the query below is sent.</p>
          <div className="row">
            <input type="text" className="grow" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search query" />
            <button className="btn" disabled={busy || !q.trim()} onClick={async () => { setBusy(true); try { const choice = await chooseSearcher(settings, instance); if (!choice.ok) throw new Error(choice.reason); const r = await choice.searcher.search(q.trim()); setResults(r.results); setNotice(r.notice); setPicked(new Set()); } catch (e) { onError((e as Error).message); } finally { setBusy(false); } }}>Search</button>
          </div>
          {notice ? <p className="small muted">{notice}</p> : null}
          {results ? (
            <ul className="list" data-testid="results">
              {!results.length ? <li className="muted">No results.</li> : null}
              {results.map((r) => (
                <li key={r.id}>
                  <label className="check grow">
                    <input type="checkbox" checked={picked.has(r.id)} onChange={(e) => setPicked((p) => { const n = new Set(p); e.target.checked ? n.add(r.id) : n.delete(r.id); return n; })} />
                    <span>{r.url ? <a href={r.url} target="_blank" rel="noreferrer">{r.title}</a> : r.title}<br /><span className="small muted">{r.type}{r.source === "web" ? " · web (unverified)" : ""}{r.labels.length ? ` · ${r.labels.join(", ")}` : ""} · matched: {r.matchedTerms.join(", ") || "—"}</span></span>
                  </label>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : <p className="small muted">Context from AppPort Search is off. {isExtension ? "" : ""}Turn it on in Settings to search your own installation; the summary below works without it.</p>}
      <div className="row" style={{ marginTop: 8 }}>
        <button className="btn primary" disabled={busy || !segments.length} onClick={async () => {
          setBusy(true);
          try { await addSummary(await summarize(meeting.id, segments, (results ?? []).filter((r) => picked.has(r.id)).map(({ description: _d, labels: _l, source: _s, ...ref }) => ref))); await onSaved(); } catch (e) { onError((e as Error).message); } finally { setBusy(false); }
        }}>Generate contextual summary{picked.size ? ` with ${picked.size} source${picked.size > 1 ? "s" : ""}` : ""}</button>
      </div>
      {latest ? (
        <div className="generated" data-testid="summary" style={{ marginTop: 10 }}>
          <div className="label">Generated {new Date(latest.createdAt).toLocaleString()} · {latest.method}: sentences quoted from the transcript, terms counted in it, sources you selected. Not part of the transcript.{latest.basedOn.segments !== segments.length ? " The transcript has changed since." : ""}</div>
          {latest.highlights.length ? <><h3 className="small">Highlights (quoted)</h3><ul>{latest.highlights.map((h, i) => <li key={i}><span className="muted small">[{clock(h.start)}]</span> “{h.text}”</li>)}</ul></> : null}
          {latest.terms.length ? <><h3 className="small">Terminology</h3><ul>{latest.terms.map((t) => <li key={t.term}><b>{t.term}</b> <span className="muted small">{t.count}×</span>{t.sourceIds.length ? <> — {t.sourceIds.map((sid) => { const s = latest.sources.find((x) => x.id === sid)!; return s.url ? <a key={sid} href={s.url} target="_blank" rel="noreferrer">{s.title} </a> : <span key={sid}>{s.title} </span>; })}</> : null}</li>)}</ul></> : null}
          {latest.sources.length ? <><h3 className="small">Sources (AppPort Search)</h3><ul>{latest.sources.map((s) => <li key={s.id}>{s.url ? <a href={s.url} target="_blank" rel="noreferrer">{s.title}</a> : s.title} <span className="muted small">{s.type} · retrieved {s.retrievedAt}</span></li>)}</ul></> : null}
          <div className="row"><button className="btn" onClick={() => onExport(latest)}>Export summary (MD)</button><button className="btn" onClick={onExportWith}>Export transcript + summary (MD)</button></div>
        </div>
      ) : null}
    </section>
  );
}

function SettingsView({ settings, update, onError, instance }: { settings: UserSettings; update: (p: Partial<UserSettings>) => Promise<void>; onError: (e: string) => void; instance: FeltKitClient | null }) {
  const [usage, setUsage] = useState<{ usage: number; quota: number; persisted: boolean } | null>(null);
  const [files, setFiles] = useState<string>("");
  const [mic, setMic] = useState<string>("");
  useEffect(() => void storageEstimate().then(setUsage), []);
  useEffect(() => void installedFiles(settings.model).then((f) => setFiles(`${f.present.length}/${f.present.length + f.missing.length} files in this browser`)), [settings.model]);
  const field = (label: string, node: ReactNode) => <label className="row" style={{ marginBottom: 6 }}><span style={{ minWidth: 150 }}>{label}</span>{node}</label>;
  return (
    <>
      <ModelCard settings={settings} update={update} onError={onError} />
      <section className="card">
        <h2>Transcription</h2>
        {field("Live preview", <input type="checkbox" checked={settings.partials} onChange={(e) => void update({ partials: e.target.checked })} />)}
        {field("Level quiet audio", <input type="checkbox" checked={settings.agc} onChange={(e) => void update({ agc: e.target.checked })} />)}
        {field("Microphone on by default", <input type="checkbox" checked={settings.micByDefault} onChange={(e) => void update({ micByDefault: e.target.checked })} />)}
        <div className="row"><button className="btn" onClick={async () => setMic((await getRecorder().allowMicrophone()) ? "Microphone allowed." : "Answer the browser's prompt in the tab that opened, then come back.")}>Allow the microphone</button><span className="small muted">{mic}</span></div>
        <p className="small muted">Model: {files}. <button className="btn" onClick={() => void uninstall(settings.model).then(() => location.reload())}>Remove model from this browser</button></p>
      </section>
      <section className="card">
        <h2>Context (optional)</h2>
        <p className="small muted">Search this and context search go through your FeltKit instance, which has its own AppPort Search access: nothing to enter here. Only if you run your own AppPort Search installation, turn this on and give its address and a read-only browser key for this extension.</p>
        {field("Use my own installation", <input type="checkbox" checked={settings.searchEnabled} onChange={(e) => void update({ searchEnabled: e.target.checked })} />)}
        {field("Address", <input type="url" className="grow" placeholder="http://127.0.0.1:8787" value={settings.searchBase} onChange={(e) => void update({ searchBase: e.target.value.trim().replace(/\/+$/, "") })} />)}
        <SecretField service="search" label="API key" placeholder="app_live_…" destination={settings.searchBase} />
        <p className="small muted">Use a read-only browser key issued for this extension's origin ({location.origin}).</p>
      </section>
      <ModelSettings settings={settings} update={update} onError={onError} instance={instance} />
      <section className="card">
        <h2>Your data</h2>
        {field("Keep meetings for (days, 0 = until deleted)", <input type="number" min={0} value={settings.retentionDays} onChange={(e) => void update({ retentionDays: Math.max(0, Number(e.target.value) || 0) })} />)}
        <p className="small muted">Stored in this browser only: {usage ? `${(usage.usage / 1e6).toFixed(1)} MB used of ${(usage.quota / 1e9).toFixed(1)} GB the browser allows${usage.persisted ? ", protected from eviction" : ""}` : "…"}. Audio is never stored. Export your transcripts to keep copies elsewhere.</p>
        {isExtension ? <p className="small muted">Optional: connect a FeltKit instance to archive copies there. <button className="btn" onClick={openExtensionOptions}>Connect…</button></p> : null}
        <button className="btn danger" onClick={async () => { if (!confirm("Delete every transcript and summary in this browser?")) return; for (const m of await listMeetings()) await deleteMeeting(m.id); location.hash = "#/library"; }}>Delete all transcripts</button>
      </section>
    </>
  );
}

function AllowMicrophone() {
  const [result, setResult] = useState<string | null>(null);
  return (
    <section className="card">
      <h2>Allow the microphone</h2>
      <p>Felt Transcribe asks for your microphone so it can transcribe what you say in a meeting. It is used only while you record, and nothing leaves this browser.</p>
      <button className="btn primary" onClick={async () => { try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((t) => t.stop()); setResult("Allowed. This tab closes now; go back to the side panel."); setTimeout(() => window.close(), 1200); } catch (e) { setResult(`Not allowed (${(e as Error).name}). You can change this in the site settings of the extension.`); } }}>Allow microphone</button>
      {result ? <p data-testid="mic-result">{result}</p> : null}
    </section>
  );
}

/**
 * A key the person enters once, for one destination. Afterwards only "saved", its last 4 characters and where it is
 * sent are shown; it can be replaced or removed. A key is saved only once its destination is known.
 */
function SecretField({ service, label, placeholder, destination, onChange }: { service: string; label: string; placeholder: string; destination: string; onChange?: (saved: boolean) => void }) {
  const [status, setStatus] = useState<{ saved: boolean; hint?: string; savedAt?: number; origin?: string; also?: string[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [editing, setEditing] = useState(false);
  const refresh = useCallback(() => { void secretStatus(service).then((st) => { setStatus(st); onChange?.(st.saved); }); }, [service, onChange]);
  useEffect(() => { refresh(); }, [refresh]);
  if (!status) return null;
  return (
    <div className="row" style={{ marginBottom: 6 }} data-testid={`secret-${service}`}>
      <span style={{ minWidth: 150 }}>{label}</span>
      {status.saved && !editing ? (
        <>
          <span className="pill">Saved ••••{status.hint}</span>
          {status.origin ? <span className="small muted">sent only to {[status.origin, ...(status.also ?? [])].join(" and ")}</span> : null}
          <button className="btn" onClick={() => setEditing(true)}>Replace</button>
          <button className="btn danger" onClick={() => void removeSecret(service).then(refresh)}>Remove</button>
        </>
      ) : (
        <>
          <input type="password" className="grow" placeholder={placeholder} value={value} autoComplete="off" onChange={(e) => setValue(e.target.value)} aria-label={label} />
          <button className="btn primary" disabled={!value.trim() || !destination} title={destination ? `Sent only to ${destination}` : "Enter the address first"} onClick={() => void saveSecret(service, value, destination).then(() => { setValue(""); setEditing(false); setProblem(null); refresh(); }, (e) => setProblem((e as Error).message))}>Save</button>
          {editing ? <button className="btn" onClick={() => { setValue(""); setEditing(false); }}>Cancel</button> : null}
          {problem ? <span className="small error" role="alert">{problem}</span> : null}
        </>
      )}
    </div>
  );
}

/** The research agent's model: a provider, the person's key for it (kept in this extension), and one of its models. */
function ModelSettings({ settings, update, onError, instance }: { settings: UserSettings; update: (p: Partial<UserSettings>) => Promise<void>; onError: (e: string) => void; instance: FeltKitClient | null }) {
  const provider = providerById(settings.modelProvider);
  const [keySaved, setKeySaved] = useState(false);
  const instanceOrigin = instance ? new URL(instance.url).origin : null;
  const [lent, setLent] = useState(false);
  useEffect(() => { void secretStatus(keyService(provider.id)).then((st) => setLent(Boolean(instanceOrigin && (st.also ?? []).includes(instanceOrigin)))); }, [provider.id, instanceOrigin, keySaved]);
  const [models, setModels] = useState<ModelChoice[] | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    if (!keySaved) { setModels(null); return; }
    setLoading(true);
    try {
      const list = await modelsFor(provider.id);
      setModels(list);
      if (!list.some((m) => m.id === settings.modelId)) await update({ modelId: list.find((m) => m.id === provider.preferred)?.id ?? list[0]?.id ?? "" });
    } catch (e) { setModels(null); onError(`${provider.label} did not list models for this key: ${(e as Error).message}`); }
    finally { setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keySaved, provider.id]);
  useEffect(() => { void load(); }, [load]);
  const onKey = useCallback((saved: boolean) => setKeySaved(saved), []);
  return (
    <section className="card" data-testid="model-settings">
      <h2>AI model (optional)</h2>
      <p className="small muted">Used only when you ask for research about a passage. Transcription, search and export never use it. Your key stays in this extension, encrypted, and is sent only to {provider.origin}.</p>
      <label className="row" style={{ marginBottom: 6 }}><span style={{ minWidth: 150 }}>Provider</span>
        <select value={provider.id} onChange={(e) => void update({ modelProvider: e.target.value, modelId: "" })} aria-label="Provider">
          {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </label>
      <SecretField service={keyService(provider.id)} label="API key" placeholder={provider.keyHint} destination={provider.origin} onChange={onKey} />
      {instanceOrigin && keySaved ? (
        <label className="row" style={{ marginBottom: 6 }} data-testid="lend-key">
          <input type="checkbox" checked={lent} onChange={(e) => { const on = e.target.checked; setLent(on); void allowDestination(keyService(provider.id), instanceOrigin, on).catch((err) => { setLent(!on); onError((err as Error).message); }); }} />
          <span className="small">Also send this key to {instanceOrigin} for “Ask EVE” sessions. The instance keeps it in memory for one session and never gives it to the agent.</span>
        </label>
      ) : null}
      <label className="row"><span style={{ minWidth: 150 }}>Model</span>
        {keySaved && !loading && !models ? (
          // The provider did not list models (offline, or the key may not list them): the person names one.
          <input type="text" className="grow" placeholder={provider.preferred} defaultValue={settings.modelId} aria-label="Model id" onBlur={(e) => void update({ modelId: e.target.value.trim() })} />
        ) : (
          <select value={settings.modelId} disabled={!models?.length} onChange={(e) => void update({ modelId: e.target.value })} aria-label="Model">
            {!models ? <option value="">{keySaved ? (loading ? "Loading models…" : "No models") : "Save a key to list models"}</option> : models.map((m) => <option key={m.id} value={m.id}>{m.label} ({m.id})</option>)}
          </select>
        )}
      </label>
    </section>
  );
}

/** The two actions on a selected passage. Same input; different contracts. */
/**
 * Whether "Ask EVE about this" can run now, and if not, why (each reason says what to do). Checked when a passage is
 * selected: the instance (connected and reachable), the person signed in there, a model chosen, and the key allowed
 * to go to that instance.
 */
/** Whether Ask EVE can run now, and if not, why; `connect` when the missing step is connecting the extension. */
async function eveReadiness(instance: FeltKitClient | null, settings: UserSettings): Promise<{ ready: boolean; reason: string; connect?: true }> {
  if (!instance) return { ready: false, reason: "Ask EVE runs on your FeltKit instance. Connect it once:", connect: true };
  const origin = new URL(instance.url).origin;
  try {
    const session = await instance.session();
    if (!session.principal) return { ready: false, reason: `Ask EVE runs on your FeltKit instance (${origin}). Connect it once:`, connect: true };
    if (!settings.modelId) return { ready: false, reason: "Choose a model in Settings → AI model." };
    const key = await secretStatus(keyService(settings.modelProvider));
    if (!key.saved) return { ready: false, reason: "Save your model key in Settings → AI model." };
    if (!(key.also ?? []).includes(origin)) return { ready: false, reason: `Allow your model key to be lent to ${origin} (Settings → AI model).` };
    const status = await instance.agent("research").status();
    if (status.state !== "ready") return { ready: false, reason: `The instance's research agent is ${status.state}.` };
  } catch {
    return { ready: false, reason: `${origin} is not reachable. Everything else here works without it.`, connect: true };
  }
  return { ready: true, reason: `EVE on ${origin} investigates with your model (${settings.modelId}), lent for this session.` };
}

function useEveReadiness(instance: FeltKitClient | null, settings: UserSettings): { ready: boolean; reason: string; connect?: true } {
  const [state, setState] = useState<{ ready: boolean; reason: string; connect?: true }>({ ready: false, reason: "Checking…" });
  useEffect(() => {
    let live = true;
    void eveReadiness(instance, settings).then((r) => { if (live) setState(r); });
    return () => { live = false; };
  }, [instance, settings.modelId, settings.modelProvider]);
  return state;
}

/**
 * Connect the extension to its instance with no window and no click, when the instance already knows the person in
 * this browser (FeltKit's silent extension pairing). False when it cannot: then the person connects once (ConnectInstance).
 */
/** Why the last silent connection did not happen (for diagnosis; shown only as a data attribute). */
let lastSilentFailure = "";
async function connectSilently(instance: FeltKitClient | null): Promise<boolean> {
  if (!isExtension || !instance) return false;
  try {
    const { pairWithInstance } = await import("@feltdb/feltkit/extension/connect");
    const paired = await pairWithInstance((globalThis as { chrome?: unknown }).chrome as never, { instance: instance.url, expectedApplication: "felt-transcribe", silent: true });
    // The client takes the session now, not when the storage event reaches it (which can come after the next call).
    instance.setToken(paired.token);
    lastSilentFailure = "";
    return true;
  } catch (e) {
    lastSilentFailure = (e as Error).message;
    return false;
  }
}

function PassageActions({ passage, settings, instance, onDone, onError, onClose }: { passage: PassageInput; settings: UserSettings; instance: FeltKitClient | null; onDone: (a: ResearchArtifact) => void; onError: (e: string) => void; onClose?: () => void }) {
  const [instructions, setInstructions] = useState("");
  const [busy, setBusy] = useState<"search" | "eve" | null>(null);
  // What is missing for an action, when it was asked for: said plainly, with the step that fixes it.
  const [need, setNeed] = useState<{ action: "search" | "eve"; text: string; fix?: { label: string; run: () => void }; connect?: true } | null>(null);
  const eve = useEveReadiness(instance, settings);
  const input = { ...passage, ...(instructions.trim() ? { instructions: instructions.trim() } : {}) };
  const search = async () => {
    setBusy("search");
    try {
      let choice = await chooseSearcher(settings, instance);
      // Not connected yet: connect silently if the instance already knows you here, and go on with the search.
      if (!choice.ok && choice.fix === "pair" && (await connectSilently(instance))) choice = await chooseSearcher(settings, instance);
      if (!choice.ok) return setNeed(choice.fix === "pair" ? { action: "search", text: choice.reason, connect: true } : { action: "search", text: choice.reason, fix: { label: "Open Settings", run: () => go("#/settings") } });
      setNeed(null);
      onDone(await searchThis(input, choice.searcher));
    } catch (e) { onError((e as Error).message); } finally { setBusy(null); }
  };
  const ask = async () => {
    setBusy("eve");
    try {
      let now = await eveReadiness(instance, settings);
      // Not connected yet: connect silently if the instance already knows you here, and go on with the question.
      if (!now.ready && now.connect && (await connectSilently(instance))) now = await eveReadiness(instance, settings);
      if (!now.ready) return setNeed(now.connect ? { action: "eve", text: now.reason, connect: true } : { action: "eve", text: now.reason, fix: { label: "Open Settings", run: () => go("#/settings") } });
      setNeed(null);
      onDone(await askEve(instance!, input, settings));
    } catch (e) { onError((e as Error).message); } finally { setBusy(null); }
  };
  return (
    <div className="generated" style={{ marginTop: 10 }} data-testid="passage-actions">
      <div className="row"><div className="small grow"><b>Selected</b> [{clock(passage.start)}–{clock(passage.end)}]: “{passage.text.length > 160 ? passage.text.slice(0, 160) + "…" : passage.text}”</div>{onClose ? <button className="btn" onClick={onClose} aria-label="Close">×</button> : null}</div>
      <input type="text" className="grow" style={{ width: "100%", margin: "6px 0" }} placeholder="Instructions (optional): “prioritize official documentation”" value={instructions} onChange={(e) => setInstructions(e.target.value)} aria-label="Instructions" />
      <div className="row">
        <button className="btn" data-testid="search-this" disabled={busy !== null} title="AppPort Search, no model" onClick={() => void search()}>{busy === "search" ? "Searching…" : "Search this"}</button>
        <span className="small muted">Finds sources with AppPort Search, through your FeltKit instance. No model.</span>
      </div>
      <div className="row" style={{ marginTop: 6 }}>
        <button className="btn" data-testid="ask-eve" disabled={busy !== null} title={eve.reason} onClick={() => void ask()}>{busy === "eve" ? "EVE is investigating…" : "Ask EVE about this"}</button>
        <span className="small muted" data-testid="ask-eve-status">{eve.ready ? eve.reason : "Investigates with your model, on your FeltKit instance."}</span>
      </div>
      {need ? <div className="need small" data-testid={`need-${need.action}`} data-silent={lastSilentFailure}>{need.connect ? <ConnectInstance why={need.text} onConnected={(token) => { instance?.setToken(token); void (need.action === "eve" ? ask() : search()); }} /> : <>{need.text} {need.fix ? <button className="btn" onClick={need.fix.run}>{need.fix.label}</button> : null}</>}</div> : null}
      <p className="small muted" style={{ marginBottom: 0 }}>Neither changes the transcript; results are kept beside it.</p>
    </div>
  );
}

/** Research artifacts about this meeting's passages: each separate from the transcript, saying what made it. */
function ResearchPanel({ artifacts }: { artifacts: ResearchArtifact[] }) {
  if (!artifacts.length) return null;
  return (
    <section className="card" data-testid="research">
      <h2>Research</h2>
      {artifacts.map((a) => (
        <div key={a.id} className="generated" style={{ marginBottom: 12 }} data-testid={`research-${a.kind}`}>
          <div className="label">{a.kind === "search" ? `Search this · AppPort/Search (${a.searchBase}) · no model` : `Ask EVE · ${a.model ?? "model"}${a.scripted ? " · scripted run" : ""}`} · {new Date(a.createdAt).toLocaleString()} · {a.status}</div>
          <div className="small">Passage [{clock(a.input.start)}–{clock(a.input.end)}]: “{a.input.text.length > 200 ? a.input.text.slice(0, 200) + "…" : a.input.text}”{a.input.instructions ? <> · Instructions: “{a.input.instructions}”</> : null}</div>
          {a.kind === "search" ? (
            <>
              <div className="small muted">Query sent: {a.query}</div>
              {a.error ? <div className="notice error">{a.error}</div> : null}
              {a.status === "done" && !a.results.length ? <p className="small muted">No results.{a.notice ? ` ${a.notice}` : ""}</p> : null}
              <ul>{a.results.map((r) => <li key={r.id}>{r.url ? <a href={r.url} target="_blank" rel="noreferrer">{r.title}</a> : r.title} <span className="small muted">{r.type}{r.source === "web" ? " · web (unverified)" : ""} · matched: {r.matchedTerms.join(", ") || "—"}</span>{r.description ? <div className="small">{r.description.replace(/\s+/g, " ").slice(0, 200)}</div> : null}</li>)}</ul>
            </>
          ) : (
            <>
              {a.answer ? <div style={{ whiteSpace: "pre-wrap" }}>{a.answer}</div> : null}
              {a.uncertainties ? <div className="small"><b>Uncertain:</b> {a.uncertainties}</div> : null}
              {a.citations.length ? <ol className="small" data-testid="citations">{a.citations.map((c) => <li key={c.sourceId}>{c.url ? <a href={c.url} target="_blank" rel="noreferrer">{c.title}</a> : c.title}{c.note ? ` — ${c.note}` : ""}</li>)}</ol> : null}
              {a.searches.length ? <div className="small muted">EVE searched: {a.searches.map((q) => `“${q}”`).join(", ")} · on {a.instance}{a.sessionId ? ` · session ${a.sessionId}` : ""}</div> : null}
              {a.error ? <div className="notice error">{a.error}</div> : null}
            </>
          )}
        </div>
      ))}
    </section>
  );
}
