import type { Pool, PoolClient } from 'pg';
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { Authenticated } from './auth/principal';
import { createPostgresStore } from './postgres';
import { applyAction, hasPin, verifyLegacyPin, ValidationError } from './engine';
import {
  Action,
  CLOCK_EVENTS,
  ClockEvent,
  Employee,
  Snapshot,
  State,
  TemperatureValues,
  addDays,
  shiftMs,
  today,
} from './model';
import { isSameOrigin } from './origin';
import { PIN_LENGTH, pinIndex } from './pin';
import { clientIp, ipAllowed } from './network';
import { insertPhoto, MAX_PHOTO_BODY, parsePhoto, saveStockPhoto } from './photos';
import { enqueueNotice } from './push';
import { stockLevel } from './inventory';

/** Inactivity after which the server forgets the person; the tablet locks itself much sooner. */
export const STAFF_SESSION_SECONDS = 600;
const STAFF_SESSION_MAX_HOURS = 12;
/** In "random" mode, one clock event out of four asks for a picture. */
const RANDOM_PHOTO_ONE_IN = 4;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9-]{16,80}$/;
type Db = Pool | PoolClient;
const reply = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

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
  threshold: 8,
  baseSeconds: 30,
  maxSeconds: 300,
});
export const restaurantGuard: GuardPolicy = {
  key: 'restaurant',
  threshold: 40,
  baseSeconds: 120,
  maxSeconds: 900,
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
/** A colleague who types the right code clears the typing mistakes made on this tablet. */
export async function guardReset(db: Db, policy: GuardPolicy) {
  await db.query('DELETE FROM pin_guard WHERE key=$1', [policy.key]);
}
/** Failures are counted over a rolling hour and lock progressively (30 s, 1 min… up to 5 min). */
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
  name: string;
  status: 'pending' | 'active' | 'revoked';
  revoked_by: string | null;
};
function deviceName(request: Request) {
  const ua = request.headers.get('user-agent') ?? '';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && /Safari/.test(ua) && !/Chrome/.test(ua)))
    return 'iPad';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Téléphone Android' : 'Tablette Android';
  return 'Ordinateur';
}
/**
 * The tablet proves who it is with its HttpOnly device cookie, obtained with the code sent to the
 * restaurant's staff mailbox. That sign-in is the authorization: it is asked once, never expires
 * while the tablet is in use, and ends when the manager revokes the tablet.
 */
export async function ensureTerminal(
  db: Pool,
  principal: Authenticated,
  request: Request,
): Promise<TerminalRow | null> {
  const latest = async () =>
    (
      await db.query(
        `SELECT id,name,status,revoked_by FROM terminals WHERE device_id=$1
         ORDER BY (status <> 'revoked') DESC, (revoked_by IS NOT NULL) DESC, requested_at DESC LIMIT 1`,
        [principal.deviceId],
      )
    ).rows[0] as TerminalRow | undefined;
  const current = await latest();
  if (current?.status === 'active') return current;
  if (current?.status === 'revoked' && current.revoked_by) return null;
  if (current?.status === 'pending')
    // Requests left waiting by the former pairing screen.
    await db.query(
      `UPDATE terminals SET status='active', approved_at=now(), approved_by='Connexion e-mail',
         expires_at=NULL, pairing_code_hash=NULL, pairing_expires_at=NULL WHERE id=$1 AND status='pending'`,
      [current.id],
    );
  else {
    const id = randomUUID();
    const name = deviceName(request);
    const created = await db.query(
      `INSERT INTO terminals(id,device_id,name,status,approved_at,approved_by,last_seen_at)
       VALUES ($1,$2,$3,'active',now(),'Connexion e-mail',now()) ON CONFLICT DO NOTHING RETURNING 1`,
      [id, principal.deviceId, name],
    );
    if (created.rowCount) {
      await journal(db, {
        outcome: 'terminal_connected',
        terminalId: id,
        deviceId: principal.deviceId,
        detail: name,
      });
      await enqueueNotice(
        db,
        `Nouvel appareil de pointage connecté : ${name}. Si ce n’est pas vous, révoquez-le dans Équipe.`,
      );
    }
  }
  const terminal = await latest();
  return terminal?.status === 'active' ? terminal : null;
}

// ---------------------------------------------------------------- individual sessions
type StaffSession = {
  id: string;
  employee_id: string;
  pin_set_at: string | null;
  photo_required: boolean;
};
async function openSession(
  db: Db,
  terminalId: string,
  employee: Employee,
  pinSetAt: string | undefined,
  photoRequired: boolean,
) {
  const id = randomUUID();
  const token = id + '.' + randomBytes(32).toString('base64url');
  // One person at a time on a terminal: a new identification closes the previous one.
  await db.query(
    `WITH closed AS (UPDATE staff_sessions SET closed_at=now() WHERE terminal_id=$3 AND closed_at IS NULL)
     INSERT INTO staff_sessions(id,secret_hash,terminal_id,employee_id,pin_set_at,photo_required,expires_at)
     VALUES ($1,$2,$3,$4,$5,$6, now() + ($7::int * interval '1 second'))`,
    [
      id,
      sha256(token.split('.')[1]),
      terminalId,
      employee.id,
      pinSetAt ?? null,
      photoRequired,
      STAFF_SESSION_SECONDS,
    ],
  );
  return token;
}
/** Reads the session and extends it: it stays open while the person is working on the tablet. */
async function readSession(db: Db, token: unknown, terminalId: string) {
  if (typeof token !== 'string' || !/^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const [id, secret] = token.split('.');
  const r = await db.query(
    `UPDATE staff_sessions SET expires_at = now() + ($3::int * interval '1 second')
     WHERE id=$1 AND terminal_id=$2 AND secret_hash=$4 AND closed_at IS NULL AND expires_at > now()
       AND created_at > now() - ($5::int * interval '1 hour')
     RETURNING id,employee_id,pin_set_at,photo_required`,
    [id, terminalId, STAFF_SESSION_SECONDS, sha256(secret), STAFF_SESSION_MAX_HOURS],
  );
  return (r.rows[0] as StaffSession | undefined) ?? null;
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

/** Stock seen by the team: what is there and where, never a price or a supplier. */
export function staffStock(s: State) {
  return s.stock
    .filter((i) => i.active)
    .map((i) => ({
      id: i.id,
      name: i.name,
      category: i.category,
      zone: i.zone,
      unit: i.unit,
      quantity: i.quantity,
      level: stockLevel(i),
      expiresAt: i.expiresAt ?? null,
      photoId: i.photoId ?? null,
    }));
}
export function staffTemperatures(s: State, now = Date.now()) {
  const day = today(new Date(now));
  return {
    today: day,
    equipment: s.equipment.filter((e) => e.active),
    logs: s.temperatures
      .filter((t) => t.date >= addDays(day, -7))
      .map(({ id, date, at, actor, readings, note }) => ({ id, date, at, actor, readings, note })),
  };
}
const onDuty = (s: State, employeeId: string) =>
  s.shifts.some((x) => x.employeeId === employeeId && !x.endedAt && !x.pauseStartedAt);

// ---------------------------------------------------------------- handler
class ReplayError extends Error {}
class SessionClosedError extends Error {}
const expired = () =>
  reply({ code: 'SESSION_EXPIRED', error: 'Session terminée. Tapez de nouveau votre code.' }, 401);
const suspended = () =>
  reply({ code: 'ACCESS_DISABLED', error: 'Le pointage est suspendu. Contactez le responsable.' }, 403);
const POSTS = [
  'identify',
  'clock',
  'hours',
  'end',
  'stock',
  'stock-photo',
  'temperatures',
  'temperature-save',
];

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
  const isStatus = request.method === 'GET' && action === 'terminal';
  if (!isStatus) {
    if (request.method !== 'POST') return reply({ error: 'Méthode interdite.' }, 405);
    if (!POSTS.includes(action)) return reply({ error: 'Action inconnue.' }, 404);
    if (!isSameOrigin(request)) return reply({ error: 'Origine refusée.' }, 403);
    if (!request.headers.get('content-type')?.includes('application/json'))
      return reply({ error: 'Format JSON requis.' }, 415);
  }
  const terminal = await ensureTerminal(db, principal, request);
  if (!terminal) {
    await journal(db, { outcome: 'terminal_denied', deviceId: principal.deviceId });
    return reply(
      {
        code: 'TERMINAL_REVOKED',
        error: 'Cette tablette a été déconnectée par le responsable.',
      },
      403,
    );
  }
  if (!ipAllowed(clientIp(request))) {
    await journal(db, {
      outcome: 'network_denied',
      terminalId: terminal.id,
      deviceId: principal.deviceId,
    });
    return reply(
      {
        code: 'NETWORK_NOT_ALLOWED',
        error: 'Le pointage n’est possible que depuis le réseau du restaurant.',
      },
      403,
    );
  }
  if (isStatus) {
    await db.query(
      "UPDATE terminals SET last_seen_at=now() WHERE id=$1 AND (last_seen_at IS NULL OR last_seen_at < now() - interval '30 seconds')",
      [terminal.id],
    );
    const settings = await createPostgresStore(db).read('live', []);
    return reply({
      name: terminal.name,
      pinLength: PIN_LENGTH,
      // Lets the tablet start its camera while the code is typed, instead of afterwards.
      clockPhoto: settings?.state.clockPhoto ?? 'off',
      serverTime: new Date().toISOString(),
    });
  }

  const raw = await request.text();
  if (raw.length > (action === 'clock' || action === 'stock-photo' ? MAX_PHOTO_BODY : 12000))
    return reply({ error: 'Envoi trop volumineux.' }, 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw);
    if (!body || typeof body !== 'object') throw new Error();
  } catch {
    return reply({ error: 'Requête JSON invalide.' }, 400);
  }
  const store = createPostgresStore(db);

  if (action === 'identify') return identify(db, terminal, body.pin);

  if (action === 'end') {
    const session = await readSession(db, body.session, terminal.id);
    if (session)
      await db.query('UPDATE staff_sessions SET closed_at=now() WHERE id=$1', [session.id]);
    return reply({ success: true });
  }

  // Every other action writes or reads for one person: a repeated request (same id, e.g. after a
  // network cut) receives the original answer and never acts twice.
  const requestId = request.headers.get('x-bh-request-id') ?? '';
  const writes = action === 'clock' || action === 'temperature-save';
  const stored = async () => {
    const r = await db.query(
      'SELECT response FROM terminal_requests WHERE terminal_id=$1 AND request_id=$2',
      [terminal.id, requestId],
    );
    return r.rows[0]?.response ? reply(r.rows[0].response) : null;
  };
  if (writes) {
    if (!REQUEST_ID_PATTERN.test(requestId)) return reply({ error: 'Requête invalide.' }, 400);
    const previous = await stored();
    if (previous) return previous;
  }
  const event = action === 'clock' ? (body.event as ClockEvent) : undefined;
  if (action === 'clock' && !CLOCK_EVENTS.includes(event as ClockEvent))
    return reply({ error: 'Action de pointage invalide.' }, 400);
  const session = await readSession(db, body.session, terminal.id);
  if (!session) {
    if (action === 'clock')
      await journal(db, { outcome: 'session_invalid', terminalId: terminal.id, event, requestId });
    return expired();
  }

  /** Re-reads the team on every request: a revoked code or access stops at once. */
  const load = async (
    kinds: NonNullable<Parameters<typeof store.read>[1]>,
  ): Promise<{ snapshot: Snapshot; employee: Employee } | Response> => {
    const snapshot = await store.read('live', ['employees', 'shifts', ...kinds]);
    if (!snapshot) throw new Error('État indisponible');
    const employee = sessionStillValid(snapshot.state, session);
    if (employee) return { snapshot, employee };
    await closeEmployeeSessions(db, session.employee_id);
    await journal(db, {
      outcome: 'access_revoked',
      terminalId: terminal.id,
      employeeId: session.employee_id,
      event,
    });
    return suspended();
  };
  /** Applies one action for the identified person, retried when another device wrote meanwhile. */
  const write = async (
    kinds: NonNullable<Parameters<typeof store.read>[1]>,
    build: (snapshot: Snapshot, employee: Employee) => Action | Response,
    answer: (next: State, employee: Employee) => Record<string, unknown>,
    inTransaction?: (c: PoolClient, employee: Employee) => Promise<void>,
  ): Promise<Response> => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const loaded = await load(kinds);
      if (loaded instanceof Response) return loaded;
      const { snapshot, employee } = loaded;
      const act = build(snapshot, employee);
      if (act instanceof Response) return act;
      let next: State;
      try {
        next = await applyAction(snapshot.state, act, new Date(), 'Terminal ' + terminal.name);
      } catch (e) {
        if (!(e instanceof ValidationError)) throw e;
        // The same request may have been saved by a first attempt whose answer was lost.
        const previous = await stored();
        if (previous) return previous;
        if (action === 'clock')
          await journal(db, {
            outcome: 'refused',
            terminalId: terminal.id,
            employeeId: employee.id,
            event,
            requestId,
            detail: e.message,
          });
        return reply({ code: 'REFUSED', error: e.message }, 409);
      }
      const response = answer(next, employee);
      try {
        const saved = await store.update(
          'live',
          snapshot.revision,
          next,
          snapshot.state,
          act,
          async (c) => {
            const claimed = await c.query(
              'INSERT INTO terminal_requests(terminal_id,request_id,response) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING 1',
              [terminal.id, requestId, JSON.stringify(response)],
            );
            if (!claimed.rowCount) throw new ReplayError();
            const open = await c.query(
              `UPDATE staff_sessions SET closed_at = CASE WHEN $2 THEN now() END
               WHERE id=$1 AND closed_at IS NULL RETURNING 1`,
              [session.id, event === 'out'],
            );
            if (!open.rowCount) throw new SessionClosedError();
            if (inTransaction) await inTransaction(c, employee);
          },
        );
        if (saved) return reply(response);
      } catch (e) {
        if (e instanceof ReplayError)
          return (await stored()) ?? reply({ code: 'REPLAY', error: 'Requête déjà traitée.' }, 409);
        if (e instanceof SessionClosedError) return expired();
        throw e;
      }
    }
    return reply({ error: 'Le serveur est très sollicité. Réessayez.' }, 409);
  };

  if (action === 'clock') {
    const photo = body.photo === undefined ? null : parsePhoto(body.photo);
    if (body.photo !== undefined && !photo) return reply({ error: 'Photo illisible.' }, 400);
    // Working time is always recorded, even with a broken camera: the manager sees it was missing.
    const photoMissing = session.photo_required && !photo;
    if (photoMissing && body.noPhoto !== true)
      return reply({ code: 'PHOTO_REQUIRED', error: 'Une photo est demandée pour pointer.' }, 400);
    const keep = session.photo_required && photo;
    const photoId = keep ? randomUUID() : undefined;
    return write(
      [],
      (_, employee) => ({
        type: 'clock.terminal',
        employeeId: employee.id, // from the session, never from the request
        event: event!,
        terminalId: terminal.id,
        requestId,
        ...(photoId ? { photoId } : {}),
        ...(photoMissing ? { photoMissing: true } : {}),
      }),
      (next, employee) => ({
        event,
        at: next.audit[0].at,
        label: LABELS[event!],
        ...staffView(next, employee),
      }),
      async (c, employee) => {
        if (keep && photoId)
          await insertPhoto(c, {
            id: photoId,
            kind: 'clock',
            bytes: photo,
            employeeId: employee.id,
            actor: 'Terminal ' + terminal.name,
          });
        await journal(c, {
          outcome: photoMissing ? 'ok_no_photo' : 'ok',
          terminalId: terminal.id,
          employeeId: employee.id,
          event,
          requestId,
        });
      },
    );
  }

  if (action === 'hours') {
    const loaded = await load([]);
    return loaded instanceof Response
      ? loaded
      : reply(ownHours(loaded.snapshot.state, loaded.employee));
  }

  // Stock and temperatures belong to the service: clocking in comes first.
  const notOnDuty = () =>
    reply(
      { code: 'CLOCK_IN_REQUIRED', error: 'Commencez votre service pour ouvrir cette page.' },
      403,
    );
  if (action === 'temperature-save')
    return write(
      ['temperatures'],
      (snapshot, employee) =>
        onDuty(snapshot.state, employee.id)
          ? {
              type: 'temperature.terminal',
              employeeId: employee.id,
              readings: body.readings as TemperatureValues['readings'],
              note: body.note as string,
            }
          : notOnDuty(),
      (next) => staffTemperatures(next),
    );
  const loaded = await load(
    action === 'temperatures' ? ['temperatures'] : action === 'stock' ? ['stock'] : [],
  );
  if (loaded instanceof Response) return loaded;
  const { snapshot, employee } = loaded;
  if (!onDuty(snapshot.state, employee.id)) return notOnDuty();
  if (action === 'temperatures') return reply(staffTemperatures(snapshot.state));
  if (action === 'stock') return reply({ items: staffStock(snapshot.state) });
  // action === 'stock-photo'
  const photo = parsePhoto(body.photo);
  if (!photo) return reply({ error: 'Photo illisible. Reprenez-la.' }, 400);
  try {
    const saved = await saveStockPhoto(db, String(body.itemId ?? ''), photo, employee.name);
    return reply({ photoId: saved.photoId });
  } catch (e) {
    if (e instanceof ValidationError) return reply({ error: e.message }, 409);
    throw e;
  }
}

async function identify(db: Pool, terminal: TerminalRow, pin: unknown): Promise<Response> {
  const store = createPostgresStore(db);
  const policies = [terminalGuard(terminal.id), restaurantGuard];
  const locked = (seconds: number) =>
    reply(
      {
        code: 'TOO_MANY_ATTEMPTS',
        retryAfter: seconds,
        error: `Trop de codes incorrects. Réessayez dans ${seconds < 90 ? `${seconds} s` : `${Math.ceil(seconds / 60)} min`}.`,
      },
      429,
    );
  const [wait, snapshot] = await Promise.all([
    guardWait(db, policies),
    store.read('live', ['employees', 'shifts']),
  ]);
  if (wait > 0) {
    await journal(db, { outcome: 'locked', terminalId: terminal.id });
    return locked(wait);
  }
  const match =
    typeof pin === 'string' && /^\d{4}$/.test(pin) && snapshot
      ? await findEmployeeByPin(snapshot.state, pin)
      : null;
  if (!match || !snapshot) {
    const [t, g] = await Promise.all([guardFail(db, policies[0]), guardFail(db, policies[1])]);
    await journal(db, {
      outcome: 'pin_invalid',
      terminalId: terminal.id,
      detail: `échec ${t.failures} sur ce terminal`,
    });
    if (g.lockedSeconds && g.failures === restaurantGuard.threshold)
      await journal(db, {
        outcome: 'bruteforce_suspected',
        source: 'system',
        terminalId: terminal.id,
        detail: `${g.failures} codes incorrects en une heure`,
      });
    const seconds = Math.max(t.lockedSeconds, g.lockedSeconds);
    if (seconds) return locked(seconds);
    // Codes had six digits before: say so rather than letting someone think they mistyped.
    const outdated = snapshot?.state.employees.some(
      (e) => e.active && e.pinIndex && e.pinDigits !== PIN_LENGTH,
    );
    return reply(
      {
        code: 'PIN_INVALID',
        error: outdated
          ? 'Code incorrect. Les codes ont maintenant 4 chiffres : demandez le vôtre au responsable.'
          : 'Code incorrect.',
      },
      401,
    );
  }
  if ('ambiguous' in match) {
    await journal(db, { outcome: 'pin_ambiguous', terminalId: terminal.id });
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
    });
    return suspended();
  }
  let pinSetAt = employee.pinSetAt;
  if (!employee.pinIndex) {
    // A four-digit code from the first version: converted once, so the next check is immediate.
    const upgrade = {
      type: 'employee.pin.assign' as const,
      id: employee.id,
      pinIndex: await pinIndex(pin as string),
    };
    const next = await applyAction(snapshot.state, upgrade, new Date(), 'conversion automatique');
    if (await store.update('live', snapshot.revision, next, snapshot.state, upgrade))
      pinSetAt = next.employees.find((e) => e.id === employee.id)!.pinSetAt;
  }
  const mode = snapshot.state.clockPhoto;
  const photoRequired =
    mode === 'always' || (mode === 'random' && randomInt(RANDOM_PHOTO_ONE_IN) === 0);
  const [session] = await Promise.all([
    openSession(db, terminal.id, employee, pinSetAt, photoRequired),
    guardReset(db, policies[0]),
    journal(db, { outcome: 'identified', terminalId: terminal.id, employeeId: employee.id }),
  ]);
  return reply({ session, photoRequired, ...staffView(snapshot.state, employee) });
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
