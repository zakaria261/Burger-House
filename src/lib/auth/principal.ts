import type { Pool } from 'pg';
import { authServer, roleForEmail, type Role } from './server';
import { cookieToken, createDevice, deviceCookie, readDevice } from './device';
import { databasePool } from '../postgres';
export type Authenticated = {
  deviceId: string;
  user: { id: string; email: string; name?: string };
  role: Role;
  finish(response: Response): Response;
};
export function signedInAfterRevocation(signedInAt: unknown, revokedAt: Date | null) {
  if (!revokedAt) return true;
  const at = new Date(signedInAt as string | Date).getTime();
  return Number.isFinite(at) && at > revokedAt.getTime();
}
async function lastRevocation(db: Pool, email: string): Promise<Date | null> {
  const r = await db.query(
    `SELECT max(t.revoked_at) AS at FROM terminals t JOIN device_sessions d ON d.id = t.device_id
     WHERE d.email = $1 AND t.revoked_by IS NOT NULL`,
    [email.trim().toLowerCase()],
  );
  return r.rows[0]?.at ?? null;
}
/**
 * Identifies the device and its role. The role is fixed when the device signs in and is checked
 * again on every request against ADMIN_EMAILS / STAFF_EMAILS, so removing an address revokes it.
 * `create: false` only recognises a known device: requests sent together at startup must not
 * register the same tablet twice, so /api/me alone does it.
 */
export async function authenticate(
  request: Request,
  db: Pool = databasePool(),
  { create = true }: { create?: boolean } = {},
): Promise<Authenticated | null> {
  let token = cookieToken(request);
  let device = await readDevice(db, token);
  // An address moved from one list to the other must be able to sign in again on this device.
  if (device && roleForEmail(device.user.email) !== device.role) device = null;
  if (!device) {
    if (!create || !process.env.NEON_AUTH_BASE_URL) return null;
    const { data: session } = await authServer().getSession();
    if (!session?.user || !session.user.emailVerified) return null;
    const role = roleForEmail(session.user.email);
    if (!role) return null;
    // A tablet revoked by the manager needs a new sign-in with the code received by email.
    if (role === 'staff' && !signedInAfterRevocation(session.session?.createdAt, await lastRevocation(db, session.user.email)))
      return null;
    const user = {
      id: session.user.id,
      email: session.user.email.toLowerCase(),
      name: session.user.name,
    };
    const created = await createDevice(db, user, role);
    token = created.token;
    device = { deviceId: created.id, user, role };
  }
  return {
    ...device,
    finish(response: Response) {
      // Refresh browser retention on every authenticated visit, even after the identity-provider session expires.
      response.headers.append('Set-Cookie', deviceCookie(token!));
      response.headers.set('Cache-Control', 'no-store');
      return response;
    },
  };
}
export const forbidden = (code: string, error: string) =>
  Response.json({ code, error }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
