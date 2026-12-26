import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState } from '../src/lib/engine';
import { temperaturePdf, temperatureReport } from '../src/lib/temperature-pdf';
import type { TemperatureLog } from '../src/lib/model';

const log = (date: string, double: number, note = ''): TemperatureLog => ({
  id: date + double,
  date,
  at: `${date}T09:30:00.000Z`,
  actor: 'Oumar Diallo',
  source: 'terminal',
  readings: [
    { equipmentId: 'double', value: double },
    { equipmentId: 'congelateur-cave', value: -19.5 },
  ],
  note,
});

test('le rapport mensuel compte les jours, les écarts et les moyennes', async () => {
  const s = await initialState();
  s.temperatures = [
    log('2026-12-03', 3),
    log('2026-12-04', 7.5, 'Porte mal fermée −, réglé 👍'),
    log('2026-12-04', 3.5),
    log('2026-11-30', 9),
  ];
  const r = temperatureReport(s, '2026-12', '2026-12-06');
  assert.equal(r.days.length, 6);
  assert.equal(r.daysDone, 2);
  assert.equal(r.daysDue, 6);
  assert.equal(r.readings, 6);
  assert.deepEqual(r.alerts.map((a) => [a.machine.id, a.value]), [['double', 7.5]]);
  const double = r.summary.find((x) => x.machine.id === 'double')!;
  assert.deepEqual([double.count, double.min, double.max, double.average, double.alerts], [3, 3, 7.5, 4.7, 1]);
  assert.deepEqual(r.days.filter((d) => d.forgotten).map((d) => d.date.slice(8)), ['01', '02', '05']);
});

test('le PDF se crée pour un mois rempli, un mois vide et beaucoup de machines', async () => {
  const s = await initialState();
  const now = new Date('2027-01-02T10:00:00.000Z');
  const bytes = (month: string) => {
    const doc = temperaturePdf(s, month, { now });
    assert.equal(new TextDecoder().decode(doc.output('arraybuffer').slice(0, 5)), '%PDF-');
    return doc;
  };
  bytes('2026-12');
  s.temperatures = Array.from({ length: 31 }, (_, i) => log(`2026-12-${String(i + 1).padStart(2, '0')}`, 3));
  assert.equal(bytes('2026-12').getNumberOfPages(), 2);
  s.equipment.push(
    ...Array.from({ length: 6 }, (_, i) => ({ id: 'x' + i, name: `Vitrine numéro ${i}`, kind: 'positive' as const, min: 0, max: 4, active: true })),
  );
  const wide = bytes('2026-12');
  assert.ok(wide.internal.pageSize.getWidth() > wide.internal.pageSize.getHeight());
});
