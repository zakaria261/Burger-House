import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { readdirSync, readFileSync } from 'node:fs';
import { createPostgresStore } from '../src/lib/postgres';
import { applyAction, hashPin, initialState } from '../src/lib/engine';
import type { Action } from '../src/lib/model';
import { createDevice, DEVICE_COOKIE, revokeDevice } from '../src/lib/auth/device';
import { authenticate, signedInAfterRevocation } from '../src/lib/auth/principal';
import { staffHandler } from '../src/lib/staff';
import { teamHandler } from '../src/lib/team-admin';
import { photoHandler, purgeClockPhotos } from '../src/lib/photos';

/**
 * End-to-end security checks against a real, isolated Postgres schema:
 * role separation, terminal sign-in and revocation, photos, stock, temperatures, brute force.
 */
test(
  'espace salariés : séparation des rôles, tablette, code personnel, photo, stock et températures',
  { skip: process.env.BURGER_HOUSE_TEST_DATABASE !== '1' },
  async () => {
    const root = new Pool({ connectionString: process.env.DIRECT_DATABASE_URL, max: 1 });
    const schema = 'test_' + crypto.randomUUID().replaceAll('-', '');
    const envKeys = ['ADMIN_EMAILS', 'STAFF_EMAILS', 'PIN_PEPPER', 'DATABASE_URL', 'TERMINAL_ALLOWED_IPS', 'NEON_AUTH_BASE_URL'];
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
      const jpeg = (fill: number) =>
        'data:image/jpeg;base64,' +
        Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(1500, fill)]).toString('base64');
      const tablet = (
        action: string,
        body: Record<string, unknown>,
        requestId: string = crypto.randomUUID(),
        token = staff.token,
      ) => call(staffHandler, token, action, 'POST', body, { 'x-bh-request-id': requestId });
      const live = async () => (await store.read('live'))!;
      const manage = async (action: Action) => {
        const snap = await live();
        const next = await applyAction(snap.state, action);
        assert.ok(await store.update('live', snap.revision, next, snap.state, action));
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
      // The tablet's own requests recognise a device but never register one: opening the app sends
      // several at once, and each would otherwise add the same tablet to the list.
      process.env.NEON_AUTH_BASE_URL = 'https://auth.invalid';
      const unknown = new Request('https://bh.test/api/staff/terminal');
      assert.equal(await authenticate(unknown, db, { create: false }), null);
      const signedIn = new Request('https://bh.test/api/staff/terminal', { headers: cookie(staff.token) });
      assert.equal((await authenticate(signedIn, db, { create: false }))?.role, 'staff');
      delete process.env.NEON_AUTH_BASE_URL;

      // 2. Codes are generated by the server and shown once.
      const pinSarah = (await call(teamHandler, admin.token, 'pin', 'POST', { employeeId: sarah.id }))
        .data;
      assert.match(pinSarah.pin, /^\d{4}$/);
      assert.equal(JSON.stringify(pinSarah.state).includes('hmac1:'), false);
      assert.equal(pinSarah.state.employees[0].pinStatus, 'active');
      const pinKarim = (await call(teamHandler, admin.token, 'pin', 'POST', { employeeId: karim.id }))
        .data.pin as string;
      assert.notEqual(pinKarim, pinSarah.pin);
      const stored = await db.query('SELECT data FROM app_records WHERE kind=$1', ['employees']);
      assert.equal(JSON.stringify(stored.rows).includes(pinSarah.pin), false);
      assert.ok(JSON.stringify(stored.rows).includes('hmac1:'));

      // 3. Signing in with the restaurant's mailbox is the only authorization: no pairing, no expiry.
      let r = await call(staffHandler, staff.token, 'terminal');
      assert.equal(r.status, 200);
      assert.equal(r.data.pinLength, 4);
      assert.equal(r.data.clockPhoto, 'always');
      await Promise.all([1, 2, 3].map(() => call(staffHandler, staff.token, 'terminal')));
      let terminals = (await call(teamHandler, admin.token, 'terminals')).data.terminals;
      assert.equal(terminals.length, 1);
      const terminalId = terminals[0].id as string;
      // A request left waiting by the former pairing screen is settled by itself.
      await db.query("UPDATE terminals SET status='pending', approved_at=NULL WHERE id=$1", [terminalId]);
      assert.equal((await call(staffHandler, staff.token, 'terminal')).status, 200);
      await db.query("UPDATE terminals SET expires_at=now()-interval '1 day' WHERE id=$1", [terminalId]);
      assert.equal((await call(staffHandler, staff.token, 'terminal')).status, 200);
      // Without a device, or from another site, nothing is possible even with a valid code.
      assert.equal(
        (await call(staffHandler, null, 'identify', 'POST', { pin: pinSarah.pin })).status,
        401,
      );
      assert.equal(
        (
          await call(staffHandler, staff.token, 'identify', 'POST', { pin: pinSarah.pin }, {
            origin: 'https://ailleurs.test',
          })
        ).status,
        403,
      );

      // 4. A valid code identifies the right employee, and only what the tablet needs is sent.
      r = await tablet('identify', { pin: pinSarah.pin });
      assert.equal(r.status, 200);
      assert.equal(r.data.employee.firstName, 'Sarah');
      assert.equal(r.data.photoRequired, true);
      assert.deepEqual(r.data.actions, ['in']);
      assert.equal(JSON.stringify(r.data).includes('1800'), false);
      assert.equal(JSON.stringify(r.data).includes('Karim'), false);
      const session = r.data.session as string;

      // 5. Stock and temperatures stay closed until the employee has clocked in.
      for (const action of ['stock', 'temperatures'])
        assert.equal((await tablet(action, { session })).data.code, 'CLOCK_IN_REQUIRED');
      assert.equal(
        (
          await tablet('temperature-save', {
            session,
            readings: [{ equipmentId: 'double', value: 3 }],
            note: '',
          })
        ).data.code,
        'CLOCK_IN_REQUIRED',
      );
      assert.equal((await live()).state.temperatures.length, 0);

      // 6. A photo is required; the identity comes from the session, never from the request.
      assert.equal((await tablet('clock', { session, event: 'in' })).data.code, 'PHOTO_REQUIRED');
      assert.equal((await tablet('clock', { session, event: 'in', photo: 'data:text/html;base64,AAAA' })).status, 400);
      assert.equal((await live()).state.shifts.length, 0);
      const clockId = crypto.randomUUID();
      r = await tablet('clock', { session, event: 'in', photo: jpeg(1), employeeId: karim.id }, clockId);
      assert.equal(r.status, 200);
      assert.equal(r.data.label, 'Service commencé');
      let state = (await live()).state;
      assert.equal(state.shifts.length, 1);
      assert.equal(state.shifts[0].employeeId, sarah.id);
      const log = state.shifts[0].log![0];
      assert.equal(log.source, 'terminal');
      assert.equal(log.terminalId, terminalId);
      assert.ok(log.photoId);
      // A network retry of the same request returns the same answer and records nothing more.
      const again = await tablet('clock', { session, event: 'in', photo: jpeg(1) }, clockId);
      assert.deepEqual(again.data, r.data);
      assert.equal((await live()).state.shifts.length, 1);
      assert.equal((await db.query('SELECT 1 FROM photos')).rowCount, 1);
      // Double clock-in is blocked by the engine, and its photo is not kept.
      assert.equal((await tablet('clock', { session, event: 'in', photo: jpeg(2) })).status, 409);
      assert.equal((await db.query('SELECT 1 FROM photos')).rowCount, 1);

      // 7. Only the manager can open a clock-in photo.
      const photo = (id: string, role: 'admin' | 'staff' | null) =>
        photoHandler(id, db, role && { role });
      const seen = await photo(log.photoId!, 'admin');
      assert.equal(seen.status, 200);
      assert.equal(seen.headers.get('content-type'), 'image/jpeg');
      assert.equal((await photo(log.photoId!, 'staff')).status, 404);
      assert.equal((await photo(log.photoId!, null)).status, 401);

      // 8. Stock: visible once on duty, without prices; the team can add the picture.
      await manage({
        type: 'stock.item.save',
        item: {
          name: 'Steak 100 g',
          category: 'Viandes',
          unit: 'pièce',
          zone: 'Chambre froide',
          supplier: 'Fournisseur secret',
          minQuantity: 10,
          parQuantity: 50,
          unitCost: 9876,
        },
        initialQuantity: 24,
      } as Action);
      r = await tablet('stock', { session });
      assert.equal(r.status, 200);
      assert.equal(r.data.items[0].quantity, 24);
      assert.equal(/9876|Fournisseur secret/.test(JSON.stringify(r.data)), false);
      const itemId = r.data.items[0].id as string;
      const added = await tablet('stock-photo', { session, itemId, photo: jpeg(3) });
      assert.equal(added.status, 200);
      assert.equal((await photo(added.data.photoId, 'staff')).status, 200);
      const changed = await call(teamHandler, admin.token, 'stock-photo', 'POST', { itemId, photo: jpeg(4) });
      assert.equal(changed.status, 200);
      assert.notEqual(changed.data.state.stock[0].photoId, added.data.photoId);
      assert.equal((await photo(added.data.photoId, 'admin')).status, 404);
      assert.equal(
        (await call(teamHandler, staff.token, 'stock-photo', 'POST', { itemId, photo: null })).status,
        403,
      );
      assert.equal((await tablet('stock-photo', { session, itemId: 'inconnu', photo: jpeg(5) })).status, 409);

      // 9. Temperatures are signed by the identified employee; an alert needs an explanation.
      const readings = [
        { equipmentId: 'double', value: 3.5 },
        { equipmentId: 'congelateur-cave', value: -12 },
      ];
      r = await tablet('temperature-save', { session, readings, note: '' });
      assert.equal(r.status, 409);
      assert.match(r.data.error, /Congélateur cave/);
      const readingId = crypto.randomUUID();
      const reading = { session, readings, note: 'Porte mal fermée', employeeId: karim.id };
      r = await tablet('temperature-save', reading, readingId);
      assert.equal(r.status, 200);
      assert.equal((await tablet('temperature-save', reading, readingId)).status, 200);
      state = (await live()).state;
      assert.equal(state.temperatures.length, 1);
      assert.equal(state.temperatures[0].employeeId, sarah.id);
      assert.equal(state.temperatures[0].source, 'terminal');

      // 10. Two simultaneous pauses: exactly one is recorded. On pause, the pages close again.
      const results = await Promise.all(
        [6, 7].map((n) => tablet('clock', { session, event: 'pause', photo: jpeg(n) })),
      );
      assert.deepEqual(results.map((x) => x.status).sort(), [200, 409]);
      state = (await live()).state;
      assert.equal(state.shifts[0].log?.filter((l) => l.event === 'pause').length, 1);
      assert.equal((await tablet('stock', { session })).data.code, 'CLOCK_IN_REQUIRED');
      // Own hours only.
      r = await tablet('hours', { session });
      assert.equal(r.data.shifts.length, 1);
      assert.equal(JSON.stringify(r.data).includes('hourlyCost'), false);
      // A broken camera never costs worked time, but the manager sees it.
      assert.equal((await tablet('clock', { session, event: 'resume', noPhoto: true })).status, 200);
      assert.equal((await live()).state.shifts[0].log?.at(-1)?.photoMissing, true);
      // The end of the service closes the session.
      assert.equal((await tablet('clock', { session, event: 'out', photo: jpeg(8) })).status, 200);
      assert.equal((await tablet('hours', { session })).status, 401);
      // Without photos, none is asked nor kept.
      await manage({ type: 'clock.photo', mode: 'off' });
      r = await tablet('identify', { pin: pinKarim });
      assert.equal(r.data.photoRequired, false);
      const karimSession = r.data.session as string;
      assert.equal((await tablet('clock', { session: karimSession, event: 'in', photo: jpeg(9) })).status, 200);
      state = (await live()).state;
      const karimLog = state.shifts.find((x) => x.employeeId === karim.id)!.log![0];
      assert.equal(karimLog.photoId, undefined);
      assert.equal(karimLog.photoMissing, undefined);
      // One person at a time: identifying someone else closes the previous session.
      await tablet('identify', { pin: pinSarah.pin });
      assert.equal((await tablet('hours', { session: karimSession })).status, 401);

      // 11. Clock-in photos disappear after 7 days, product pictures stay, hours stay.
      await db.query("UPDATE photos SET created_at = now() - interval '6 days'");
      await purgeClockPhotos(db);
      assert.ok((await db.query("SELECT 1 FROM photos WHERE kind='clock'")).rowCount);
      await db.query("UPDATE photos SET created_at = now() - interval '8 days'");
      const expired = (await db.query("SELECT id FROM photos WHERE kind='clock' LIMIT 1")).rows[0].id;
      assert.equal((await photo(expired, 'admin')).status, 404);
      await purgeClockPhotos(db);
      assert.deepEqual((await db.query('SELECT kind FROM photos')).rows, [{ kind: 'stock' }]);
      assert.equal((await live()).state.shifts.length, 2);

      // 12. Wrong codes: no action, then a short lock. A right code clears the typing mistakes.
      const known = [pinSarah.pin, pinKarim];
      const bad = Array.from({ length: 40 }, (_, i) => String(3000 + i)).filter((p) => !known.includes(p));
      await db.query('DELETE FROM pin_guard');
      for (const p of bad.slice(0, 7)) assert.equal((await tablet('identify', { pin: p })).status, 401);
      assert.equal((await tablet('identify', { pin: pinSarah.pin })).status, 200);
      for (const p of bad.slice(7, 14)) assert.equal((await tablet('identify', { pin: p })).status, 401);
      r = await tablet('identify', { pin: bad[14] });
      assert.equal(r.status, 429);
      assert.ok(r.data.retryAfter <= 30);
      assert.equal((await tablet('identify', { pin: pinSarah.pin })).status, 429);
      // The restaurant-wide counter is not cleared by success: slow guessing ends up locked too.
      const total = await db.query("SELECT failures FROM pin_guard WHERE key='restaurant'");
      assert.equal(total.rows[0].failures, 15);
      const journal = await db.query('SELECT * FROM clock_journal');
      assert.equal(JSON.stringify(journal.rows).includes(`"${pinSarah.pin}"`), false);
      await db.query('DELETE FROM pin_guard');

      // 13. Resetting a code invalidates the old one and the open session.
      const before = (await tablet('identify', { pin: pinSarah.pin })).data.session;
      const newSarah = (await call(teamHandler, admin.token, 'pin', 'POST', { employeeId: sarah.id })).data.pin;
      assert.equal((await tablet('hours', { session: before })).status, 401);
      assert.equal((await tablet('identify', { pin: pinSarah.pin })).status, 401);
      assert.equal((await tablet('identify', { pin: newSarah })).status, 200);
      const blocked = (await tablet('identify', { pin: pinKarim })).data.session;
      await manage({ type: 'employee.clock.access', id: karim.id, enabled: false });
      assert.equal((await tablet('hours', { session: blocked })).status, 403);
      assert.equal((await tablet('identify', { pin: pinKarim })).status, 403);
      // A four-digit code of the first version still works and is converted once.
      await manage({ type: 'employee.add', name: 'Léo Petit', role: 'Salle', hourlyCost: 1500 });
      const leo = (await live()).state.employees.find((e) => e.name === 'Léo Petit')!;
      const legacy = ['5307', '6418'].find((p) => p !== newSarah && p !== pinKarim)!;
      await db.query(
        "UPDATE app_records SET data = data || jsonb_build_object('pinHash', $2::text) WHERE kind='employees' AND id=$1",
        [leo.id, await hashPin(legacy, leo.id)],
      );
      assert.equal((await tablet('identify', { pin: legacy })).data.employee.firstName, 'Léo');
      const converted = (await live()).state.employees.find((e) => e.id === leo.id)!;
      assert.match(converted.pinIndex!, /^hmac1:/);
      assert.equal(converted.pinHash, undefined);
      assert.equal((await tablet('identify', { pin: legacy })).status, 200);

      // 14. Optional network rule.
      process.env.TERMINAL_ALLOWED_IPS = '203.0.113.0/24';
      assert.equal((await tablet('identify', { pin: newSarah })).data.code, 'NETWORK_NOT_ALLOWED');
      delete process.env.TERMINAL_ALLOWED_IPS;

      // 15. A tablet disconnected by the manager is out at once, open session included.
      const open = (await tablet('identify', { pin: newSarah })).data.session;
      assert.equal(
        (await call(teamHandler, staff.token, 'terminal', 'POST', { op: 'revoke', id: terminalId })).status,
        403,
      );
      await call(teamHandler, admin.token, 'terminal', 'POST', { op: 'revoke', id: terminalId });
      assert.equal((await tablet('clock', { session: open, event: 'in' })).status, 401);
      assert.equal((await call(staffHandler, staff.token, 'terminal')).status, 401);
      // An identity-provider session older than the revocation cannot recreate the access.
      const at = new Date('2026-01-10T10:00:00Z');
      assert.equal(signedInAfterRevocation('2026-01-10T09:59:00Z', at), false);
      assert.equal(signedInAfterRevocation(undefined, at), false);
      assert.equal(signedInAfterRevocation('2026-01-10T10:01:00Z', at), true);
      assert.equal(signedInAfterRevocation(undefined, null), true);
      // A new sign-in with the emailed code connects it again, without any validation.
      const back = await createDevice(db, { id: 's', email: 'equipe@example.com' }, 'staff');
      assert.equal((await call(staffHandler, back.token, 'terminal')).status, 200);
      terminals = (await call(teamHandler, admin.token, 'terminals')).data.terminals;
      assert.deepEqual(terminals.map((t: { status: string }) => t.status), ['active', 'revoked']);
      // The tablet's own sign-out ends its access as well.
      await revokeDevice(db, back.token);
      assert.equal((await call(staffHandler, back.token, 'terminal')).status, 401);
      assert.equal(
        (await db.query("SELECT 1 FROM terminals WHERE status='active'")).rowCount,
        0,
      );

      // 16. Erasing an employee: manager only, with the name, and nothing of theirs is left.
      const photosOf = async (id: string) =>
        (await db.query("SELECT 1 FROM photos WHERE kind='clock' AND employee_id=$1", [id])).rowCount;
      const kept = (await live()).state.shifts.filter((x) => x.employeeId !== sarah.id).length;
      for (const id of [sarah.id, karim.id])
        await db.query(
          "INSERT INTO photos(id,kind,mime,bytes,employee_id) VALUES ($1,'clock','image/jpeg',$2,$3)",
          [crypto.randomUUID(), Buffer.alloc(10), id],
        );
      const karimPhotos = await photosOf(karim.id);
      const erase = (token: string, confirmation: string) =>
        call(teamHandler, token, 'employee-delete', 'POST', { employeeId: sarah.id, confirmation });
      const third = await createDevice(db, { id: 's', email: 'equipe@example.com' }, 'staff');
      assert.equal((await erase(third.token, 'Sarah Martin')).status, 403);
      assert.equal((await erase(admin.token, 'Karim Benali')).status, 400);
      assert.ok((await live()).state.employees.some((e) => e.id === sarah.id));
      assert.equal((await erase(admin.token, 'Sarah Martin')).status, 200);
      const after = (await live()).state;
      assert.equal(after.employees.some((e) => e.id === sarah.id), false);
      assert.equal(after.shifts.some((x) => x.employeeId === sarah.id), false);
      assert.equal(after.shifts.length, kept);
      assert.equal(await photosOf(sarah.id), 0);
      assert.equal(await photosOf(karim.id), karimPhotos);
      assert.equal(
        (await db.query('SELECT 1 FROM staff_sessions WHERE employee_id=$1 AND closed_at IS NULL', [sarah.id])).rowCount,
        0,
      );
      assert.equal((await erase(admin.token, 'Sarah Martin')).status, 404);

      // 17. Every clock event and refusal is journaled.
      const outcomes = (await db.query('SELECT DISTINCT outcome FROM clock_journal')).rows.map((x) => x.outcome);
      for (const o of ['ok', 'ok_no_photo', 'refused', 'pin_invalid', 'terminal_connected', 'terminal_revoked', 'employee_deleted'])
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
