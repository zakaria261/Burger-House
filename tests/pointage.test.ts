import test from 'node:test';
import assert from 'node:assert/strict';
import { generatePin, isPredictablePin, PIN_LENGTH, pinIndex } from '../src/lib/pin';
import { applyAction, hashPin, initialState, publicState } from '../src/lib/engine';
import { handleState, type Store } from '../src/lib/api';
import { detectAnomalies } from '../src/lib/anomalies';
import { findEmployeeByPin, ownHours, staffView } from '../src/lib/staff';
import type { Snapshot, State } from '../src/lib/model';
import { ipAllowed } from '../src/lib/network';

process.env.PIN_PEPPER ??= 'x'.repeat(40);

test('les codes prévisibles sont refusés et les codes générés sont sûrs', async () => {
  for (const pin of ['0000', '1111', '1234', '4321', '7890', '1212', '1122', '1221', '1990', '2580'])
    assert.equal(isPredictablePin(pin), true, pin);
  for (const pin of ['4829', '7093', '8360']) assert.equal(isPredictablePin(pin), false, pin);
  assert.equal(PIN_LENGTH, 4);
  const seen = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const pin = await generatePin((p) => seen.has(p));
    assert.match(pin, /^\d{4}$/);
    assert.equal(isPredictablePin(pin), false);
    assert.equal(seen.has(pin), false);
    seen.add(pin);
  }
});

test('l’empreinte dépend du secret serveur et ne contient pas le code', async () => {
  const a = await pinIndex('482917');
  assert.match(a, /^hmac1:[0-9a-f]{64}$/);
  assert.equal(a.includes('482917'), false);
  assert.equal(await pinIndex('482917'), a);
  const saved = process.env.PIN_PEPPER;
  process.env.PIN_PEPPER = 'y'.repeat(40);
  assert.notEqual(await pinIndex('482917'), a);
  process.env.PIN_PEPPER = saved;
});

async function team() {
  let s = await initialState();
  for (const name of ['Sarah Martin', 'Karim Benali'])
    s = await applyAction(s, { type: 'employee.add', name, role: 'Cuisine', hourlyCost: 1800 });
  return s;
}

test('un code est unique, révocable, et l’archivage le révoque', async () => {
  let s = await team();
  const [a, b] = s.employees;
  const index = await pinIndex('482917');
  s = await applyAction(s, { type: 'employee.pin.assign', id: a.id, pinIndex: index });
  await assert.rejects(
    applyAction(s, { type: 'employee.pin.assign', id: b.id, pinIndex: index }),
    /pas disponible/,
  );
  assert.equal((await findEmployeeByPin(s, '482917'))?.employee?.id, a.id);
  assert.equal(await findEmployeeByPin(s, '709364'), null);
  s = await applyAction(s, { type: 'employee.pin.revoke', id: a.id });
  assert.equal(await findEmployeeByPin(s, '482917'), null);
  s = await applyAction(s, { type: 'employee.pin.assign', id: b.id, pinIndex: index });
  s = await applyAction(s, { type: 'employee.archive', id: b.id });
  assert.equal(s.employees[1].pinIndex, undefined);
  assert.equal(await findEmployeeByPin(s, '482917'), null);
  await assert.rejects(
    applyAction(s, {
      type: 'clock.terminal',
      employeeId: b.id,
      event: 'in',
      terminalId: 't',
      requestId: 'r'.repeat(20),
    }),
    /non autorisé/,
  );
});

test('les anciens codes restent reconnus jusqu’au renouvellement, sans ambiguïté', async () => {
  let s = await team();
  s.employees[0].pinHash = await hashPin('4321', s.employees[0].id);
  assert.equal((await findEmployeeByPin(s, '4321'))?.employee?.id, s.employees[0].id);
  assert.equal(publicState(s).employees[0].pinStatus, 'legacy');
  // Two old identical codes cannot identify anyone: both must be renewed.
  s.employees[1].pinHash = await hashPin('4321', s.employees[1].id);
  assert.deepEqual(await findEmployeeByPin(s, '4321'), { ambiguous: true });
});

test('le pointage désactivé bloque le terminal comme le responsable', async () => {
  let s = await team();
  const id = s.employees[0].id;
  s = await applyAction(s, { type: 'employee.pin.assign', id, pinIndex: await pinIndex('482917') });
  s = await applyAction(s, { type: 'employee.clock.access', id, enabled: false });
  await assert.rejects(
    applyAction(s, { type: 'clock', employeeId: id, pin: '482917', event: 'in' }),
    /désactivé/,
  );
  s = await applyAction(s, { type: 'employee.clock.access', id, enabled: true });
  s = await applyAction(
    s,
    { type: 'clock.terminal', employeeId: id, event: 'in', terminalId: 't1', requestId: 'r'.repeat(20) },
    new Date('2026-12-05T08:00:00Z'),
  );
  const view = staffView(s, s.employees[0], Date.parse('2026-12-05T09:30:00Z'));
  assert.equal(view.status, 'working');
  assert.deepEqual(view.actions, ['pause', 'out']);
  assert.equal(view.workedMs, 90 * 60000);
  assert.equal(view.employee.firstName, 'Sarah');
  assert.equal(JSON.stringify(view).includes('1800'), false);
  const hours = ownHours(s, s.employees[0], Date.parse('2026-12-05T09:30:00Z'));
  assert.equal(hours.shifts.length, 1);
  assert.equal(hours.totals.todayMs, 90 * 60000);
});

function memoryStore(state: State): Store & { snap: Snapshot } {
  const store = {
    snap: { state, revision: 0 } as Snapshot,
    async read() {
      return structuredClone(store.snap);
    },
    async insert() {},
    async update(_m: unknown, revision: number, next: State) {
      if (revision !== store.snap.revision) return false;
      store.snap = { state: next, revision: revision + 1 };
      return true;
    },
  };
  return store;
}

test('l’API générale refuse les actions réservées au serveur', async () => {
  const s = await team();
  const store = memoryStore(s);
  for (const action of [
    { type: 'employee.pin.assign', id: s.employees[0].id, pinIndex: await pinIndex('482917') },
    {
      type: 'clock.terminal',
      employeeId: s.employees[0].id,
      event: 'in',
      terminalId: 't',
      requestId: 'r'.repeat(20),
    },
  ]) {
    const response = await handleState(
      new Request('https://bh.test/api/state', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, revision: 0, requestId: crypto.randomUUID() }),
      }),
      store,
    );
    assert.equal(response.status, 403);
  }
  assert.equal(store.snap.revision, 0);
  // GET never exposes codes or digests.
  s.employees[0].pinIndex = await pinIndex('482917');
  const body = await (await handleState(new Request('https://bh.test/api/state'), memoryStore(s))).text();
  assert.equal(body.includes('hmac1:'), false);
  assert.equal(body.includes('pinHash'), false);
});

test('la règle réseau facultative accepte seulement les adresses du restaurant', () => {
  assert.equal(ipAllowed('198.51.100.7', ''), true);
  assert.equal(ipAllowed('203.0.113.42', '203.0.113.0/24'), true);
  assert.equal(ipAllowed('203.0.114.42', '203.0.113.0/24'), false);
  assert.equal(ipAllowed('2001:db8::1', '2001:db8::1, 203.0.113.0/24'), true);
  assert.equal(ipAllowed('', '203.0.113.0/24'), false);
});

test('les anomalies sont signalées sans modifier les heures', async () => {
  const now = Date.parse('2026-12-05T20:00:00Z');
  const shift = (id: string, start: string, end?: string, pauseMs = 0, pauseStartedAt?: string) => ({
    id,
    employeeId: 'e1',
    startedAt: start,
    endedAt: end,
    pauseMs,
    pauseStartedAt,
  });
  const state = {
    shifts: [
      shift('forgotten', '2026-12-04T09:00:00.000Z'),
      shift('night', '2026-12-03T18:00:00.000Z', '2026-12-04T01:30:00.000Z', 30 * 60000),
      shift('long-pause', '2026-12-02T10:00:00.000Z', '2026-12-02T22:00:00.000Z', 9 * 3600000),
      shift('negative', '2026-12-01T10:00:00.000Z', '2026-12-01T09:00:00.000Z'),
    ],
  };
  const before = JSON.stringify(state);
  const kinds = detectAnomalies(state, now).map((a) => `${a.kind}:${a.shiftId}`);
  assert.ok(kinds.includes('open_too_long:forgotten'));
  assert.ok(kinds.includes('pause_too_long:long-pause'));
  assert.ok(kinds.includes('inconsistent:negative'));
  // A normal service crossing midnight is not an anomaly.
  assert.equal(kinds.some((k) => k.endsWith(':night')), false);
  assert.equal(JSON.stringify(state), before);
});

test('un salarié qui vient de pointer n’est pas signalé si l’horloge du téléphone retarde un peu', () => {
  const now = Date.parse('2026-03-10T09:00:00Z');
  const shift = (seconds: number) =>
    ({ id: 's', employeeId: 'e', startedAt: new Date(now + seconds * 1000).toISOString(), pauseMs: 0 }) as State['shifts'][number];
  assert.equal(detectAnomalies({ shifts: [shift(20)] }, now).length, 0);
  assert.equal(detectAnomalies({ shifts: [shift(3600)] }, now)[0].kind, 'inconsistent');
});

test('retirer un salarié garde ses heures, même avec un service resté ouvert', async () => {
  const s = await team();
  const [a, b] = s.employees;
  const start = '2026-11-04T10:00:00.000Z';
  const pause = '2026-11-04T14:30:00.000Z';
  const now = new Date('2026-12-26T12:00:00.000Z');
  s.shifts = [
    { id: 'p', employeeId: a.id, startedAt: start, pauseStartedAt: pause, pauseMs: 60000 },
    { id: 'w', employeeId: b.id, startedAt: start, pauseMs: 60000 },
  ];
  // Paused: the shift ends at the last recorded moment, whatever the request says.
  let next = await applyAction(s, { type: 'employee.archive', id: a.id, endedAt: now.toISOString() }, now);
  const closed = next.shifts.find((x) => x.id === 'p')!;
  assert.equal(closed.endedAt, pause);
  assert.equal(closed.pauseStartedAt, undefined);
  assert.equal(closed.pauseMs, 60000);
  assert.equal(closed.corrections!.length, 1);
  assert.equal(closed.corrections![0].before!.pauseStartedAt, pause);
  assert.equal(next.employees[0].active, false);
  // Working: the end time has to be given, and to make sense.
  await assert.rejects(applyAction(s, { type: 'employee.archive', id: b.id }, now), /heure de fin/);
  for (const endedAt of ['2026-11-04T09:00:00.000Z', '2026-11-04T10:00:30.000Z', '2027-01-01T00:00:00.000Z', 'hier'])
    await assert.rejects(applyAction(s, { type: 'employee.archive', id: b.id, endedAt }, now), /heure de fin/);
  next = await applyAction(s, { type: 'employee.archive', id: b.id, endedAt: pause }, now);
  assert.equal(next.shifts.find((x) => x.id === 'w')!.endedAt, pause);
});

test('tout effacer exige le nom, ne touche pas les autres et garde les températures', async () => {
  const s = await team();
  const [a, b] = s.employees;
  s.shifts = [
    { id: '1', employeeId: a.id, startedAt: '2026-11-04T10:00:00.000Z', pauseMs: 0 },
    { id: '2', employeeId: b.id, startedAt: '2026-11-04T10:00:00.000Z', pauseMs: 0 },
  ];
  s.temperatures = [
    { id: 't', date: '2026-11-04', at: '2026-11-04T10:00:00.000Z', actor: a.name, employeeId: a.id, source: 'terminal', readings: [], note: '' },
  ];
  await assert.rejects(
    applyAction(s, { type: 'employee.delete', id: a.id, confirmation: 'Karim Benali' }),
    /ne correspond pas/,
  );
  const next = await applyAction(s, { type: 'employee.delete', id: a.id, confirmation: ' sarah  martin ' });
  assert.deepEqual(next.employees.map((e) => e.id), [b.id]);
  assert.deepEqual(next.shifts.map((x) => x.id), ['2']);
  assert.equal(next.temperatures[0].actor, 'Sarah Martin');
  assert.match(next.audit[0].text, /effacé définitivement.*1 pointage supprimé/);
});
