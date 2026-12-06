import { createNeonAuth } from '@neon/auth/next/server';
let instance: ReturnType<typeof createNeonAuth> | undefined;
export function authServer() {
  if (!instance) {
    const baseUrl = process.env.NEON_AUTH_BASE_URL;
    const secret = process.env.NEON_AUTH_COOKIE_SECRET;
    if (!baseUrl || !secret) throw new Error('Configuration de connexion manquante.');
    instance = createNeonAuth({ baseUrl, cookies: { secret } });
  }
  return instance;
}
export function authorizedEmail(email: string) {
  return (process.env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
    .includes(email.trim().toLowerCase());
}
function emails(name: string) {
  return (process.env[name] ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}
export type Role = 'admin' | 'staff';
/** Shared staff account(s): clock-in terminal only, never the manager's data. */
export function staffEmail(email: string) {
  return emails('STAFF_EMAILS').includes(email.trim().toLowerCase());
}
/** An address listed as manager stays a manager; it never becomes a staff account. */
export function roleForEmail(email: string): Role | null {
  if (authorizedEmail(email)) return 'admin';
  if (staffEmail(email)) return 'staff';
  return null;
}
