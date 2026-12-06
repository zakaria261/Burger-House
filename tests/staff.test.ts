import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { readdirSync, readFileSync } from 'node:fs';
import { createPostgresStore } from '../src/lib/postgres';
import { applyAction, initialState } from '../src/lib/engine';
import { createDevice, DEVICE_COOKIE } from '../src/lib/auth/device';
import { authenticate } from '../src/lib/auth/principal';
import { staffHandler } from '../src/lib/staff';
import { teamHandler } from '../src/lib/team-admin';
import { canonical, sha256Hex, signCanonical } from '../src/lib/terminal-signature';

/**
 * End-to-end security checks against a real, isolated Postgres schema:
 * role separation, terminal approval, signatures, replay, brute force, idempotency.
 */
test(
  'espace salariés : séparation des rôles, terminal autorisé, code personnel et pointage sûr',
  { skip: process.env.BURGER_HOUSE_TEST_DATABASE !== '1' },
  async () => {
    const root = new Pool({ connectionString: process.env.DIRECT_DATABASE_URL, max: 1 });
    const schema = 'test_' + crypto.randomUUID().replaceAll('-', '');
    const envKeys = ['ADMIN_EMAILS', 'STAFF_EMAILS', 'PIN_PEPPER', 'DATABASE_URL', 'TERMINAL_ALLOWED_IPS'];
    const old = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
    let pool: Pool | undefined;
    try {
      await root.query(`CREATE SCHEMA ${schema}`);
      pool = new Pool({
        connectionString: process.env.DIRECT_DATABASE_URL,
        options: `-c search_path=${schema}`,
        max: 4,
      });
      for (const name of readdirSync('migrations/postgres').sort())
        await pool.query(readFileSync('migrations/postgres/' + name, 'utf8'));
      process.env.ADMIN_EMAILS = 'gerant@example.com';
      process.env.STAFF_EMAILS = 'equipe@example.com';
      process.env.PIN_PEPPER = 'p'.repeat(48);
      delete process.env.TERMINAL_ALLOWED_IPS;
      const db = pool;
      const store = createPostgresStore(db);
      let s = await initialState();
      s = await applyAction(s, {
        type: 'employee.add',
        name: 'Sarah Martin',
        role: 'Cuisine',
        hourlyCost: 1800,
      });
      s = await applyAction(s, {
        type: 'employee.add',
        name: 'Karim Benali',
        role: 'Caisse',
        hourlyCost: 1700,
      });
      await store.insert('live', s);
      const [sarah, karim] = s.employees;

      const admin = await createDevice(db, { id: 'a', email: 'gerant@example.com' }, 'admin');
      const staff = await createDevice(db, { id: 's', email: 'equipe@example.com' }, 'staff');
      const cookie = (token: string) => ({ cookie: `${DEVICE_COOKIE}=${token}` });
      const call = async (
        handler: typeof staffHandler,
        token: string | null,
        action: string,
        method = 'GET',
        body?: unknown,
        headers: Record<string, string> = {},
      ) => {
        const request = new Request('https://bh.test/api/x/' + action, {
          method,
          headers: {
            ...(token ? cookie(token) : {}),
            ...(body ? { 'content-type': 'application/json' } : {}),
            ...headers,
          },
          ...(body ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
        });
        const principal = await authenticate(request, db);
        const response = await handler(request, action, db, principal);
        return { status: response.status, data: (await response.json()) as Record<string, any> };
      };
      // Terminal key: non-extractable, like the browser's.
      const keys = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
        'sign',
        'verify',
      ])) as CryptoKeyPair;
      const publicKey = await crypto.subtle.exportKey('jwk', keys.publicKey);
      const signed = async (
        action: string,
        body: unknown,
        options: { requestId?: string; timestamp?: number; key?: CryptoKey; tamper?: boolean } = {},
      ) => {
        const raw = JSON.stringify(body);
        const requestId = options.requestId ?? crypto.randomUUID();
        const timestamp = String(options.timestamp ?? Date.now());
        const signature = await signCanonical(
          options.key ?? keys.privateKey,
          canonical('POST', '/api/x/' + action, timestamp, requestId, await sha256Hex(raw)),
        );
        return call(
          staffHandler,
          staff.token,
          action,
          'POST',
          options.tamper ? JSON.stringify({ ...(body as object), event: 'out' }) : raw,
          {
            'x-bh-timestamp': timestamp,
            'x-bh-request-id': requestId,
            'x-bh-signature': signature,
          },
        );
      };

      // 1. Role separation, enforced by the server.
      assert.equal((await call(teamHandler, staff.token, 'terminals')).status, 403);
      assert.equal((await call(teamHandler, null, 'terminals')).status, 401);
      assert.equal((await call(staffHandler, admin.token, 'terminal')).status, 403);
      assert.equal(
        (await call(teamHandler, staff.token, 'pin', 'POST', { employeeId: sarah.id })).status,
        403,
      );
      // Removing the address from STAFF_EMAILS revokes the shared account at once.
      process.env.STAFF_EMAILS = '';
      assert.equal((await call(staffHandler, staff.token, 'terminal')).status, 401);
      process.env.STAFF_EMAILS = 'equipe@example.com';

      // 2. Codes are generated by the server and shown once.
      const pinSarah = (await call(teamHandler, admin.token, 'pin', 'POST', { employeeId: sarah.id }))
        .data;
      assert.match(pinSarah.pin, /^\d{6}$/);
      assert.equal(JSON.stringify(pinSarah.state).includes('hmac1:'), false);
      assert.equal(pinSarah.state.employees[0].pinStatus, 'active');
      const pinKarim = (await call(teamHandler, admin.token, 'pin', 'POST', { employeeId: karim.id }))
        .data.pin as string;
      assert.notEqual(pinKarim, pinSarah.pin);
      const stored = await db.query('SELECT data FROM app_records WHERE kind=$1', ['employees']);
      assert.equal(JSON.stringify(stored.rows).includes(pinSarah.pin), false);
      assert.ok(JSON.stringify(stored.rows).includes('hmac1:'));

      // 3. A device that is not an approved terminal cannot clock in, even with a valid code.
      assert.equal((await call(staffHandler, staff.token, 'terminal')).data.status, 'none');
      let r = await signed('identify', { pin: pinSarah.pin });
      assert.equal(r.status, 403);
      assert.equal(r.data.code, 'TERMINAL_NOT_AUTHORIZED');
      // Pairing request, then approval by the manager with the code shown on the terminal.
      r = await signed('terminal', { name: 'Tablette comptoir', publicKey });
      assert.equal(r.status, 200);
      const pairingCode = r.data.pairingCode as string;
      const terminalId = (await call(teamHandler, admin.token, 'terminals')).data.terminals[0].id;
      assert.equal((await signed('identify', { pin: pinSarah.pin })).status, 403);
      const wrong = pairingCode === '000000' ? '111111' : '000000';
      assert.equal(
        (await call(teamHandler, admin.token, 'terminal', 'POST', { op: 'approve', id: terminalId, code: wrong }))
          .status,
        400,
      );
      assert.equal(
        (
          await call(teamHandler, admin.token, 'terminal', 'POST', {
            op: 'approve',
            id: terminalId,
            code: pairingCode,
          })
        ).status,
        200,
      );
      assert.equal((await call(staffHandler, staff.token, 'terminal')).data.status, 'active');

      // 4. Signatures: another key, a modified body or an old timestamp are refused.
      const thief = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
        'sign',
        'verify',
      ])) as CryptoKeyPair;
      assert.equal((await signed('identify', { pin: pinSarah.pin }, { key: thief.privateKey })).status, 401);
      assert.equal(
        (await signed('identify', { pin: pinSarah.pin }, { timestamp: Date.now() - 10 * 60000 })).status,
        401,
      );
      assert.equal((await signed('identify', { pin: pinSarah.pin }, { tamper: true })).status, 401);
      // Unsigned request with the right cookie: refused.
      assert.equal(
        (await call(staffHandler, staff.token, 'identify', 'POST', { pin: pinSarah.pin })).status,
        401,
      );

      // 5. A valid code identifies the right employee, and only what the terminal needs is sent.
      r = await signed('identify', { pin: pinSarah.pin });
      assert.equal(r.status, 200);
      assert.equal(r.data.employee.firstName, 'Sarah');
      assert.deepEqual(r.data.actions, ['in']);
      assert.equal(JSON.stringify(r.data).includes('1800'), false);
      assert.equal(JSON.stringify(r.data).includes('Karim'), false);
      // Replaying the same signed identification is refused.
      const replayId = crypto.randomUUID();
      assert.equal((await signed('identify', { pin: pinKarim }, { requestId: replayId })).status, 200);
      assert.equal((await signed('identify', { pin: pinKarim }, { requestId: replayId })).status, 409);
      r = await signed('identify', { pin: pinSarah.pin });
      const session = r.data.session as string;

      // 6. The employee cannot be chosen by the request: identity comes from the session.
      const clockId = crypto.randomUUID();
      r = await signed('clock', { session, event: 'in', employeeId: karim.id }, { requestId: clockId });
      assert.equal(r.status, 200);
      assert.equal(r.data.label, 'Service commencé');
      let state = (await store.read('live'))!.state;
      assert.equal(state.shifts.length, 1);
      assert.equal(state.shifts[0].employeeId, sarah.id);
      assert.equal(state.shifts[0].log?.[0].source, 'terminal');
      assert.equal(state.shifts[0].log?.[0].terminalId, terminalId);
      // A network retry of the same request returns the same answer and records nothing more.
      r = await signed('clock', { session, event: 'in' }, { requestId: clockId });
      assert.equal(r.status, 200);
      assert.equal(r.data.at, state.shifts[0].startedAt);
      assert.equal((await store.read('live'))!.state.shifts.length, 1);
      // The individual session disappeared with the action.
      r = await signed('clock', { session, event: 'out' });
      assert.equal(r.status, 401);
      // Double clock-in is blocked by the engine.
      r = await signed('identify', { pin: pinSarah.pin });
      assert.deepEqual(r.data.actions, ['pause', 'out']);
      r = await signed('clock', { session: r.data.session, event: 'in' });
      assert.equal(r.status, 409);
      // Two simultaneous pauses: exactly one is recorded.
      const s1 = (await signed('identify', { pin: pinSarah.pin })).data.session;
      const results = await Promise.all([
        signed('clock', { session: s1, event: 'pause' }),
        signed('clock', { session: s1, event: 'pause' }),
      ]);
      const statuses = results.map((x) => x.status).sort();
      assert.equal(statuses[0], 200);
      assert.ok([401, 409].includes(statuses[1]));
      state = (await store.read('live'))!.state;
      assert.ok(state.shifts[0].pauseStartedAt);
      assert.equal(state.shifts[0].log?.filter((l) => l.event === 'pause').length, 1);
      // Own hours only.
      const s2 = (await signed('identify', { pin: pinSarah.pin })).data.session;
      r = await signed('hours', { session: s2 });
      assert.equal(r.status, 200);
      assert.equal(r.data.shifts.length, 1);
      assert.equal(JSON.stringify(r.data).includes('hourlyCost'), false);
      await signed('end', { session: s2 });
      assert.equal((await signed('hours', { session: s2 })).status, 401);

      // 7. Wrong codes: no action, then a progressive lock on the terminal.
      const badPins = ['904417', '281935', '650273', '739048', '416582'].filter(
        (p) => p !== pinSarah.pin && p !== pinKarim,
      );
      for (const p of badPins.slice(0, 4)) assert.equal((await signed('identify', { pin: p })).status, 401);
      r = await signed('identify', { pin: '563820' === pinSarah.pin ? '563821' : '563820' });
      assert.equal(r.status, 429);
      // Even the right code waits during the lock.
      assert.equal((await signed('identify', { pin: pinSarah.pin })).status, 429);
      const journal = await db.query('SELECT outcome FROM clock_journal');
      assert.ok(journal.rows.some((j) => j.outcome === 'pin_invalid'));
      assert.equal(JSON.stringify(journal.rows).includes(pinSarah.pin), false);
      await db.query('DELETE FROM pin_guard');

      // 8. Resetting a code invalidates the old one; deactivated and archived employees cannot clock.
      const newSarah = (await call(teamHandler, admin.token, 'pin', 'POST', { employeeId: sarah.id }))
        .data.pin;
      assert.equal((await signed('identify', { pin: pinSarah.pin })).status, 401);
      assert.equal((await signed('identify', { pin: newSarah })).status, 200);
      let snap = (await store.read('live'))!;
      let next = await applyAction(snap.state, { type: 'employee.clock.access', id: karim.id, enabled: false });
      await store.update('live', snap.revision, next);
      assert.equal((await signed('identify', { pin: pinKarim })).status, 403);
      snap = (await store.read('live'))!;
      next = await applyAction(snap.state, { type: 'employee.archive', id: karim.id });
      await store.update('live', snap.revision, next);
      assert.equal((await signed('identify', { pin: pinKarim })).status, 401);

      // 9. A revoked terminal loses its authorization immediately, open session included.
      const open = (await signed('identify', { pin: newSarah })).data.session;
      await call(teamHandler, admin.token, 'terminal', 'POST', { op: 'revoke', id: terminalId });
      r = await signed('clock', { session: open, event: 'resume' });
      assert.equal(r.status, 403);
      assert.equal((await call(staffHandler, staff.token, 'terminal')).data.status, 'revoked');
      // An expired authorization is refused as well.
      await db.query("UPDATE terminals SET status='active', expires_at=now()-interval '1 minute' WHERE id=$1", [
        terminalId,
      ]);
      assert.equal((await signed('identify', { pin: newSarah })).data.status, 'expired');

      // 10. Optional network rule.
      await db.query("UPDATE terminals SET expires_at=now()+interval '1 day' WHERE id=$1", [terminalId]);
      process.env.TERMINAL_ALLOWED_IPS = '203.0.113.0/24';
      assert.equal((await signed('identify', { pin: newSarah })).data.code, 'NETWORK_NOT_ALLOWED');
      delete process.env.TERMINAL_ALLOWED_IPS;

      // 11. Every clock event and refusal is journaled; the manager sees the event at once.
      const outcomes = (await call(teamHandler, admin.token, 'journal')).data.journal.map(
        (j: { outcome: string }) => j.outcome,
      );
      for (const o of ['ok', 'refused', 'terminal_denied', 'signature_invalid', 'terminal_revoked'])
        assert.ok(outcomes.includes(o), o);
    } finally {
      for (const key of envKeys) {
        if (old[key] === undefined) delete process.env[key];
        else process.env[key] = old[key];
      }
      if (pool) await pool.end();
      await root.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await root.end();
    }
  },
);
