import { authenticate } from '@/lib/auth/principal';
import { databasePool } from '@/lib/postgres';
import { photoHandler } from '@/lib/photos';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!process.env.DATABASE_URL) return new Response(null, { status: 404 });
  try {
    const db = databasePool();
    return await photoHandler(id, db, await authenticate(request, db));
  } catch (e) {
    console.error('Photos API:', e instanceof Error ? e.name : 'erreur');
    return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
