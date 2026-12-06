import type { Pool, PoolClient } from 'pg';
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Authenticated } from './auth/principal';
import { createPostgresStore } from './postgres';
import { applyAction, hasPin, verifyLegacyPin, ValidationError } from './engine';
import { CLOCK_EVENTS, ClockEvent, Employee, State, shiftMs, today, addDays } from './model';
import { isSameOrigin } from './origin';
import { pinIndex, pinLength } from './pin';
import {
  checkSignedRequest,
  clientIp,
  ipAllowed,
  publicKeyOnly,
  thumbprint,
  validPublicKey,
  type TerminalKey,
} from './terminal-signature';

export const STAFF_SESSION_SECONDS = 90;
const STAFF_SESSION_MAX_SECONDS = 300;
const PAIRING_MINUTES = 15;
export const TERMINAL_DAYS = () => {
  const n = Number(process.env.TERMINAL_VALIDITY_DAYS || 180);
  return Number.isInteger(n) && n >= 1 && n <= 400 ? n : 180;
};
type Db = Pool | PoolClient;
const reply = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const sameHash = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// ---------------------------------------------------------------- journal
export type JournalEntry = {
  outcome: string;
  source?: 'terminal' | 'admin' | 'system';
  event?: string;
  employeeId?: string;
  terminalId?: string;
  deviceId?: string;
  requestId?: string;
  actor?: string;
  detail?: string;
};
/** Append-only trace of every attempt. The personal code is never part of it. */
export async function journal(db: Db, e: JournalEntry) {
  await db.query(
    `INSERT INTO clock_journal(id,outcome,source,event,employee_id,terminal_id,device_id,request_id,actor,detail)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      randomUUID(),
      e.outcome,
      e.source ?? 'terminal',
      e.event ?? null,
      e.employeeId ?? null,
      e.terminalId ?? null,
      e.deviceId ?? null,
      e.requestId ?? null,
      e.actor ?? null,
      e.detail?.slice(0, 300) ?? null,
    ],
  );
}

// ---------------------------------------------------------------- brute-force guard
type GuardPolicy = { key: string; threshold: number; baseSeconds: number; maxSeconds: number };
export const terminalGuard = (terminalId: string): GuardPolicy => ({
  key: 'terminal:' + terminalId,
  threshold: 5,
  baseSeconds: 60,
  maxSeconds: 1800,
});
export const restaurantGuard: GuardPolicy = {
  key: 'restaurant',
  threshold: 25,
  baseSeconds: 300,
  maxSeconds: 1800,
};
/** Seconds before a new attempt is allowed (0 when free). */
export async function guardWait(db: Db, policies: GuardPolicy[]) {
  const r = await db.query(
    `SELECT COALESCE(MAX(EXTRACT(EPOCH FROM locked_until - now())),0) AS wait
     FROM pin_guard WHERE key = ANY($1::text[]) AND locked_until > now()`,
    [policies.map((p) => p.key)],
  );
  return Math.ceil(Number(r.rows[0]?.wait ?? 0));
}
/** Failures are counted over a rolling hour and lock progressively (1, 2, 4… min up to 30). */
export async function guardFail(db: Db, policy: GuardPolicy) {
  const r = await db.query(
    `INSERT INTO pin_guard(key,failures,window_started_at) VALUES ($1,1,now())
     ON CONFLICT(key) DO UPDATE SET
       failures = CASE WHEN pin_guard.window_started_at < now() - interval '1 hour' THEN 1 ELSE pin_guard.failures + 1 END,
       window_started_at = CASE WHEN pin_guard.window_started_at < now() - interval '1 hour' THEN now() ELSE pin_guard.window_started_at END
     RETURNING failures`,
    [policy.key],
  );
  const failures = Number(r.rows[0].failures);
  if (failures < policy.threshold) return { failures, lockedSeconds: 0 };
  const seconds = Math.min(
    policy.maxSeconds,
    policy.baseSeconds * 2 ** Math.min(10, failures - policy.threshold),
  );
  await db.query(
    "UPDATE pin_guard SET locked_until = now() + ($2::int * interval '1 second') WHERE key=$1",
    [policy.key, seconds],
  );
  return { failures, lockedSeconds: seconds };
}

// ---------------------------------------------------------------- terminals
export type TerminalRow = {
  id: string;
  device_id: string;
  name: string;
  public_key: TerminalKey;
  status: 'pending' | 'active' | 'revoked';
  expires_at: Date | null;
  pairing_expires_at: Date | null;
  last_seen_at: Date | null;
};
export async function latestTerminal(db: Db, deviceId: string): Promise<TerminalRow | null> {
  const r = await db.query(
    `SELECT id,device_id,name,public_key,status,expires_at,pairing_expires_at,last_seen_at
     FROM terminals WHERE device_id=$1 ORDER BY requested_at DESC LIMIT 1`,
    [deviceId],
  );
  return r.rows[0] ?? null;
}
export function terminalState(t: TerminalRow | null, now = Date.now()) {
  if (!t) return 'none' as const;
  if (t.status === 'revoked') return 'revoked' as const;
  if (t.status === 'pending') return 'pending' as const;
  if (!t.expires_at || t.expires_at.getTime() <= now) return 'expired' as const;
  return 'active' as const;
}
const terminalMessages = {
  none: 'Ce terminal n’est pas encore autorisé par le responsable.',
  pending: 'Autorisation en attente de validation par le responsable.',
  expired: 'L’autorisation de ce terminal a expiré. Demandez son renouvellement au responsable.',
  revoked: 'Ce terminal a été révoqué. Seul le responsable peut autoriser un nouveau terminal.',
};

/**
 * Common gate of every staff action: an approved, unexpired terminal bound to this device,
 * the optional network rule, then a valid signature made with the terminal's private key.
 */
async function terminalGate(
  db: Pool,
  principal: Authenticated,
  request: Request,
  raw: string,
  event?: string,
): Promise<{ terminal: TerminalRow; requestId: string } | Response> {
  const terminal = await latestTerminal(db, principal.deviceId);
  const state = terminalState(terminal);
  if (state !== 'active') {
    await journal(db, {
      outcome: 'terminal_denied',
      deviceId: principal.deviceId,
      terminalId: terminal?.id,
      event,
      detail: state,
    });
    return reply(
      { code: 'TERMINAL_NOT_AUTHORIZED', status: state, error: terminalMessages[state] },
      403,
    );
  }
  if (!ipAllowed(clientIp(request))) {
    await journal(db, {
      outcome: 'network_denied',
      terminalId: terminal!.id,
      deviceId: principal.deviceId,
      event,
    });
    return reply(
      {
        code: 'NETWORK_NOT_ALLOWED',
        error: 'Le pointage n’est possible que depuis le réseau du restaurant.',
      },
      403,
    );
  }
  const signed = await checkSignedRequest(request, raw, terminal!.public_key);
  if (!signed.ok) {
    await journal(db, {
      outcome: 'signature_invalid',
      terminalId: terminal!.id,
      deviceId: principal.deviceId,
      event,
      detail: signed.reason,
    });
    return reply(
      {
        code: 'SIGNATURE_INVALID',
        error:
          signed.reason === 'expired'
            ? 'Requête expirée. Vérifiez la connexion puis réessayez.'
            : 'Ce terminal n’a pas pu être vérifié. Le responsable doit l’autoriser à nouveau.',
      },
      401,
    );
  }
  await db.query(
    "UPDATE terminals SET last_seen_at=now() WHERE id=$1 AND (last_seen_at IS NULL OR last_seen_at < now() - interval '30 seconds')",
    [terminal!.id],
  );
  if (Math.random() < 0.02)
    await db.query("DELETE FROM terminal_requests WHERE created_at < now() - interval '2 days'");
  return { terminal: terminal!, requestId: signed.requestId };
}
async function claimRequest(db: Db, terminalId: string, requestId: string) {
  const r = await db.query(
    'INSERT INTO terminal_requests(terminal_id,request_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING 1',
    [terminalId, requestId],
  );
  return !!r.rowCount;
}

// ---------------------------------------------------------------- individual sessions
type StaffSession = { id: string; employee_id: string; pin_set_at: string | null };
async function openSession(db: Db, terminalId: string, employee: Employee) {
  const id = randomUUID();
  const token = id + '.' + randomBytes(32).toString('base64url');
  // One person at a time on a terminal: a new identification closes the previous one.
  await db.query(
    'UPDATE staff_sessions SET closed_at=now() WHERE terminal_id=$1 AND closed_at IS NULL',
    [terminalId],
  );
  await db.query(
    `INSERT INTO staff_sessions(id,secret_hash,terminal_id,employee_id,pin_set_at,expires_at)
     VALUES ($1,$2,$3,$4,$5, now() + ($6::int * interval '1 second'))`,
    [
      id,
      sha256(token.split('.')[1]),
      terminalId,
      employee.id,
      employee.pinSetAt ?? null,
      STAFF_SESSION_SECONDS,
    ],
  );
  return token;
}
async function readSession(db: Db, token: unknown, terminalId: string) {
  if (typeof token !== 'string' || !/^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const [id, secret] = token.split('.');
  const r = await db.query(
    `SELECT id,secret_hash,employee_id,pin_set_at FROM staff_sessions
     WHERE id=$1 AND terminal_id=$2 AND closed_at IS NULL AND expires_at > now()`,
    [id, terminalId],
  );
  const row = r.rows[0];
  if (!row || !sameHash(row.secret_hash, sha256(secret))) return null;
  return row as StaffSession;
}
export async function closeEmployeeSessions(db: Db, employeeId: string) {
  await db.query(
    'UPDATE staff_sessions SET closed_at=now() WHERE employee_id=$1 AND closed_at IS NULL',
    [employeeId],
  );
}
/** The session stays valid only while the employee keeps the same code and access. */
function sessionStillValid(s: State, session: StaffSession) {
  const e = s.employees.find((e) => e.id === session.employee_id);
  return e &&
    e.active &&
    !e.clockDisabled &&
    hasPin(e) &&
    (e.pinSetAt ?? null) === (session.pin_set_at ?? null)
    ? e
    : null;
}

// ---------------------------------------------------------------- identification
export async function findEmployeeByPin(s: State, pin: string) {
  const index = await pinIndex(pin);
  const direct = s.employees.filter((e) => e.pinIndex === index);
  if (direct.length > 1) return { ambiguous: true as const };
  if (direct.length === 1) return { employee: direct[0] };
  // Codes created before the server secret stay valid until the manager renews them.
  const legacy: Employee[] = [];
  for (const e of s.employees)
    if (e.active && !e.pinIndex && e.pinHash && (await verifyLegacyPin(pin, e))) legacy.push(e);
  if (legacy.length > 1) return { ambiguous: true as const };
  return legacy.length ? { employee: legacy[0] } : null;
}
const firstName = (name: string) => name.trim().split(/\s+/)[0];
const ACTIONS: Record<'off' | 'working' | 'paused', ClockEvent[]> = {
  off: ['in'],
  working: ['pause', 'out'],
  paused: ['resume', 'out'],
};
/** Only what the terminal needs to display: no cost, no other employee. */
export function staffView(s: State, e: Employee, now = Date.now()) {
  const shift = s.shifts.find((x) => x.employeeId === e.id && !x.endedAt);
  const status = !shift ? 'off' : shift.pauseStartedAt ? 'paused' : 'working';
  return {
    employee: { firstName: firstName(e.name), role: e.role },
    status,
    startedAt: shift?.startedAt ?? null,
    pauseStartedAt: shift?.pauseStartedAt ?? null,
    workedMs: shift ? shiftMs(shift, now) : 0,
    actions: ACTIONS[status],
    serverTime: new Date(now).toISOString(),
  };
}
const LABELS: Record<ClockEvent, string> = {
  in: 'Service commencé',
  pause: 'Pause commencée',
  resume: 'Service repris',
  out: 'Service terminé',
};

// ---------------------------------------------------------------- handler
class ReplayError extends Error {}
class SessionClosedError extends Error {}
export async function staffHandler(
  request: Request,
  action: string,
  db: Pool,
  principal: Authenticated | null,
): Promise<Response> {
  if (!principal)
    return reply(
      { code: 'SIGN_IN_REQUIRED', error: 'Connectez ce terminal au compte du restaurant.' },
      401,
    );
  if (principal.role !== 'staff')
    return reply(
      { code: 'STAFF_ONLY', error: 'Cet espace est réservé au terminal de pointage.' },
      403,
    );
  const store = createPostgresStore(db);
  if (request.method === 'GET' && action === 'terminal') {
    const t = await latestTerminal(db, principal.deviceId);
    const state = terminalState(t);
    return reply({
      status: state,
      name: t?.name ?? null,
      expiresAt: state === 'active' ? t!.expires_at : null,
      pairingExpiresAt: state === 'pending' ? t!.pairing_expires_at : null,
      pinLength: pinLength(),
      serverTime: new Date().toISOString(),
      message: state === 'active' ? null : terminalMessages[state],
    });
  }
  if (request.method !== 'POST') return reply({ error: 'Méthode interdite.' }, 405);
  if (!isSameOrigin(request)) return reply({ error: 'Origine refusée.' }, 403);
  if (!request.headers.get('content-type')?.includes('application/json'))
    return reply({ error: 'Format JSON requis.' }, 415);
  const raw = await request.text();
  if (raw.length > 4000) return reply({ error: 'Envoi trop volumineux.' }, 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw);
    if (!body || typeof body !== 'object') throw new Error();
  } catch {
    return reply({ error: 'Requête JSON invalide.' }, 400);
  }

  if (action === 'terminal') {
    // Pairing request: proves possession of the new key by signing with it.
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name.length < 2 || name.length > 40)
      return reply({ error: 'Donnez un nom au terminal (2 à 40 caractères).' }, 400);
    if (!validPublicKey(body.publicKey)) return reply({ error: 'Clé du terminal invalide.' }, 400);
    const key = publicKeyOnly(body.publicKey);
    const signed = await checkSignedRequest(request, raw, key);
    if (!signed.ok) return reply({ code: 'SIGNATURE_INVALID', error: 'Signature invalide.' }, 401);
    const current = await latestTerminal(db, principal.deviceId);
    if (terminalState(current) === 'active')
      return reply({ error: 'Ce terminal est déjà autorisé.' }, 409);
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const id = randomUUID();
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE terminals SET status='revoked', revoked_at=now(), revoke_reason='Nouvelle demande du terminal'
         WHERE device_id=$1 AND status<>'revoked'`,
        [principal.deviceId],
      );
      await client.query(
        `INSERT INTO terminals(id,device_id,name,public_key,key_thumbprint,status,pairing_code_hash,pairing_expires_at)
         VALUES ($1,$2,$3,$4,$5,'pending',$6, now() + ($7::int * interval '1 minute'))`,
        [
          id,
          principal.deviceId,
          name,
          JSON.stringify(key),
          await thumbprint(key),
          sha256(id + ':' + code),
          PAIRING_MINUTES,
        ],
      );
      await journal(client, {
        outcome: 'terminal_requested',
        terminalId: id,
        deviceId: principal.deviceId,
        detail: name,
      });
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    return reply({
      status: 'pending',
      pairingCode: code,
      pairingExpiresAt: new Date(Date.now() + PAIRING_MINUTES * 60000).toISOString(),
    });
  }

  if (!['identify', 'clock', 'hours', 'end'].includes(action))
    return reply({ error: 'Action inconnue.' }, 404);
  const event = action === 'clock' ? String(body.event) : undefined;
  const gate = await terminalGate(db, principal, request, raw, event);
  if (gate instanceof Response) return gate;
  const { terminal, requestId } = gate;

  if (action === 'identify') {
    if (!(await claimRequest(db, terminal.id, requestId)))
      return reply({ code: 'REPLAY', error: 'Requête déjà traitée.' }, 409);
    const policies = [terminalGuard(terminal.id), restaurantGuard];
    const wait = await guardWait(db, policies);
    if (wait > 0) {
      await journal(db, { outcome: 'locked', terminalId: terminal.id, requestId });
      return reply(
        {
          code: 'TOO_MANY_ATTEMPTS',
          retryAfter: wait,
          error: `Trop de codes incorrects. Réessayez dans ${Math.ceil(wait / 60)} min.`,
        },
        429,
      );
    }
    const pin = body.pin;
    const snapshot = await store.read('live');
    const match =
      typeof pin === 'string' && /^\d{4,8}$/.test(pin) && snapshot
        ? await findEmployeeByPin(snapshot.state, pin)
        : null;
    if (!match) {
      const t = await guardFail(db, policies[0]);
      const g = await guardFail(db, policies[1]);
      await journal(db, {
        outcome: 'pin_invalid',
        terminalId: terminal.id,
        requestId,
        detail: `échec ${t.failures} sur ce terminal`,
      });
      if (g.lockedSeconds && g.failures === restaurantGuard.threshold)
        await journal(db, {
          outcome: 'bruteforce_suspected',
          source: 'system',
          terminalId: terminal.id,
          detail: `${g.failures} codes incorrects en une heure`,
        });
      return reply(
        t.lockedSeconds || g.lockedSeconds
          ? {
              code: 'TOO_MANY_ATTEMPTS',
              retryAfter: Math.max(t.lockedSeconds, g.lockedSeconds),
              error: `Trop de codes incorrects. Réessayez dans ${Math.ceil(Math.max(t.lockedSeconds, g.lockedSeconds) / 60)} min.`,
            }
          : { code: 'PIN_INVALID', error: 'Code incorrect.' },
        t.lockedSeconds || g.lockedSeconds ? 429 : 401,
      );
    }
    if ('ambiguous' in match) {
      await journal(db, { outcome: 'pin_ambiguous', terminalId: terminal.id, requestId });
      return reply(
        {
          code: 'PIN_RENEWAL_REQUIRED',
          error: 'Ce code doit être renouvelé. Demandez un nouveau code au responsable.',
        },
        409,
      );
    }
    const employee = match.employee;
    if (!employee.active || employee.clockDisabled) {
      await journal(db, {
        outcome: 'access_disabled',
        terminalId: terminal.id,
        employeeId: employee.id,
        requestId,
      });
      return reply(
        { code: 'ACCESS_DISABLED', error: 'Le pointage est suspendu. Contactez le responsable.' },
        403,
      );
    }
    const session = await openSession(db, terminal.id, employee);
    await journal(db, {
      outcome: 'identified',
      terminalId: terminal.id,
      employeeId: employee.id,
      requestId,
    });
    return reply({
      session,
      expiresIn: STAFF_SESSION_SECONDS,
      legacyPin: !employee.pinIndex,
      ...staffView(snapshot!.state, employee),
    });
  }

  if (action === 'end') {
    const session = await readSession(db, body.session, terminal.id);
    if (session)
      await db.query('UPDATE staff_sessions SET closed_at=now() WHERE id=$1', [session.id]);
    return reply({ success: true });
  }

  if (action === 'hours') {
    if (!(await claimRequest(db, terminal.id, requestId)))
      return reply({ code: 'REPLAY', error: 'Requête déjà traitée.' }, 409);
    const session = await readSession(db, body.session, terminal.id);
    const snapshot = session ? await store.read('live') : null;
    const employee = session && snapshot ? sessionStillValid(snapshot.state, session) : null;
    if (!session || !employee)
      return reply(
        { code: 'SESSION_EXPIRED', error: 'Session terminée. Saisissez de nouveau votre code.' },
        401,
      );
    await db.query(
      `UPDATE staff_sessions SET expires_at = LEAST(created_at + ($2::int * interval '1 second'), now() + interval '60 seconds') WHERE id=$1`,
      [session.id, STAFF_SESSION_MAX_SECONDS],
    );
    return reply(ownHours(snapshot!.state, employee));
  }

  // action === 'clock'
  if (!CLOCK_EVENTS.includes(event as ClockEvent))
    return reply({ error: 'Action de pointage invalide.' }, 400);
  // An identical retry (same signed request id) receives the original answer: never a second event.
  const previous = await db.query(
    'SELECT response FROM terminal_requests WHERE terminal_id=$1 AND request_id=$2',
    [terminal.id, requestId],
  );
  if (previous.rowCount)
    return previous.rows[0].response
      ? reply(previous.rows[0].response)
      : reply({ code: 'REPLAY', error: 'Requête déjà traitée.' }, 409);
  const session = await readSession(db, body.session, terminal.id);
  if (!session) {
    await journal(db, { outcome: 'session_invalid', terminalId: terminal.id, event, requestId });
    return reply(
      { code: 'SESSION_EXPIRED', error: 'Session terminée. Saisissez de nouveau votre code.' },
      401,
    );
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    const snapshot = await store.read('live');
    if (!snapshot) throw new Error('État indisponible');
    const employee = sessionStillValid(snapshot.state, session);
    if (!employee) {
      await closeEmployeeSessions(db, session.employee_id);
      await journal(db, {
        outcome: 'access_revoked',
        terminalId: terminal.id,
        employeeId: session.employee_id,
        event,
        requestId,
      });
      return reply(
        { code: 'ACCESS_DISABLED', error: 'Le pointage est suspendu. Contactez le responsable.' },
        403,
      );
    }
    const clockAction = {
      type: 'clock.terminal' as const,
      employeeId: employee.id, // from the session, never from the request
      event: event as ClockEvent,
      terminalId: terminal.id,
      requestId,
    };
    let next: State;
    try {
      next = await applyAction(snapshot.state, clockAction, new Date(), 'Terminal ' + terminal.name);
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e;
      await journal(db, {
        outcome: 'refused',
        terminalId: terminal.id,
        employeeId: employee.id,
        event,
        requestId,
        detail: e.message,
      });
      return reply({ code: 'CLOCK_REFUSED', error: e.message }, 409);
    }
    next.requestIds = [...snapshot.state.requestIds.slice(-199), requestId];
    const at = next.audit[0].at;
    const response = {
      event,
      at,
      label: LABELS[event as ClockEvent],
      employee: { firstName: firstName(employee.name) },
    };
    try {
      const saved = await store.update('live', snapshot.revision, next, clockAction, async (c) => {
        const claimed = await c.query(
          'INSERT INTO terminal_requests(terminal_id,request_id,response) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING 1',
          [terminal.id, requestId, JSON.stringify(response)],
        );
        if (!claimed.rowCount) throw new ReplayError();
        const closed = await c.query(
          'UPDATE staff_sessions SET closed_at=now() WHERE id=$1 AND closed_at IS NULL AND expires_at > now() RETURNING 1',
          [session.id],
        );
        if (!closed.rowCount) throw new SessionClosedError();
        await journal(c, {
          outcome: 'ok',
          terminalId: terminal.id,
          employeeId: employee.id,
          event,
          requestId,
        });
      });
      if (saved) return reply(response);
    } catch (e) {
      if (e instanceof ReplayError) {
        const stored = await db.query(
          'SELECT response FROM terminal_requests WHERE terminal_id=$1 AND request_id=$2',
          [terminal.id, requestId],
        );
        return stored.rows[0]?.response
          ? reply(stored.rows[0].response)
          : reply({ code: 'REPLAY', error: 'Requête déjà traitée.' }, 409);
      }
      if (e instanceof SessionClosedError)
        return reply(
          { code: 'SESSION_EXPIRED', error: 'Session terminée. Saisissez de nouveau votre code.' },
          401,
        );
      throw e;
    }
    // Another device wrote at the same time: read again and re-validate the event.
  }
  return reply({ error: 'Pointage simultané détecté. Réessayez.' }, 409);
}

/** The employee's own hours over the last 31 days: no cost, no colleague. */
export function ownHours(s: State, e: Employee, now = Date.now()) {
  const day = today(new Date(now));
  const weekday = (new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7;
  const weekStart = addDays(day, -weekday);
  const monthStart = day.slice(0, 7) + '-01';
  const since = addDays(day, -31);
  const mine = s.shifts
    .filter((x) => x.employeeId === e.id && today(new Date(x.startedAt)) >= since)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const sum = (from: string) =>
    mine
      .filter((x) => today(new Date(x.startedAt)) >= from)
      .reduce((a, x) => a + shiftMs(x, now), 0);
  return {
    employee: { firstName: firstName(e.name) },
    totals: { todayMs: sum(day), weekMs: sum(weekStart), monthMs: sum(monthStart) },
    shifts: mine.slice(0, 40).map((x) => ({
      id: x.id,
      date: today(new Date(x.startedAt)),
      startedAt: x.startedAt,
      endedAt: x.endedAt ?? null,
      pauseMinutes: Math.floor(
        (x.pauseMs + (x.pauseStartedAt ? now - Date.parse(x.pauseStartedAt) : 0)) / 60000,
      ),
      workedMs: shiftMs(x, now),
      corrected: !!x.corrections?.length,
    })),
    serverTime: new Date(now).toISOString(),
  };
}
