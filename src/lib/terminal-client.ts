'use client';
import { canonical, sha256Hex, signCanonical } from './terminal-signature';

/**
 * The terminal's identity: a P-256 key pair generated in the browser with `extractable: false`.
 * The private key is stored as a CryptoKey object in IndexedDB; no script can read its bytes,
 * so copying the cookies or the storage of this device does not let another device sign.
 */
const DB = 'bh-terminal';
const STORE = 'keys';
const KEY = 'terminal-key-v1';
type Stored = { privateKey: CryptoKey; publicKey: JsonWebKey };
function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>) {
  const db = await database();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = fn(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}
export async function readTerminalKey() {
  try {
    return ((await run('readonly', (s) => s.get(KEY))) as Stored | undefined) ?? null;
  } catch {
    return null;
  }
}
/** Creates a new key pair, replacing any previous one (a new approval is then required). */
export async function createTerminalKey() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const stored: Stored = {
    privateKey: pair.privateKey,
    publicKey: await crypto.subtle.exportKey('jwk', pair.publicKey),
  };
  await run('readwrite', (s) => s.put(stored, KEY));
  // Ask the browser to keep this storage (installed web app on iOS / Android).
  await navigator.storage?.persist?.().catch(() => false);
  return stored;
}
export async function deleteTerminalKey() {
  try {
    await run('readwrite', (s) => s.delete(KEY));
  } catch {}
}

/** Difference between the server clock and this device, so a wrong tablet clock still signs. */
let offset = 0;
export function syncServerTime(serverTime: string | undefined, sentAt: number) {
  const server = serverTime ? Date.parse(serverTime) : NaN;
  if (Number.isFinite(server)) offset = server - (sentAt + Date.now()) / 2;
}
export const serverNow = () => Date.now() + offset;

export class TerminalError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
    public data?: Record<string, unknown>,
  ) {
    super(message);
  }
}
export async function signedPost<T = Record<string, unknown>>(
  path: string,
  body: Record<string, unknown>,
  key?: Stored | null,
): Promise<T> {
  const stored = key ?? (await readTerminalKey());
  if (!stored)
    throw new TerminalError('Ce terminal doit être autorisé à nouveau.', 401, 'KEY_MISSING');
  const raw = JSON.stringify(body);
  const requestId = crypto.randomUUID();
  const timestamp = String(Math.round(serverNow()));
  const signature = await signCanonical(
    stored.privateKey,
    canonical('POST', path, timestamp, requestId, await sha256Hex(raw)),
  );
  const send = async () => {
    const sentAt = Date.now();
    const response = await fetch(path, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'X-BH-Timestamp': timestamp,
        'X-BH-Request-Id': requestId,
        'X-BH-Signature': signature,
      },
      body: raw,
    });
    const data = await response.json().catch(() => ({}));
    syncServerTime(data.serverTime, sentAt);
    return { response, data };
  };
  let result;
  try {
    result = await send();
  } catch {
    // One automatic retry with the same signed request id: the server answers it only once.
    try {
      result = await send();
    } catch {
      throw new TerminalError(
        'Connexion Internet interrompue. Le pointage n’a pas été envoyé.',
        0,
        'OFFLINE',
      );
    }
  }
  if (!result.response.ok)
    throw new TerminalError(
      result.data.error || 'Pointage indisponible.',
      result.response.status,
      result.data.code,
      result.data,
    );
  return result.data as T;
}
