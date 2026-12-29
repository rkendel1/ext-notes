/**
 * API keys the person brings (a model provider's, AppPort Search's), kept so they are entered once. Threat model
 * and what this does and does not protect: docs/CREDENTIALS.md.
 *
 * Where: this browser's own IndexedDB database (src/store/legacy.ts), never the application's data: no application
 * function, FeltDB record, export or connected instance holds a key. In the extension that is the extension's
 * origin, which no web page and no content script can open, and no other extension can read.
 * How (src/ai/sealed.ts): sealed with AES-GCM under a non-extractable WebCrypto key, bound to one service and one
 * destination origin. Keys are used only through `useSecret`, which opens one for a request to its own origin and
 * redacts it from anything that comes back. There is no function that returns a key to its caller.
 */
import { localDelete, localGet, localSet } from "../store/legacy";
import { newWrappingKey, open, redact, seal, type Sealed, type SealedV1 } from "./sealed";

const WRAP = "keystore.wrapping-key";
const name = (service: string) => `keystore.secret.${service}`;

async function wrappingKey(): Promise<CryptoKey> {
  const existing = await localGet<CryptoKey | null>(WRAP, null);
  if (existing) return existing;
  const key = await newWrappingKey();
  await localSet(WRAP, key);
  return key;
}

/** Keeps `secret` for `service`, to be sent only to `destination`'s origin. */
export async function saveSecret(service: string, secret: string, destination: string): Promise<void> {
  await localSet(name(service), await seal(await wrappingKey(), service, destination, secret));
}

/**
 * Runs `use` with the key, for a request to `destination`: refused before decryption when the key belongs to another
 * origin. Whatever `use` throws is rethrown with the key removed from its message.
 */
export async function useSecret<T>(service: string, destination: string, use: (key: string) => Promise<T>): Promise<T> {
  const sealed = await localGet<Sealed | SealedV1 | null>(name(service), null);
  if (!sealed) throw new Error("No key is saved for this service.");
  const wrapping = await wrappingKey();
  const { key, rebind } = await open(wrapping, service, sealed, destination);
  if (rebind) await localSet(name(service), await seal(wrapping, service, destination, key, sealed.savedAt));
  try {
    return await use(key);
  } catch (error) {
    const message = redact((error as Error)?.message ?? String(error), [key]);
    throw Object.assign(new Error(message), { name: (error as Error)?.name ?? "Error" });
  }
}

/** What the settings screen may show: that a key is saved, its last 4 characters, when, and where it goes. Never the key. */
export async function secretStatus(service: string): Promise<{ saved: boolean; hint?: string; savedAt?: number; origin?: string; also?: string[] }> {
  const sealed = await localGet<Sealed | SealedV1 | null>(name(service), null);
  return sealed ? { saved: true, hint: sealed.hint, savedAt: sealed.savedAt, ...("v" in sealed && sealed.origin ? { origin: sealed.origin } : {}), ...("v" in sealed && sealed.also?.length ? { also: sealed.also } : {}) } : { saved: false };
}

/**
 * The person allows (or no longer allows) the key to be sent to one more destination as well as its own: their FeltKit
 * instance, which lends it to an agent for a session. Sealed again with the new set; nothing else changes.
 */
export async function allowDestination(service: string, destination: string, allowed: boolean): Promise<void> {
  const sealed = await localGet<Sealed | SealedV1 | null>(name(service), null);
  if (!sealed || !("v" in sealed) || !sealed.origin) throw new Error("Save the key first.");
  const wrapping = await wrappingKey();
  const { key } = await open(wrapping, service, sealed, sealed.origin);
  const target = new URL(destination).origin;
  const also = new Set(sealed.also ?? []);
  if (allowed) also.add(target);
  else also.delete(target);
  await localSet(name(service), await seal(wrapping, service, sealed.origin, key, sealed.savedAt, [...also]));
}

export async function removeSecret(service: string): Promise<void> {
  await localDelete(name(service));
}
