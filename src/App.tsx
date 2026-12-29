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
import { deleteMeeting, editSegment, getMeeting, listMeetings, putMeeting, putSummary, segmentsOf, storageEstimate, summariesOf, type Meeting, type Segment, type Summary } from "./store/db";
import { exportFile, summaryMarkdown, SOURCE_LABEL, type Format } from "./export/formats";
import { extractTerms, summarize } from "./context/summary";
import { searchContext, type ContextResult } from "./context/search";
import { Archive } from "./archive";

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

export function App({ instance }: { instance: boolean }) {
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
      for (const m of await listMeetings()) if ((m.status === "recording" || m.status === "paused") && m.id !== cur?.meetingId) await putMeeting({ ...m, status: "interrupted" });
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
      {view.name === "record" ? <RecordView settings={settings} update={update} state={state} onError={setError} /> : null}
      {view.name === "library" ? <Library /> : null}
      {view.name === "meeting" ? <MeetingView id={view.id} settings={settings} instance={instance} onError={setError} /> : null}
      {view.name === "settings" ? <SettingsView settings={settings} update={update} onError={setError} /> : null}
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

function RecordView({ settings, update, state, onError }: { settings: UserSettings; update: (p: Partial<UserSettings>) => Promise<void>; state: RecordingState | null; onError: (e: string) => void }) {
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
  useEffect(() => { void end.current?.scrollIntoView?.({ block: "nearest" }); }, [finals.length, partials]);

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
          <div className="transcript" data-testid="live">
            {finals.map((s) => <SegmentRow key={s.id} s={s} />)}
            {(["tab", "mic"] as const).map((src) => partials[src] ? (
              <div key={src} className="seg partial" data-testid={`partial-${src}`}>
                <div className="meta"><b>{SOURCE_LABEL[src]}</b>{clock(partials[src]!.start)}</div>
                <div className="text">{partials[src]!.text} <span className="small">(live, not yet final)</span></div>
              </div>
            ) : null)}
            <div ref={end} />
          </div>
          {!finals.length && !Object.values(partials).some(Boolean) ? <p className="muted small">Waiting for speech…</p> : null}
        </section>
      ) : null}
    </>
  );
}

function SegmentRow({ s, onEdit }: { s: Segment; onEdit?: (id: string, text: string) => void }) {
  return (
    <div className={`seg ${s.editedAt ? "edited" : ""}`} data-testid="segment" data-start={s.start} data-end={s.end} data-source={s.source}>
      <div className="meta"><b>{SOURCE_LABEL[s.source]}</b>{clock(s.start)}</div>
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

function MeetingView({ id, settings, instance, onError }: { id: string; settings: UserSettings; instance: boolean; onError: (e: string) => void }) {
  const [meeting, setMeeting] = useState<Meeting | null | undefined>(undefined);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [summaries, setSummaries] = useState<Summary[]>([]);
  const [copied, setCopied] = useState<string | null>(null);
  const reload = useCallback(async () => { setMeeting((await getMeeting(id)) ?? null); setSegments(await segmentsOf(id)); setSummaries(await summariesOf(id)); }, [id]);
  useEffect(() => void reload(), [reload]);
  if (meeting === undefined) return null;
  if (meeting === null) return <section className="card">This transcript no longer exists. <button className="btn" onClick={() => go("#/library")}>Back</button></section>;

  const exp = (f: Format, withSummary = false) => { const file = exportFile(f, meeting, segments, withSummary ? summaries : []); download(file.name, file.type, file.text); };
  const copy = async (text: string, what: string) => { await navigator.clipboard.writeText(text); setCopied(what); setTimeout(() => setCopied(null), 1500); };
  return (
    <>
      <section className="card">
        <div className="row">
          <input type="text" className="grow" value={meeting.title} aria-label="Title" onChange={(e) => setMeeting({ ...meeting, title: e.target.value })} onBlur={() => void putMeeting(meeting)} />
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
        <p className="small muted">What was transcribed. Click a line to correct it; the model's original wording is kept and included in the JSON export.</p>
        <div className="transcript" data-testid="transcript">
          {segments.map((s) => <SegmentRow key={s.id} s={s} onEdit={(sid, text) => void editSegment(sid, text).then((n) => setSegments((all) => all.map((x) => (x.id === sid ? n : x)))).catch((e) => onError(e.message))} />)}
        </div>
        {!segments.length ? <p className="muted">Nothing was transcribed.</p> : null}
      </section>
      <ContextPanel meeting={meeting} segments={segments} summaries={summaries} settings={settings} onSaved={reload} onError={onError} onExport={(s) => download(`${meeting.title.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "meeting"}-summary.md`, "text/markdown", summaryMarkdown(s))} onExportWith={() => exp("md", true)} />
      {instance ? <Archive meeting={meeting} segments={segments} summaries={summaries} onError={onError} /> : null}
    </>
  );
}

function ContextPanel({ meeting, segments, summaries, settings, onSaved, onError, onExport, onExportWith }: { meeting: Meeting; segments: Segment[]; summaries: Summary[]; settings: UserSettings; onSaved: () => Promise<void>; onError: (e: string) => void; onExport: (s: Summary) => void; onExportWith: () => void }) {
  const terms = useMemo(() => extractTerms(segments, 6), [segments]);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<ContextResult[] | null>(null);
  const [notice, setNotice] = useState<string | undefined>();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  useEffect(() => { setQ(terms.slice(0, 4).map((t) => t.term).join(" ")); }, [terms]);
  const searchOn = settings.searchEnabled && settings.searchBase && settings.searchKey;
  const latest = summaries[0];
  return (
    <section className="card" data-testid="context">
      <h2>Context and summary</h2>
      {searchOn ? (
        <>
          <p className="small muted">Search your AppPort Search installation ({settings.searchBase}) for related material. Only the query below is sent.</p>
          <div className="row">
            <input type="text" className="grow" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search query" />
            <button className="btn" disabled={busy || !q.trim()} onClick={async () => { setBusy(true); try { const r = await searchContext({ baseUrl: settings.searchBase, apiKey: settings.searchKey }, q.trim()); setResults(r.results); setNotice(r.notice); setPicked(new Set()); } catch (e) { onError((e as Error).message); } finally { setBusy(false); } }}>Search</button>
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
          try { await putSummary(await summarize(meeting.id, segments, (results ?? []).filter((r) => picked.has(r.id)).map(({ description: _d, labels: _l, source: _s, ...ref }) => ref))); await onSaved(); } catch (e) { onError((e as Error).message); } finally { setBusy(false); }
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

function SettingsView({ settings, update, onError }: { settings: UserSettings; update: (p: Partial<UserSettings>) => Promise<void>; onError: (e: string) => void }) {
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
        <p className="small muted">AppPort Search is a search service you run yourself. When on, a meeting's page can search it for related documents and resources; nothing is sent unless you press Search.</p>
        {field("Use AppPort Search", <input type="checkbox" checked={settings.searchEnabled} onChange={(e) => void update({ searchEnabled: e.target.checked })} />)}
        {field("Address", <input type="url" className="grow" placeholder="http://127.0.0.1:8787" value={settings.searchBase} onChange={(e) => void update({ searchBase: e.target.value.trim().replace(/\/+$/, "") })} />)}
        {field("API key", <input type="password" className="grow" placeholder="app_live_…" value={settings.searchKey} onChange={(e) => void update({ searchKey: e.target.value.trim() })} />)}
        <p className="small muted">The key is kept in this browser's storage for this app. Use a read-only browser key.</p>
      </section>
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
      <button className="btn primary" onClick={async () => { try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((t) => t.stop()); setResult("Allowed. You can close this tab and go back to the side panel."); } catch (e) { setResult(`Not allowed (${(e as Error).name}). You can change this in the site settings of the extension.`); } }}>Allow microphone</button>
      {result ? <p data-testid="mic-result">{result}</p> : null}
    </section>
  );
}
