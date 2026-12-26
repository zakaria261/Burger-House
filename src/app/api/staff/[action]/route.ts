import { after } from 'next/server';
import { authenticate } from '@/lib/auth/principal';
import { databasePool } from '@/lib/postgres';
import { staffHandler } from '@/lib/staff';
import { dispatchPush } from '@/lib/push';
import { purgeClockPhotos } from '@/lib/photos';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
async function handle(request: Request, context: { params: Promise<{ action: string }> }) {
  const { action } = await context.params;
  if (!process.env.DATABASE_URL)
    return Response.json(
      { code: 'ONLINE_ONLY', error: 'Le pointage salarié fonctionne sur l’espace en ligne.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  try {
    const db = databasePool();
    const principal = await authenticate(request, db, { create: false });
    const response = await staffHandler(request, action, db, principal);
    // "terminal" may have announced a new device to the manager.
    if (response.status === 200 && (action === 'clock' || action === 'terminal'))
      after(async () => {
        try {
          await purgeClockPhotos(db);
        } catch {
          console.error('Photos: purge différée.');
        }
        try {
          await dispatchPush();
        } catch {
          console.error('Push: livraison différée.');
        }
      });
    return principal ? principal.finish(response) : response;
  } catch (e) {
    // Never log request bodies: they may contain a personal code.
    console.error('Staff API:', e instanceof Error ? e.name : 'erreur');
    return Response.json(
      { code: 'SERVER_UNAVAILABLE', error: 'Pointage momentanément indisponible. Réessayez.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
export const GET = handle;
export const POST = handle;
