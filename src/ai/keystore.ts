/**
 * API keys the person brings (a model provider's, AppPort Search's), kept so they are entered once.
 *
 * Where: this browser's own IndexedDB database (src/store/legacy.ts), never the application's data: no application
 * function, FeltDB record, export or connected instance ever holds a key. In the extension that is the extension's origin, which no web page and no content
 * script can open (they run in the page's origin), and no other extension can read.
 * How: encrypted with AES-GCM under a key WebCrypto generated as non-extractable. The wrapping key is stored as a
 * CryptoKey object (IndexedDB keeps it as such); no script, this app's included, can ever read its bytes, only ask the
 * browser to use it. What is on disk is ciphertext plus a 4-character hint for the settings screen.
 * Limits, stated: anyone who can run code as this extension, or who has the person's browser profile and OS account,
 * can still use the key; the browser does not put extension storage behind the OS keychain. Removing it deletes both.
 * A key never goes into logs, exports, the transcript or any request except to the service it belongs to.
 */
import { localDelete, localGet as getSetting, localSet as setSetting } from "../store/legacy";

interface Sealed { iv: number[]; data: number[]; hint: string; savedAt: number }
const WRAP = "keystore.wrapping-key";
const name = (service: string) => `keystore.secret.${service}`;

async function wrappingKey(): Promise<CryptoKey> {
  const existing = await getSetting<CryptoKey | null>(WRAP, null);
  if (existing) return existing;
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  await setSetting(WRAP, key);
  return key;
}

export async function saveSecret(service: string, secret: string): Promise<void> {
  const value = secret.trim();
  if (!value) throw new Error("The key is empty.");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await wrappingKey(), new TextEncoder().encode(value)));
  const sealed: Sealed = { iv: [...iv], data: [...data], hint: value.slice(-4), savedAt: Date.now() };
  await setSetting(name(service), sealed);
}

export async function readSecret(service: string): Promise<string | null> {
  const sealed = await getSetting<Sealed | null>(name(service), null);
  if (!sealed) return null;
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(sealed.iv) }, await wrappingKey(), new Uint8Array(sealed.data));
  return new TextDecoder().decode(plain);
}

/** What the settings screen may show: that a key is saved, its last 4 characters, and when. Never the key. */
export async function secretStatus(service: string): Promise<{ saved: boolean; hint?: string; savedAt?: number }> {
  const sealed = await getSetting<Sealed | null>(name(service), null);
  return sealed ? { saved: true, hint: sealed.hint, savedAt: sealed.savedAt } : { saved: false };
}

export async function removeSecret(service: string): Promise<void> {
  await localDelete(name(service));
}
