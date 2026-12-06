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
/**
 * Identifies the device and its role. The role is fixed when the device signs in and is checked
 * again on every request against ADMIN_EMAILS / STAFF_EMAILS, so removing an address revokes it.
 */
export async function authenticate(
  request: Request,
  db: Pool = databasePool(),
): Promise<Authenticated | null> {
  let token = cookieToken(request);
  let device = await readDevice(db, token);
  if (!device) {
    if (!process.env.NEON_AUTH_BASE_URL) return null;
    const { data: session } = await authServer().getSession();
    if (!session?.user || !session.user.emailVerified) return null;
    const role = roleForEmail(session.user.email);
    if (!role) return null;
    const user = {
      id: session.user.id,
      email: session.user.email.toLowerCase(),
      name: session.user.name,
    };
    const created = await createDevice(db, user, role);
    token = created.token;
    device = { deviceId: created.id, user, role };
  }
  if (roleForEmail(device.user.email) !== device.role) return null;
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
