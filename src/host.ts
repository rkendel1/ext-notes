/**
 * Where the app is running, and who hosts the application. The one place the app looks at its host:
 *
 *   extension  Chrome side panel and offscreen document. The application (the same compiled felt-transcribe.app an
 *              AppBoundry or FeltKit instance runs) is hosted in the browser by FeltKit's browser artifact host, on
 *              FeltDB over IndexedDB: everything works with no instance and no network. An instance is optional
 *              (FeltKit's extension host publishes `__feltkitExtension.url`, null until the person connects one):
 *              when there is one, the person can archive copies there.
 *   web        A page served by `feltkit dev` or a deployment: the page's own instance hosts the application.
 *
 * Either way the rest of the app has one FeltKit client and calls the same functions (src/store/db.ts).
 */
import { createClient } from "@feltdb/feltkit/client";
import { extensionRecorder } from "./recorder/extension";
import { webRecorder } from "./recorder/web";
import type { Recorder } from "./recorder/types";

declare const chrome: any;
export type FeltKitClient = ReturnType<typeof createClient>;

export const isExtension = typeof location !== "undefined" && location.protocol === "chrome-extension:" && Boolean((globalThis as { chrome?: { runtime?: { id?: string } } }).chrome?.runtime?.id);

let recorder: Recorder | null = null;
export const getRecorder = (): Recorder => (recorder ??= isExtension ? extensionRecorder() : webRecorder());

/** Tokens kept in memory: the browser host needs none, and nothing of a session is written to localStorage. */
const memoryTokens = () => { let t: string | null = null; return { get: () => t, set: (v: string | null) => { t = v; } }; };

let local: Promise<FeltKitClient> | null = null;
/**
 * The client of the application's host. In the extension: the application running in this document, on the
 * extension's FeltDB state (every document of the extension opens the same state; FeltDB arbitrates).
 */
export function appClient(): Promise<FeltKitClient> {
  if (!isExtension) return Promise.resolve(createClient());
  return (local ??= (async () => {
    const { openBrowserArtifact } = await import("@feltdb/feltkit/appboundry/browser");
    const hosted = await openBrowserArtifact({ base: chrome.runtime.getURL("app/") });
    addEventListener("pagehide", () => void hosted.close());
    return createClient({ url: hosted.url, fetch: hosted.fetch, session: "bearer", tokens: memoryTokens() as never });
  })());
}

/** A client of the connected FeltKit instance (the optional archive), when the extension has one; else null. */
export function instanceClient(): FeltKitClient | null {
  if (!isExtension) return null; // on the web the application's host is the instance
  const host = (globalThis as { __feltkitExtension?: { url: string | null } }).__feltkitExtension;
  return host?.url ? createClient() : null;
}

export function openExtensionOptions() { if (isExtension) chrome.runtime.openOptionsPage(); }
