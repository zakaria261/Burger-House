import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAction, initialState } from '../src/lib/engine';
import { pack, metadata, unpack } from '../src/lib/records';
import {
  dayTemperatures,
  formatTemperature,
  initials,
  monthDays,
  monthEquipment,
  parseTemperature,
  shiftMonth,
} from '../src/lib/temperatures';
import type { RecordRow } from '../src/lib/records';

const now = new Date('2026-03-10T09:00:00Z');
const add = { type: 'temperature.add' as const, note: '' };

test('la saisie accepte les formats français et refuse les valeurs absurdes', () => {
  assert.equal(parseTemperature('3,5'), 3.5);
  assert.equal(parseTemperature(' −18 '), -18);
  assert.equal(parseTemperature('-18.5'), -18.5);
  assert.equal(parseTemperature('0'), 0);
  for (const t of ['', 'abc', '3,55', '99', '-61', '1e1', '4 5']) assert.equal(parseTemperature(t), null, t);
  assert.equal(formatTemperature(-18.5), '−18,5 °C');
});

test('la feuille reprend les machines du fichier Excel et tous les jours du mois', async () => {
  const s = await initialState();
  assert.deepEqual(
    monthEquipment(s, '2026-03').map((e) => e.name),
    ['Double', 'Table à pizza', 'Table à tacos', 'Table tiroir', 'Table 2 portes', 'Congélateur cave', 'Congélateur haut'],
  );
  assert.equal(monthDays('2026-02').length, 28);
  assert.equal(monthDays('2028-02').length, 29);
  assert.equal(monthDays('2026-03').at(-1), '2026-03-31');
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.equal(initials('Sarah Martin'), 'SM');
});

test('un relevé est daté, contrôlé et gardé avec ses corrections', async () => {
  const s = await initialState();
  await assert.rejects(applyAction(s, { ...add, readings: [] }, now), /au moins une/);
  await assert.rejects(
    applyAction(s, { ...add, readings: [{ equipmentId: 'inconnue', value: 3 }] }, now),
    /introuvable/,
  );
  await assert.rejects(
    applyAction(
      s,
      { ...add, readings: [{ equipmentId: 'double', value: 3 }, { equipmentId: 'double', value: 4 }] },
      now,
    ),
    /deux fois/,
  );
  // Out of range: refused until the action taken is written down.
  const hot = [{ equipmentId: 'congelateur-haut', value: -9 }];
  await assert.rejects(applyAction(s, { ...add, readings: hot }, now), /Congélateur haut/);
  let next = await applyAction(s, { ...add, readings: hot, note: 'Technicien appelé' }, now, 'gerant');
  assert.equal(next.temperatures[0].date, '2026-03-10');
  assert.deepEqual(dayTemperatures(next, '2026-03-10').alerts, ['congelateur-haut']);
  assert.match(next.audit[0].text, /ALERTE/);
  // A day noted on paper can be entered later, never a future one.
  next = await applyAction(
    next,
    { ...add, date: '2026-03-08', readings: [{ equipmentId: 'double', value: 2.5 }] },
    now,
  );
  assert.deepEqual(dayTemperatures(next, '2026-03-08').values, { double: [2.5] });
  await assert.rejects(
    applyAction(next, { ...add, date: '2026-03-11', readings: [{ equipmentId: 'double', value: 3 }] }, now),
  );
  const id = next.temperatures.find((t) => t.date === '2026-03-10')!.id;
  const fix = {
    type: 'temperature.correct' as const,
    id,
    readings: [{ equipmentId: 'congelateur-haut', value: -19 }],
    note: '',
  };
  await assert.rejects(applyAction(next, { ...fix, reason: '' }, now), /manquant/);
  next = await applyAction(next, { ...fix, reason: 'Erreur de saisie' }, now, 'gerant');
  const fixed = next.temperatures.find((t) => t.id === id)!;
  assert.equal(fixed.readings[0].value, -19);
  assert.equal(fixed.corrections![0].before.readings[0].value, -9);
});

test('une machine retirée garde ses relevés, et tout survit à la base', async () => {
  let s = await initialState();
  s = await applyAction(s, { ...add, readings: [{ equipmentId: 'table-pizza', value: 4 }] }, now);
  s = await applyAction(s, { type: 'equipment.archive', id: 'table-pizza' }, now);
  s = await applyAction(
    s,
    { type: 'equipment.save', equipment: { name: 'Vitrine', kind: 'positive', min: 1, max: 5 } },
    now,
  );
  await assert.rejects(
    applyAction(s, { type: 'equipment.save', equipment: { name: 'vitrine', kind: 'positive', max: 4 } }, now),
    /déjà/,
  );
  await assert.rejects(
    applyAction(s, { ...add, readings: [{ equipmentId: 'table-pizza', value: 3 }] }, now),
    /introuvable/,
  );
  assert.ok(monthEquipment(s, '2026-03').some((e) => e.id === 'table-pizza'));
  assert.equal(monthEquipment(s, '2026-04').some((e) => e.id === 'table-pizza'), false);
  const back = unpack(metadata(s), pack(s) as RecordRow[]);
  assert.deepEqual(back.temperatures, s.temperatures);
  assert.deepEqual(back.equipment, s.equipment);
  assert.equal(back.clockPhoto, 'always');
});
