/**
 * How a key the person brings is sealed, and the rules for using it (docs/CREDENTIALS.md). Pure: storage is the key
 * store's (keystore.ts); this module is the same code in the extension and in tests.
 *
 *   Sealed      AES-GCM-256 under a non-extractable wrapping key, with additional data naming the service and the
 *               one origin the key may be sent to. Changing either in storage makes the ciphertext fail to open:
 *               a key cannot be re-pointed at another destination by writing to storage.
 *   Bound       A key is opened only for its own origin, or one the person added for it (`also`: their FeltKit
 *               instance, to lend the model key to an agent for a session); any other destination is refused before
 *               decryption, so the key is never in memory for a request it must not go to.
 *   Redacted    Every message that leaves a use of the key (an error to show, to store with a research artifact,
 *               to log) has the key removed first, in the forms a server might echo it back in.
 */
export interface Sealed {
  v: 2;
  iv: number[];
  data: number[];
  /** Last 4 characters, for the settings screen. */
  hint: string;
  savedAt: number;
  /** The origin the key is for. Absent only for a key saved by an earlier version (bound on first use). */
  origin?: string;
  /** Other origins the person allowed it to be sent to (sorted). Sealed too: storage cannot add one. */
  also?: string[];
}
/** What earlier versions stored: no additional data, no origin. */
export interface SealedV1 { iv: number[]; data: number[]; hint: string; savedAt: number }

export class CredentialRefused extends Error {
  readonly code = "CREDENTIAL_REFUSED";
}

const encoder = new TextEncoder();
// With no other origins this is exactly what a key saved before `also` existed was sealed with.
const additionalData = (service: string, origin: string, also: readonly string[] = []) => encoder.encode(`felt-transcribe/secret/v2\u0000${service}\u0000${[origin, ...also].join("\u0001")}`);

/** An origin from an address, or a refusal: a key is bound to an exact scheme, host and port. */
export function originOf(address: string): string {
  let url: URL;
  try { url = new URL(address); } catch { throw new CredentialRefused(`${JSON.stringify(address)} is not an address a key can be bound to.`); }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) {
    throw new CredentialRefused(`A key is sent only over HTTPS (or to this computer): ${url.origin} is neither.`);
  }
  return url.origin;
}

export async function newWrappingKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function seal(wrapping: CryptoKey, service: string, origin: string, secret: string, now = Date.now(), alsoTo: readonly string[] = []): Promise<Sealed> {
  const value = secret.trim();
  if (!value) throw new CredentialRefused("The key is empty.");
  const bound = originOf(origin);
  const also = [...new Set(alsoTo.map(originOf))].filter((o) => o !== bound).sort();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: additionalData(service, bound, also) }, wrapping, encoder.encode(value)));
  return { v: 2, iv: [...iv], data: [...data], hint: value.slice(-4), savedAt: now, origin: bound, ...(also.length ? { also } : {}) };
}

/**
 * The key, for a request to `destination`, or a refusal. A key saved by an earlier version (no origin) is opened and
 * returned with `rebind`: the caller seals it again for this destination, which becomes its only one.
 */
export async function open(wrapping: CryptoKey, service: string, sealed: Sealed | SealedV1, destination: string): Promise<{ key: string; rebind: boolean }> {
  const target = originOf(destination);
  const bound = "v" in sealed ? sealed.origin : undefined;
  const also = "v" in sealed ? (sealed.also ?? []) : [];
  if (bound !== undefined && bound !== target && !also.includes(target)) throw new CredentialRefused(`This key was saved for ${[bound, ...also].join(" and ")}; it is not sent to ${target}. Save the key again for the new address.`);
  try {
    const params: AesGcmParams = { name: "AES-GCM", iv: new Uint8Array(sealed.iv), ...("v" in sealed && bound !== undefined ? { additionalData: additionalData(service, bound, also) } : {}) };
    return { key: new TextDecoder().decode(await crypto.subtle.decrypt(params, wrapping, new Uint8Array(sealed.data))), rebind: bound === undefined };
  } catch {
    throw new CredentialRefused("The saved key could not be opened (it was changed in storage, or saved for another service). Save it again.");
  }
}

/** `text` without any of `secrets`, as given and in the encodings a server could echo them in. */
export function redact(text: string, secrets: Array<string | null | undefined>): string {
  let out = String(text);
  for (const s of secrets) {
    if (!s || s.length < 6) continue;
    const forms = new Set([s, encodeURIComponent(s), JSON.stringify(s).slice(1, -1), btoa(s), btoa(s).replace(/=+$/, ""), btoa(`:${s}`).replace(/=+$/, "")]);
    for (const f of forms) out = out.split(f).join("[redacted]");
  }
  return out;
}
