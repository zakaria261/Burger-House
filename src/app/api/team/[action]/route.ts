import { authenticate } from '@/lib/auth/principal';
import { databasePool } from '@/lib/postgres';
import { teamHandler } from '@/lib/team-admin';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
async function handle(request: Request, context: { params: Promise<{ action: string }> }) {
  const { action } = await context.params;
  if (!process.env.DATABASE_URL)
    return Response.json(
      { code: 'ONLINE_ONLY', error: 'Disponible sur l’espace en ligne.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  try {
    const db = databasePool();
    const principal = await authenticate(request, db);
    const response = await teamHandler(request, action, db, principal);
    return principal ? principal.finish(response) : response;
  } catch (e) {
    console.error('Team API:', e instanceof Error ? e.name : 'erreur');
    return Response.json(
      { error: 'Service momentanément indisponible. Réessayez.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
export const GET = handle;
export const POST = handle;
