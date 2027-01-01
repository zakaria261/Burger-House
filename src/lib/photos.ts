import type { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPostgresStore } from './postgres';
import { applyAction, ValidationError } from './engine';
import { CLOCK_PHOTO_DAYS } from './model';

export { CLOCK_PHOTO_DAYS };
export const MAX_PHOTO_BYTES = 600_000;
/** Largest accepted JSON body: the picture in base64 plus a few fields. */
export const MAX_PHOTO_BODY = 850_000;
type Db = Pool | PoolClient;

/** Only a real JPEG, already resized by the browser, is accepted. */
export function parsePhoto(value: unknown): Buffer | null {
  if (typeof value !== 'string' || value.length > MAX_PHOTO_BODY) return null;
  const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) return null;
  const bytes = Buffer.from(match[1], 'base64');
  const jpeg =
    bytes.length > 500 &&
    bytes.length <= MAX_PHOTO_BYTES &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff;
  return jpeg ? bytes : null;
}
export async function insertPhoto(
  db: Db,
  photo: {
    id: string;
    kind: 'clock' | 'stock';
    bytes: Buffer;
    employeeId?: string;
    itemId?: string;
    actor?: string;
  },
) {
  await db.query(
    `INSERT INTO photos(id,kind,mime,bytes,employee_id,item_id,created_by) VALUES ($1,$2,'image/jpeg',$3,$4,$5,$6)`,
    [photo.id, photo.kind, photo.bytes, photo.employeeId ?? null, photo.itemId ?? null, photo.actor ?? null],
  );
}
/** Clock-in pictures are only useful to check recent events: they never outlive CLOCK_PHOTO_DAYS. */
export async function purgeClockPhotos(db: Db) {
  await db.query(
    "DELETE FROM photos WHERE kind='clock' AND created_at < now() - ($1::int * interval '1 day')",
    [CLOCK_PHOTO_DAYS],
  );
}
/** Adds, replaces or removes (null) a product picture. Shared by the manager and the tablet. */
export async function saveStockPhoto(
  db: Pool,
  itemId: string,
  bytes: Buffer | null,
  actor: string,
): Promise<{ photoId: string | null; revision: number }> {
  const store = createPostgresStore(db);
  for (let attempt = 0; attempt < 5; attempt++) {
    const snapshot = await store.read('live', ['stock']);
    if (!snapshot) throw new Error('État indisponible');
    const photoId = bytes ? randomUUID() : null;
    const action = { type: 'stock.photo' as const, itemId, photoId };
    const next = await applyAction(snapshot.state, action, new Date(), actor);
    const saved = await store.update(
      'live',
      snapshot.revision,
      next,
      snapshot.state,
      action,
      async (c) => {
        await c.query("DELETE FROM photos WHERE kind='stock' AND item_id=$1", [itemId]);
        if (bytes && photoId)
          await insertPhoto(c, { id: photoId, kind: 'stock', bytes, itemId, actor });
      },
    );
    if (saved) return { photoId, revision: snapshot.revision + 1 };
  }
  throw new ValidationError('Modification simultanée. Réessayez.');
}
/** Clock-in pictures are for the manager only; the tablet can only show product pictures. */
export async function photoHandler(
  id: string,
  db: Pool,
  principal: { role: 'admin' | 'staff' } | null,
): Promise<Response> {
  const none = (status: number) =>
    new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });
  if (!principal) return none(401);
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return none(404);
  const r = await db.query(
    // An expired clock-in picture stays closed even if the clean-up has not run yet.
    `SELECT kind,mime,bytes FROM photos WHERE id=$1
     AND (kind='stock' OR ($2 AND created_at >= now() - ($3::int * interval '1 day')))`,
    [id, principal.role === 'admin', CLOCK_PHOTO_DAYS],
  );
  const photo = r.rows[0];
  if (!photo) return none(404);
  return new Response(new Uint8Array(photo.bytes), {
    headers: {
      'Content-Type': photo.mime,
      'Content-Disposition': 'inline',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      Vary: 'Cookie',
      // A new picture always has a new address, so the old one never needs checking again.
      'Cache-Control':
        photo.kind === 'stock' ? 'private, max-age=31536000, immutable' : 'private, max-age=600',
    },
  });
}
