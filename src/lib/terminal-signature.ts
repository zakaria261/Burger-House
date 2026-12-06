/**
 * Request signing for trusted clock-in terminals.
 *
 * The terminal holds a P-256 private key created with `extractable: false`: the browser can sign
 * with it but no script (and no copy of the cookies) can read it. Each request signs its method,
 * path, a server-aligned timestamp, a unique request id and the SHA-256 of its body.
 */
const enc = new TextEncoder();
export const SIGNATURE_WINDOW_MS = 90_000;
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9-]{16,80}$/;
export type TerminalKey = { kty: 'EC'; crv: 'P-256'; x: string; y: string };
const b64url = /^[A-Za-z0-9_-]+$/;
export function validPublicKey(value: unknown): value is TerminalKey {
  const k = value as Record<string, unknown> | null;
  return (
    !!k &&
    typeof k === 'object' &&
    k.kty === 'EC' &&
    k.crv === 'P-256' &&
    typeof k.x === 'string' &&
    typeof k.y === 'string' &&
    k.x.length === 43 &&
    k.y.length === 43 &&
    b64url.test(k.x) &&
    b64url.test(k.y) &&
    k.d === undefined
  );
}
export function publicKeyOnly(k: TerminalKey): TerminalKey {
  return { kty: 'EC', crv: 'P-256', x: k.x, y: k.y };
}
function hex(buffer: ArrayBuffer) {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
function toB64url(buffer: ArrayBuffer) {
  let s = '';
  for (const b of new Uint8Array(buffer)) s += String.fromCharCode(b);
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
function fromB64url(value: string) {
  const s = atob(value.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
export async function sha256Hex(text: string) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}
/** RFC 7638 thumbprint, to recognise a key without storing anything secret. */
export async function thumbprint(k: TerminalKey) {
  return toB64url(
    await crypto.subtle.digest(
      'SHA-256',
      enc.encode(`{"crv":"P-256","kty":"EC","x":"${k.x}","y":"${k.y}"}`),
    ),
  );
}
export function canonical(
  method: string,
  path: string,
  timestamp: string,
  requestId: string,
  bodyHash: string,
) {
  return ['bh-terminal-v1', method.toUpperCase(), path, timestamp, requestId, bodyHash].join('\n');
}
export async function signCanonical(privateKey: CryptoKey, text: string) {
  return toB64url(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, enc.encode(text)),
  );
}
export async function verifyCanonical(key: TerminalKey, text: string, signature: string) {
  if (!/^[A-Za-z0-9_-]{86}$/.test(signature)) return false;
  try {
    const imported = await crypto.subtle.importKey(
      'jwk',
      publicKeyOnly(key),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      imported,
      fromB64url(signature),
      enc.encode(text),
    );
  } catch {
    return false;
  }
}
export type SignatureCheck =
  | { ok: true; requestId: string }
  | { ok: false; reason: 'missing' | 'expired' | 'invalid' };
export async function checkSignedRequest(
  request: Request,
  rawBody: string,
  key: TerminalKey,
  now = Date.now(),
): Promise<SignatureCheck> {
  const timestamp = request.headers.get('x-bh-timestamp') ?? '';
  const requestId = request.headers.get('x-bh-request-id') ?? '';
  const signature = request.headers.get('x-bh-signature') ?? '';
  if (!/^\d{13}$/.test(timestamp) || !REQUEST_ID_PATTERN.test(requestId) || !signature)
    return { ok: false, reason: 'missing' };
  if (Math.abs(now - Number(timestamp)) > SIGNATURE_WINDOW_MS)
    return { ok: false, reason: 'expired' };
  const text = canonical(
    request.method,
    new URL(request.url).pathname,
    timestamp,
    requestId,
    await sha256Hex(rawBody),
  );
  return (await verifyCanonical(key, text, signature))
    ? { ok: true, requestId }
    : { ok: false, reason: 'invalid' };
}

/**
 * Optional, complementary check: TERMINAL_ALLOWED_IPS lists the restaurant's public addresses
 * (exact IPv4/IPv6 or IPv4 CIDR). It is never treated as proof of presence on its own.
 */
export function clientIp(request: Request) {
  return (
    request.headers.get('x-real-ip')?.trim() ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    ''
  );
}
function ipv4(value: string) {
  const parts = value.split('.');
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255))
    return null;
  return parts.reduce((a, p) => a * 256 + Number(p), 0);
}
export function ipAllowed(ip: string, rules = process.env.TERMINAL_ALLOWED_IPS ?? '') {
  const list = rules
    .split(',')
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean);
  if (!list.length) return true;
  const address = ip.trim().toLowerCase();
  if (!address) return false;
  return list.some((rule) => {
    if (!rule.includes('/')) return rule === address;
    const [base, bitsText] = rule.split('/');
    const bits = Number(bitsText);
    const a = ipv4(address);
    const b = ipv4(base);
    if (a === null || b === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
    const mask = bits === 0 ? 0 : 2 ** 32 - 2 ** (32 - bits);
    return (a & mask) >>> 0 === (b & mask) >>> 0;
  });
}
