import { handleState } from '@/lib/api';
import { authenticate, forbidden } from '@/lib/auth/principal';
import { after } from 'next/server';
import { dispatchPush } from '@/lib/push';
import { purgeClockPhotos } from '@/lib/photos';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const PURGE_EVERY_MS = 3600_000;
let purgedAt = 0;
async function handle(request: Request) {
  try {
    if (process.env.DATABASE_URL) {
      const principal = await authenticate(request);
      if (!principal)
        return Response.json(
          { code: 'SIGN_IN_REQUIRED', error: 'Connectez-vous pour accéder au restaurant.' },
          { status: 401, headers: { 'Cache-Control': 'no-store' } },
        );
      // The shared staff account never reads or writes the manager's data.
      if (principal.role !== 'admin')
        return principal.finish(forbidden('ADMIN_REQUIRED', 'Accès réservé au responsable.'));
      const { postgresStore } = await import('@/lib/postgres');
      const response = await handleState(request, postgresStore(), principal.user.email);
      after(async () => {
        try {
          await dispatchPush();
        } catch {
          console.error('Push: livraison différée.');
        }
        // The tablet already does it at each clock event; this covers the days it is not used.
        if (Date.now() - purgedAt < PURGE_EVERY_MS) return;
        purgedAt = Date.now();
        try {
          const { databasePool } = await import('@/lib/postgres');
          await purgeClockPhotos(databasePool());
        } catch {
          purgedAt = 0;
          console.error('Photos: purge différée.');
        }
      });
      if (response.status === 200) {
        const data = await response.json();
        return principal.finish(
          Response.json(
            { ...data, user: { email: principal.user.email, name: principal.user.name } },
            { status: 200, headers: response.headers },
          ),
        );
      }
      return principal.finish(response);
    }
    if (process.env.VERCEL)
      return Response.json(
        {
          code: 'DATABASE_NOT_CONFIGURED',
          error: 'La base de données du restaurant n’est pas encore configurée.',
        },
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      );
    const host = new URL(request.url).hostname;
    if (!['localhost', '127.0.0.1', '[::1]'].includes(host))
      return Response.json({ error: 'Accès local uniquement.' }, { status: 403 });
    const { sqliteStore } = await import('@/lib/sqlite');
    return handleState(request, sqliteStore);
  } catch (e) {
    console.error('Restaurant API:', e instanceof Error ? e.message : 'erreur');
    return Response.json(
      {
        code: 'SERVER_UNAVAILABLE',
        error: 'La connexion à la base du restaurant a échoué. Réessayez dans un instant.',
      },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
export const GET = handle;
export const POST = handle;
