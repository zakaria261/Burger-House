/** Difference between the server clock and this tablet, whose own clock may be wrong. */
let offset = 0;
let lastContact = 0;
export function syncServerTime(serverTime: string | undefined, sentAt: number) {
  const server = serverTime ? Date.parse(serverTime) : NaN;
  if (Number.isFinite(server)) offset = server - (sentAt + Date.now()) / 2;
}
export const serverNow = () => Date.now() + offset;
export const sinceLastContact = () => Date.now() - lastContact;

export class StaffError extends Error {
  constructor(
    message: string,
    public code?: string,
    public retryAfter?: number,
  ) {
    super(message);
  }
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/**
 * Calls the tablet API. A network cut or a busy server is retried with the same request id, which
 * the server answers only once: a clock event can never be recorded twice.
 */
export async function staffFetch<T>(
  action: string,
  body?: Record<string, unknown>,
  { retries = 2, timeout = 15_000 }: { retries?: number; timeout?: number } = {},
): Promise<T> {
  const requestId = crypto.randomUUID();
  for (let attempt = 0; ; attempt++) {
    const sentAt = Date.now();
    let response: Response;
    let data: Record<string, unknown>;
    try {
      response = await fetch('/api/staff/' + action, {
        method: body ? 'POST' : 'GET',
        cache: 'no-store',
        headers: body
          ? { 'Content-Type': 'application/json', 'X-BH-Request-Id': requestId }
          : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeout),
      });
      data = await response.json();
    } catch {
      if (attempt < retries) {
        await wait(500 * (attempt + 1));
        continue;
      }
      throw new StaffError('Connexion interrompue. Rien n’a été confirmé : réessayez.', 'OFFLINE');
    }
    lastContact = Date.now();
    syncServerTime(data.serverTime as string | undefined, sentAt);
    if (response.ok) return data as T;
    if (response.status === 503 && attempt < retries) {
      await wait(700 * (attempt + 1));
      continue;
    }
    throw new StaffError(
      (data.error as string) || 'Service momentanément indisponible. Réessayez.',
      data.code as string | undefined,
      data.retryAfter as number | undefined,
    );
  }
}
