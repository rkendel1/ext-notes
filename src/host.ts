/**
 * Where the app is running, and what it can reach from there. The one place the app looks at its host:
 *   extension  Chrome side panel (feltkit target:browser-extension, local-first). An instance is optional: FeltKit's
 *              extension host publishes `__feltkitExtension.url`, null until the person connects one in options.
 *   web        A page served by `feltkit dev` or a deployment: the instance is the page's own origin.
 */
import { createClient } from "@feltdb/feltkit/client";
import { extensionRecorder } from "./recorder/extension";
import { webRecorder } from "./recorder/web";
import type { Recorder } from "./recorder/types";

declare const chrome: any;
type FeltKitClient = ReturnType<typeof createClient>;

export const isExtension = typeof location !== "undefined" && location.protocol === "chrome-extension:" && Boolean((globalThis as { chrome?: { runtime?: { id?: string } } }).chrome?.runtime?.id);

let recorder: Recorder | null = null;
export const getRecorder = (): Recorder => (recorder ??= isExtension ? extensionRecorder() : webRecorder());

/** A client of the FeltKit instance, when there is one (the optional archive), else null. */
export function instanceClient(): FeltKitClient | null {
  if (isExtension) {
    const host = (globalThis as { __feltkitExtension?: { url: string | null } }).__feltkitExtension;
    return host?.url ? createClient() : null;
  }
  return createClient();
}

export function openExtensionOptions() { if (isExtension) chrome.runtime.openOptionsPage(); }
