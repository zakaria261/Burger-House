import { authenticate } from '@/lib/auth/principal';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/** Tells the app which space to open. Access itself is enforced by every data route. */
export async function GET(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  if (!process.env.DATABASE_URL) {
    const host = new URL(request.url).hostname;
    if (process.env.VERCEL || !['localhost', '127.0.0.1', '[::1]'].includes(host))
      return Response.json({ code: 'DATABASE_NOT_CONFIGURED' }, { status: 503, headers });
    return Response.json({ role: 'admin', local: true }, { headers });
  }
  try {
    const principal = await authenticate(request);
    if (!principal) return Response.json({ code: 'SIGN_IN_REQUIRED' }, { status: 401, headers });
    return principal.finish(
      Response.json(
        { role: principal.role, email: principal.user.email },
        { headers },
      ),
    );
  } catch {
    return Response.json({ code: 'SERVER_UNAVAILABLE' }, { status: 503, headers });
  }
}
