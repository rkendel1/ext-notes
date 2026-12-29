# Felt Transcribe

Real-time meeting transcription in Chrome's side panel, entirely in the browser. It transcribes the meeting tab's
audio and your microphone with an open-source speech model running locally. There is no desktop app, no meeting bot,
no cloud speech-to-text, and no account. Audio is never stored or sent anywhere. Transcripts stay in the browser
unless you choose to archive them on your own FeltKit instance.

Optional, and off until you turn them on:

- **Search this**: send a selected passage's key words to an AppPort Search installation you choose, with your own
  key. No model involved.
- **Ask EVE about this**: an EVE agent on *your own* FeltKit instance investigates a passage. It searches, analyzes
  and answers with citations, using a model you choose with your own key. That key is lent to the instance for one
  session and never reaches the agent.

Neither changes the transcript. Both produce separate, labelled research results next to it.

## What it does

- **Capture:** the active tab's audio (tabCapture, from the toolbar button) while you keep hearing the meeting, plus
  the microphone (echo-cancelled).
- **Recognition:** Moonshine Tiny (32 MB, the default) or Base (67 MB), on transformers.js and ONNX Runtime Web in a
  worker. Silero VAD for speech detection, with automatic gain. You see partial text as people speak and final
  segments as they finish. Keeps up with live speech on one CPU core.
- **Keeps going:** closing the side panel doesn't stop a recording (it runs in an offscreen document). Pause, resume
  and stop; a closed browser loses at most the utterance in progress.
- **Your edits stay separate:** edit any segment; what the model heard (`asrText`) is kept apart from what you made
  of it (`text`).
- **Library and exports:** TXT, Markdown, JSON (with both texts), SRT and WebVTT; copy to the clipboard; a retention
  period if you want one.
- **Summary:** a deterministic extractive summary (highlights quoted from the transcript, key terms, the sources you
  picked), always labelled as generated.
- **Offline:** once the model is installed, recording, the library, editing, local search and every export work with
  the network disconnected.

## How it is built

```
 Chrome side panel ─┐                         ┌─ your FeltKit instance (optional)
 offscreen document ┼─ the compiled app ──────┤    the same compiled app
                    │  (felt-transcribe.app)  │    + the research agent (agent/, EVE)
                    │  on FeltDB / IndexedDB  │    + AppPort Search (its own key)
 key store ─────────┘  (FeltKit browser host) └─ reached only when you ask
```

- **One application, two hosts.** The backend (`feltkit/`: meetings, segments, summaries, research, preferences) is
  compiled once into an AppBoundry artifact, `felt-transcribe.app`.
  - In the extension, FeltKit's browser artifact host runs that exact file (byte for byte) on FeltDB over IndexedDB.
  - On a server, FeltKit or AppBoundry runs the same file.
  - The frontend (`src/`) calls the same functions through one FeltKit client and doesn't know which host it has.
- **Keys** are not application data. They live in their own IndexedDB database, sealed with AES-GCM under a
  non-extractable WebCrypto key, each bound to the one origin it may be sent to. See
  [docs/CREDENTIALS.md](docs/CREDENTIALS.md) for the threat model, including what this does **not** protect
  against.
- **The research agent** (`agent/`) is an `@appport/eve` agent on `@appport/eve-world-feltdb`. It works only through
  two capabilities, `research.search` and `research.answer`, so it can be replaced. Its model is the one you lend it
  for the session.

## Run it

Requirements: Node 26, Chrome or Chromium.

```bash
npm install
```

```bash
npm run build:extension
```

Then load `dist/extension` at `chrome://extensions` (Developer mode → Load unpacked). Open a meeting tab, click the
extension's toolbar button, install a model in the side panel, and press Start.

To use Search, Ask EVE and the archive, the extension needs your instance. Build it for that address:

```bash
npm run build:extension -- --instance https://your-instance.example.com
```

It connects the first time you use one of them (see below). The app itself has no sign-in screen.

To run the application on a FeltKit instance, with its research agent, during development:

```bash
npx feltkit dev
```

The instance reaches AppPort Search with its own key (`FELTKIT_CREDENTIAL_SEARCH`, and `RESEARCH_SEARCH_URL` outside
development).

## Try Search and Ask EVE

Both run on **your FeltKit instance**, which the extension is built for. Use them on the live transcript while you
record (select lines, or press *Research* on a line), or on a saved transcript. Nothing is typed into the extension:
no address, no Search key, no token.

**Connecting.** The first time you press *Search this* or *Ask EVE about this*:

- If you are already signed in to the instance in this browser, the extension connects by itself and the action
  goes on. No window, no click.
- Otherwise the panel shows **Connect**. It opens the instance's own page, where you sign in and approve the
  extension once. Then the action you asked for goes on.

Only this extension can connect this way: the instance trusts its ID (`extension/identity.json`). You can disconnect
it from the extension's options page.

**Search this** uses the instance's AppPort Search access. Whoever runs the instance gives it a Search key once (its
`search` credential, `FELTKIT_CREDENTIAL_SEARCH`, with `RESEARCH_SEARCH_URL`). In Settings → Context, *Use my own
installation* is an optional override for using your own Search installation directly.

**Ask EVE about this** also needs your model. In Settings → AI model:

- save your Anthropic key;
- choose a model;
- tick **Also send this key to** your instance.

The key is lent to the instance for each session, and never reaches the agent.

**Running a local instance:**

```bash
npx feltkit dev --port 8771
```

```bash
npm run build:extension -- --instance http://127.0.0.1:8771
```

Then reload the extension in `chrome://extensions`. In development, the instance's sign-in page offers its
development users.

## Commands

| | |
|---|---|
| `npm run build:extension [-- --instance <url>]` | The Chrome extension, in `dist/extension` (builds `felt-transcribe.app` first, and ships its module) |
| `npm run build:appboundry` | The compiled application alone: `felt-transcribe.app` |
| `npx feltkit dev` | The application on a development FeltKit instance, with its research agent |
| `npm test` | The tests below |
| `npm run typecheck` | TypeScript |

The `deploy:*` scripts are FeltKit's deployment targets for the instance side (`npx feltkit deploy --help`).

## Tests

```bash
npm test
```

That's 26 tests:

- **The data contract.** The same assertions run on FeltKit's runtime and on the compiled artifact.
- **Exports**, checked by round trip through independent parsers.
- **The summary.**
- **Credential handling**, tested adversarially: edited storage, a wrong destination, a server that echoes the key.
- **How "Ask EVE" reads an agent's session.**

Proofs that run against real software:

| | What it shows |
|---|---|
| `tests/e2e/extension.e2e.mjs` | The built extension in Chromium with real audio through virtual devices, in three phases of one profile: a meeting online; the network gone, the meeting recovered after a browser restart, and a new one recorded with no non-local request; then reconnected: the extension connects from the side panel (one approval on the instance's page), EVE investigates a passage of the offline meeting, and, after the extension forgets its session, Search this reconnects silently and searches through the instance. It also traces where each key went. Needs PulseAudio and `xvfb-run`; see the file's header for its environment variables. |
| `tests/hosts/eve-canary.mjs` | A real `feltkit dev` instance with the real EVE agent, a canary key and a provider that echoes it back. The key reaches the provider and nothing else: no state file (EVE's World included), log, response or agent process. No key lent, or a restart, means the provider is never called. |
| `tests/hosts/appboundry-host.ts` | The same data contract against AppBoundry's production host, over HTTP. |
| `tests/probes/cryptokey-on-disk.mjs` | Shows that Chromium writes a non-extractable key's material into the profile on disk (why encryption at rest is not protection against someone who has your profile). |

Results are kept in `tests/evidence/`, with screenshots.

## Limits

- English only (Moonshine). Recognition quality on meeting audio is moderate: about 0.5 word error rate on the test
  meeting's tab audio.
- Speakers are told apart only by source (tab or microphone), not by voice.
- Encryption at rest does not protect keys from anyone with your browser profile's files, or from code running as
  the extension. See [docs/CREDENTIALS.md](docs/CREDENTIALS.md). Use a dedicated, spend-limited provider key.
- "Ask EVE" has been run end to end with a scripted stand-in for the model (in the tests above). It has not been run
  here with a real model: the steps above use your real Anthropic key, which is the first real-model run.
- Connecting needs a person who can sign in to the instance. Connecting silently needs the instance's sign-in cookie
  to reach it from the extension: for an instance on another site, a cookie that is `SameSite=Lax` (or stricter) is not
  sent, and the person approves once in the window instead. Proven here on one origin (`127.0.0.1`), with development
  users; not yet against a deployed instance with a real sign-in provider.
- FeltKit is vendored (`vendor/`), built from the `claude/extension-local-host` branch of rkendel1/feltkit, until
  those changes are released.

## Third-party code and data

- **Export formats:** ported from elmoghany/meeting-scribe (MIT), credited in
  [src/export/formats.ts](src/export/formats.ts).
- **Test audio:** from the AMI Meeting Corpus (CC BY 4.0), credited in `tests/fixtures/*.ref.json`.
- **Libraries:**
  - Moonshine (MIT), transformers.js and ONNX Runtime Web (Apache-2.0 and MIT);
  - Silero VAD (MIT) via @ricky0123/vad-web (ISC), idb (ISC);
  - @appport/eve (Apache-2.0).

This repository has no license file yet: no license is granted for its own code until one is added.
