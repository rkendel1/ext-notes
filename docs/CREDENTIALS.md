# Credentials: threat model and key handling

Felt Transcribe needs no credential to work. Transcription, the library, local search and export run with none.
Two optional features use a key the person brings: **AppPort Search** ("Search this", context for summaries) and a
**model provider** (Anthropic today: the model list in Settings, and "Ask EVE about this" from Step 4). This document
says what protects those keys, against whom, and what does not. Each claim names the test or probe that shows it;
anything not yet shown is listed as such.

## What is protected

| Asset | Where it lives | Who should ever see it |
|---|---|---|
| AppPort Search key (a browser key the installation issued for this extension's origin) | This browser's IndexedDB `felt-transcribe`, store `settings`, sealed | This browser, and the Search installation it was saved for |
| Model provider key (`sk-ant-…`) | Same, sealed | This browser, and `https://api.anthropic.com` (and, from Step 4, the person's own FeltKit instance, for one session) |
| FeltKit instance session (when the person connects one) | `chrome.storage` (FeltKit's extension host) | This browser, and that instance |

Transcripts are not credentials but are sensitive: their privacy (local by default, no audio stored, nothing uploaded unless the person archives) is documented separately and is not part of this document. Keys are **not application
data**: no application function receives one, and no FeltDB record, export or archived copy holds one.

## Trust boundaries

```
 ┌──────────────────────────── the extension's origin (one trust domain) ────────────────────────────┐
 │  side panel · offscreen document · service worker                                                  │
 │    key store (src/ai/keystore.ts) ── useSecret(service, destination, use) ──► Search / provider    │
 │    FeltKit browser artifact host ── the compiled application (WASM guest: imports nothing,         │
 │                                      network none, services none) ── FeltDB over IndexedDB          │
 └────────────────────────────────────────────────────────────────────────────────────────────────────┘
   web pages: no content script, no access          other extensions: no access
   AppPort Search · model provider: receive their own key, by design
   FeltKit instance (optional): receives transcripts the person archives; from Step 4, a model key for one session
```

Everything inside the extension's origin is one trust domain. The browser does not separate the side panel's code
from the key store. The compiled application is the exception: it runs in a WebAssembly guest that can only answer
the host's calls (tests/artifact.test.ts asserts its manifest grants no network, no services and no filesystem).

## Adversaries, and what holds

**Web pages and other extensions.** They cannot read the extension's IndexedDB, `chrome.storage` or memory: the
browser's origin isolation does this, not the app. The extension runs no script in pages (no content script) and
declares no host access at install. *Holds.*

**Someone who changes the app's settings or storage (but cannot run code as the extension).** For example, a mistaken
or malicious change to the Search address, or a direct edit of IndexedDB. Each key is sealed together with the one
origin it may be sent to (AES-GCM additional data). It is opened only for a request to that origin, and refused
*before* decryption for any other. Re-pointing the stored record makes it fail to open. *Holds.* Shown by:
- `tests/credentials.test.ts`: another destination is refused with no decryption at all; an edited origin, another
  service, a flipped byte or another profile's wrapping key does not open.
- `tests/e2e/extension.e2e.mjs` (offline phase): with the address changed in Settings, the real extension refuses,
  "saved for http://127.0.0.1:8787; it is not sent to http://127.0.0.1:9", and makes no request to the new address.

**A Search installation or provider that misbehaves.** It legitimately receives its own key. It must not receive
another service's key, and it must not be able to plant the key in the app's data. Binding (above) keeps the model
key from the Search server. Every message coming back from a use of a key is redacted before it is shown, stored or
logged: the key as given, URL-encoded, JSON-escaped and base64 (also as a Basic credential). Without redaction this
was a real leak: "Search this" keeps the server's error text in its research artifact, which is application data and
is copied when archiving. *Holds.* Shown by `tests/credentials.test.ts`: a server that echoes the `Authorization`
header, raw and base64, in its 401; the app's message has `[redacted]` and no part of the key.

**Someone with the browser profile's files** (a stolen unencrypted disk, a profile backup or sync, malware reading
files as the person's OS user). **Does not hold.** "Non-extractable" is a property of the WebCrypto API, not of
storage. JavaScript cannot export the wrapping key, but Chromium writes its material into the profile's IndexedDB
files, next to the ciphertext. `tests/probes/cryptokey-on-disk.mjs` imports a known key as non-extractable, stores
it, and finds its 32 raw bytes in `Default/IndexedDB/…leveldb/000003.log` (exporting it is refused). Anyone with the
files can decrypt the keys offline. Encryption at rest buys less than it sounds:
- no plaintext in an IndexedDB dump, the DevTools storage view or an accidental copy of the store;
- the integrity and binding above.
It does not stand in for OS disk encryption and a locked OS account, which are what protect a profile at rest.

**Code running as the extension** (a malicious update, a compromised dependency, script injected into an extension
page). **Does not hold, and cannot.** That code has the same powers as the key store: it can call WebCrypto with the
stored key and send the result anywhere that answers with CORS. Nothing in the extension changes that, because the
key must be usable without being re-entered (a requirement) and the browser offers extensions no OS keychain.
What lowers the likelihood:
- **The MV3 content security policy:** no remote code, no `eval`, no inline script (`'wasm-unsafe-eval'` only, for
  speech recognition and the application's guest).
- **No content scripts.** No host access at install.
- **Dependencies are pinned** in `package-lock.json`. FeltKit is vendored as a reviewed tarball.
- **No API returns a key to its caller.** `useSecret` is the only use, so a bug elsewhere in the app does not hand
  the key out (tests/credentials.test.ts checks the key store's exports).

What limits the damage is outside the extension:
- Give the extension a **dedicated, spend-limited key** (an Anthropic workspace key with a limit). Revoke it at the
  provider if the extension or the machine is in doubt.
- The Search installation accepts the browser key only with this extension's `Origin` (agent-search
  `claude/extension-origin-keys`). That stops use from web pages, but not from a non-browser client, which can send
  any `Origin` it likes: a stolen Search key must be revoked at the installation.

**The compiled application.** Its backend functions run as a guest that imports nothing and has no network, no
services and no filesystem. The host gives it only the application's own data. Keys never pass through its functions.
*Holds.* Shown by:
- `tests/artifact.test.ts`: the manifest's grants;
- the e2e: after a full workflow, including a refused search whose error is stored, no part of the key is in any of
  the application's FeltDB rows (44 rows scanned in the last run).

## Key handling

| Stage | What happens | Shown by |
|---|---|---|
| Entry | A password field (`autocomplete=off`), cleared once saved. A key is saved only for a known destination (Search: the address entered first; provider: its API origin). | e2e |
| At rest | `{ v: 2, iv, data, hint, savedAt, origin }`: ciphertext under an AES-GCM-256 wrapping key (non-extractable, generated in this profile), additional data = service + origin. The 4-character hint is shown in Settings. | credentials.test.ts, e2e storage scan |
| Use | `useSecret(service, destination, use)`: refuse a foreign origin; open; call `use(key)`; rethrow any error redacted. The key is a JavaScript string for the duration of the call. Strings cannot be wiped, so it stays in memory until garbage-collected (not protected against code running as the extension). | credentials.test.ts |
| Display | "Saved ••••abcd, sent only to https://…". Never the key. | e2e |
| Change of destination | Refused until the key is saved again for the new address. | e2e, credentials.test.ts |
| Removal | Deletes the sealed record. The wrapping key stays; it protects nothing on its own. | – |
| Earlier versions | A key kept in plain settings is moved into the key store bound to its address, or dropped if there is none. A sealed key without an origin is bound to the first destination it is used for. | credentials.test.ts |

## Where a key must never be, and the evidence

| Sink | Status | Evidence |
|---|---|---|
| Application data (FeltDB: meetings, segments, summaries, research, preferences, and FeltDB's own rows) | Never | e2e: every row scanned for the key and its last 12 characters |
| Exports (TXT, MD, JSON, SRT, VTT) and archived copies | Never | e2e: every export file scanned; archives are copies of application data |
| `chrome.storage` | Never | e2e |
| Network | Only to the key's own origin | e2e: every side-panel request's headers and body, for the key raw or base64; the only destination is the Search installation |
| Console | Never | e2e: every side-panel console message |
| Error messages shown or stored | Redacted | credentials.test.ts (echoing server) |
| A destination other than its own | Refused before decryption | credentials.test.ts, e2e |

Not covered yet: the offscreen document's and the service worker's console (neither uses a key), and crash reports
(the extension sends none; Chromium's own crash reporting is the browser's).

## Session-only secrets for "Ask EVE about this" (Step 4)

EVE stays on the person's FeltKit instance (an `@appport/eve` agent on `@appport/eve-world-feltdb`). The model key
stays in the extension and is lent to the instance for one EVE session. The instance's own model key, if it has one,
is never used in its place.

Design constraint, from how FeltKit hosts EVE: EVE persists its sessions in FeltDB through the world, including
messages, workflow inputs and step outputs. So the key must never be a message, a workflow argument or a step's
return value. Any of those would be persisted by design.

Intended handling, to be built and then proven in Step 4:
1. **Transport.** The extension sends the key to the instance over HTTPS, with the request that starts or continues
   the session. It travels in a request header that FeltKit consumes and does not forward, never in the message body.
2. **Custody.** FeltKit keeps it only in process memory, keyed by (person, workspace, EVE session), with a short
   lifetime. It is dropped when the session ends, expires or the process restarts.
3. **Use.** At model-call time the agent's model function asks FeltKit's loopback bridge for the session's key. The
   bridge is reachable only with the agent process's own key. The model function builds the provider client in
   memory; nothing it returns contains the key.
4. **Absence.** After a restart, or once the key has expired, the session's next model call fails with "the key for
   this session is gone: ask again from the extension". It never falls back to another key.
5. **Redaction.** Every error FeltKit or the agent reports for that session is redacted with the session's key.

Proof obligation (not an architectural intention): one run with a canary key through a complete Ask-EVE session,
including a provider error that echoes the key. Then scan for the canary, raw and encoded:
- the EVE world's FeltDB (every record and payload);
- the instance's FeltDB, including FeltKit's activity, audit, invocations and EVE sessions;
- FeltKit's and the agent process's stdout and stderr, and HTTP access logs;
- every HTTP response and error body the extension received.

The run passes only if the canary is found nowhere. A second run restarts the instance mid-session and must get the
refusal of item 4.

## Not done, and why

- **No passphrase lock.** A per-session passphrase would protect the profile at rest, but it contradicts "the key
  doesn't need to be re-entered". It could be offered as an option: wrap with a key derived from the passphrase, and
  keep it unwrapped in `chrome.storage.session` while the browser runs.
- **No OS keychain.** Chrome gives extensions no access to one.
- **The provider call from the browser.** Listing models calls `api.anthropic.com` directly from the extension
  (`dangerouslyAllowBrowser`). That is acceptable for the person's own key in their own extension, and that call
  sends the key nowhere else.
