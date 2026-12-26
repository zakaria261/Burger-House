import type { Pool } from 'pg';
import type { Authenticated } from './auth/principal';
import { createPostgresStore } from './postgres';
import { applyAction, publicState, verifyLegacyPin, ValidationError } from './engine';
import { isSameOrigin } from './origin';
import { generatePin, pinIndex } from './pin';
import { CLOCK_PHOTO_DAYS, MAX_PHOTO_BODY, parsePhoto, saveStockPhoto } from './photos';
import { closeEmployeeSessions, journal } from './staff';

const reply = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Manager-only routes. Every call re-checks the role on the server. */
export async function teamHandler(
  request: Request,
  action: string,
  db: Pool,
  principal: Authenticated | null,
): Promise<Response> {
  if (!principal) return reply({ code: 'SIGN_IN_REQUIRED', error: 'Connexion requise.' }, 401);
  if (principal.role !== 'admin')
    return reply({ code: 'ADMIN_REQUIRED', error: 'Accès réservé au responsable.' }, 403);
  const actor = principal.user.email;

  if (request.method === 'GET') {
    if (action === 'terminals') {
      const r = await db.query(
        `SELECT id,name,status,approved_at,last_seen_at,revoked_at FROM terminals
         WHERE status <> 'pending' AND (status='active' OR revoked_at > now() - interval '30 days')
         ORDER BY (status='revoked'), last_seen_at DESC NULLS LAST LIMIT 30`,
      );
      return reply({
        terminals: r.rows.map((t) => ({
          id: t.id,
          name: t.name,
          status: t.status,
          connectedAt: t.approved_at,
          lastSeenAt: t.last_seen_at,
          revokedAt: t.revoked_at,
        })),
        networkRule: !!process.env.TERMINAL_ALLOWED_IPS?.trim(),
        photoDays: CLOCK_PHOTO_DAYS,
      });
    }
    if (action === 'journal') {
      const r = await db.query(
        `SELECT j.id,j.at,j.outcome,j.source,j.event,j.employee_id,j.terminal_id,j.actor,j.detail,t.name AS terminal
         FROM clock_journal j LEFT JOIN terminals t ON t.id=j.terminal_id
         ORDER BY j.at DESC LIMIT 150`,
      );
      return reply({
        journal: r.rows.map((j) => ({
          id: j.id,
          at: j.at,
          outcome: j.outcome,
          source: j.source,
          event: j.event,
          employeeId: j.employee_id,
          terminal: j.terminal,
          actor: j.actor,
          detail: j.detail,
        })),
      });
    }
    return reply({ error: 'Ressource inconnue.' }, 404);
  }
  if (request.method !== 'POST') return reply({ error: 'Méthode interdite.' }, 405);
  if (!isSameOrigin(request)) return reply({ error: 'Origine refusée.' }, 403);
  if (!request.headers.get('content-type')?.includes('application/json'))
    return reply({ error: 'Format JSON requis.' }, 415);
  const raw = await request.text();
  if (raw.length > (action === 'stock-photo' ? MAX_PHOTO_BODY : 2000)) return reply({ error: 'Envoi trop volumineux.' }, 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw);
    if (!body || typeof body !== 'object') throw new Error();
  } catch {
    return reply({ error: 'Requête JSON invalide.' }, 400);
  }

  if (action === 'pin') {
    // The code is generated here, shown once to the manager, and only its digest is kept.
    const employeeId = String(body.employeeId ?? '');
    const store = createPostgresStore(db);
    for (let attempt = 0; attempt < 4; attempt++) {
      const snapshot = await store.read('live');
      const employee = snapshot?.state.employees.find((e) => e.id === employeeId && e.active);
      if (!snapshot || !employee) return reply({ error: 'Salarié introuvable.' }, 404);
      const others = snapshot.state.employees.filter((e) => e.id !== employeeId);
      const taken = new Set(others.map((e) => e.pinIndex).filter(Boolean));
      const legacy = others.filter((e) => e.active && !e.pinIndex && e.pinHash);
      const pin = await generatePin(async (candidate) => {
        if (taken.has(await pinIndex(candidate))) return true;
        for (const e of legacy) if (await verifyLegacyPin(candidate, e)) return true;
        return false;
      });
      const assign = {
        type: 'employee.pin.assign' as const,
        id: employeeId,
        pinIndex: await pinIndex(pin),
      };
      let next;
      try {
        next = await applyAction(snapshot.state, assign, new Date(), actor);
      } catch (e) {
        if (e instanceof ValidationError) return reply({ error: e.message }, 400);
        throw e;
      }
      const saved = await store.update('live', snapshot.revision, next, snapshot.state, assign, async (c) => {
        await closeEmployeeSessions(c, employeeId);
        await journal(c, {
          outcome: 'pin_reset',
          source: 'admin',
          employeeId,
          actor,
        });
      });
      if (saved)
        return reply({
          pin,
          state: publicState(next),
          revision: snapshot.revision + 1,
        });
    }
    return reply({ error: 'Modification simultanée. Réessayez.' }, 409);
  }

  if (action === 'employee-delete') {
    // Everything goes in one transaction: the employee, their shifts, photos and open sessions.
    const id = String(body.employeeId ?? '');
    const remove = {
      type: 'employee.delete' as const,
      id,
      confirmation: String(body.confirmation ?? ''),
    };
    const store = createPostgresStore(db);
    for (let attempt = 0; attempt < 4; attempt++) {
      const snapshot = await store.read('live');
      if (!snapshot?.state.employees.some((e) => e.id === id))
        return reply({ error: 'Salarié introuvable.' }, 404);
      let next;
      try {
        next = await applyAction(snapshot.state, remove, new Date(), actor);
      } catch (e) {
        if (e instanceof ValidationError) return reply({ error: e.message }, 400);
        throw e;
      }
      const saved = await store.update('live', snapshot.revision, next, snapshot.state, remove, async (c) => {
        await closeEmployeeSessions(c, id);
        await c.query("DELETE FROM photos WHERE kind='clock' AND employee_id=$1", [id]);
        await journal(c, { outcome: 'employee_deleted', source: 'admin', employeeId: id, actor });
      });
      if (saved) return reply({ state: publicState(next), revision: snapshot.revision + 1 });
    }
    return reply({ error: 'Modification simultanée. Réessayez.' }, 409);
  }

  if (action === 'stock-photo') {
    // photo: null removes the picture.
    const photo = body.photo === null ? null : parsePhoto(body.photo);
    if (body.photo !== null && !photo) return reply({ error: 'Photo illisible.' }, 400);
    try {
      await saveStockPhoto(db, String(body.itemId ?? ''), photo, actor);
    } catch (e) {
      if (e instanceof ValidationError) return reply({ error: e.message }, 409);
      throw e;
    }
    const snapshot = await createPostgresStore(db).read('live');
    return reply({ state: publicState(snapshot!.state), revision: snapshot!.revision });
  }

  if (action === 'terminal') {
    const id = String(body.id ?? '');
    if (!uuid.test(id)) return reply({ error: 'Terminal introuvable.' }, 404);
    const op = body.op;
    const r = await db.query('SELECT * FROM terminals WHERE id=$1', [id]);
    const t = r.rows[0];
    if (!t) return reply({ error: 'Terminal introuvable.' }, 404);
    if (op === 'rename') {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (name.length < 2 || name.length > 40)
        return reply({ error: 'Le nom doit contenir de 2 à 40 caractères.' }, 400);
      await db.query('UPDATE terminals SET name=$2 WHERE id=$1', [id, name]);
      return reply({ success: true });
    }
    if (op === 'revoke') {
      if (t.status === 'revoked') return reply({ success: true });
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `UPDATE terminals SET status='revoked', revoked_at=now(), revoked_by=$2, revoke_reason='Révoqué par le responsable'
           WHERE id=$1`,
          [id, actor],
        );
        await client.query(
          'UPDATE staff_sessions SET closed_at=now() WHERE terminal_id=$1 AND closed_at IS NULL',
          [id],
        );
        // The device is signed out too: it needs a new code from the restaurant's mailbox.
        await client.query(
          'UPDATE device_sessions SET revoked_at=now() WHERE id=$1 AND revoked_at IS NULL',
          [t.device_id],
        );
        await journal(client, { outcome: 'terminal_revoked', source: 'admin', terminalId: id, actor });
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
      return reply({ success: true });
    }
    return reply({ error: 'Opération inconnue.' }, 400);
  }
  return reply({ error: 'Ressource inconnue.' }, 404);
}
