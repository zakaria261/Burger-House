import type { Pool } from 'pg';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Authenticated } from './auth/principal';
import { createPostgresStore } from './postgres';
import { applyAction, publicState, verifyLegacyPin, ValidationError } from './engine';
import { isSameOrigin } from './origin';
import { generatePin, pinIndex, pinLength } from './pin';
import { closeEmployeeSessions, journal, TERMINAL_DAYS } from './staff';

const reply = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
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
        `SELECT id,name,status,requested_at,approved_at,approved_by,expires_at,last_seen_at,
                revoked_at,revoked_by,revoke_reason,pairing_expires_at,key_thumbprint
         FROM terminals ORDER BY (status='revoked'), requested_at DESC LIMIT 50`,
      );
      return reply({
        terminals: r.rows.map((t) => ({
          id: t.id,
          name: t.name,
          status:
            t.status === 'active' && t.expires_at && new Date(t.expires_at) <= new Date()
              ? 'expired'
              : t.status,
          requestedAt: t.requested_at,
          approvedAt: t.approved_at,
          approvedBy: t.approved_by,
          expiresAt: t.expires_at,
          lastSeenAt: t.last_seen_at,
          revokedAt: t.revoked_at,
          revokedBy: t.revoked_by,
          revokeReason: t.revoke_reason,
          pairingExpiresAt: t.pairing_expires_at,
          fingerprint: String(t.key_thumbprint).slice(0, 8),
        })),
        validityDays: TERMINAL_DAYS(),
        networkRule: !!process.env.TERMINAL_ALLOWED_IPS?.trim(),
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
  if (raw.length > 2000) return reply({ error: 'Envoi trop volumineux.' }, 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw);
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
      const pin = await generatePin(pinLength(), async (candidate) => {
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
      const saved = await store.update('live', snapshot.revision, next, assign, async (c) => {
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

  if (action === 'terminal') {
    const id = String(body.id ?? '');
    if (!uuid.test(id)) return reply({ error: 'Terminal introuvable.' }, 404);
    const op = body.op;
    const r = await db.query('SELECT * FROM terminals WHERE id=$1', [id]);
    const t = r.rows[0];
    if (!t) return reply({ error: 'Terminal introuvable.' }, 404);
    if (op === 'approve') {
      if (t.status !== 'pending') return reply({ error: 'Aucune demande en attente.' }, 409);
      if (!t.pairing_expires_at || new Date(t.pairing_expires_at) <= new Date())
        return reply(
          { error: 'Le code d’appairage a expiré. Générez-en un nouveau sur le terminal.' },
          410,
        );
      const code = String(body.code ?? '').replace(/\s/g, '');
      const expected = Buffer.from(t.pairing_code_hash ?? '');
      const given = Buffer.from(sha256(id + ':' + code));
      if (!/^\d{6}$/.test(code) || expected.length !== given.length || !timingSafeEqual(expected, given)) {
        // Five wrong codes cancel the request: the terminal must ask again.
        const f = await db.query(
          `UPDATE terminals SET pairing_failures = pairing_failures + 1,
             status = CASE WHEN pairing_failures + 1 >= 5 THEN 'revoked' ELSE status END,
             revoked_at = CASE WHEN pairing_failures + 1 >= 5 THEN now() ELSE revoked_at END,
             revoke_reason = CASE WHEN pairing_failures + 1 >= 5 THEN 'Trop de codes d’appairage incorrects' ELSE revoke_reason END
           WHERE id=$1 RETURNING pairing_failures`,
          [id],
        );
        await journal(db, {
          outcome: 'pairing_failed',
          source: 'admin',
          terminalId: id,
          actor,
        });
        return reply(
          {
            error:
              f.rows[0].pairing_failures >= 5
                ? 'Demande annulée après trop d’essais. Recommencez depuis le terminal.'
                : 'Code incorrect. Saisissez le code affiché sur le terminal.',
          },
          400,
        );
      }
      const name =
        typeof body.name === 'string' && body.name.trim().length >= 2
          ? body.name.trim().slice(0, 40)
          : t.name;
      await db.query(
        `UPDATE terminals SET status='active', name=$2, approved_at=now(), approved_by=$3,
           expires_at = now() + ($4::int * interval '1 day'), pairing_code_hash=NULL, pairing_expires_at=NULL
         WHERE id=$1 AND status='pending'`,
        [id, name, actor, TERMINAL_DAYS()],
      );
      await journal(db, { outcome: 'terminal_approved', source: 'admin', terminalId: id, actor });
      return reply({ success: true });
    }
    if (op === 'renew') {
      if (t.status !== 'active') return reply({ error: 'Seul un terminal autorisé se renouvelle.' }, 409);
      await db.query(
        `UPDATE terminals SET expires_at = now() + ($2::int * interval '1 day') WHERE id=$1 AND status='active'`,
        [id, TERMINAL_DAYS()],
      );
      await journal(db, { outcome: 'terminal_renewed', source: 'admin', terminalId: id, actor });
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
        await journal(client, { outcome: 'terminal_revoked', source: 'admin', terminalId: id, actor });
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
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
