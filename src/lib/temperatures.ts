import type { Equipment, State, TemperatureLog } from './model';

export const outOfRange = (e: Pick<Equipment, 'min' | 'max'>, value: number) =>
  value > e.max || (e.min !== undefined && value < e.min);
export const degreesText = (n: number) =>
  (n < 0 ? '−' : '') + String(Math.abs(n)).replace('.', ',');
export const formatTemperature = (n: number) => `${degreesText(n)} °C`;
export const rangeText = (e: Pick<Equipment, 'min' | 'max'>) =>
  e.min === undefined
    ? `${formatTemperature(e.max)} maximum`
    : `entre ${degreesText(e.min)} et ${formatTemperature(e.max)}`;
/** Accepts "3,5", "-18", "−18" and "3.5"; null when it is not a plausible temperature. */
export function parseTemperature(text: string) {
  const t = text.trim().replace(/[−–]/g, '-').replace(',', '.');
  if (!/^-?\d{1,2}(\.\d)?$/.test(t)) return null;
  const n = Number(t);
  return n >= -60 && n <= 60 ? n : null;
}
export type DayTemperatures = {
  date: string;
  logs: TemperatureLog[];
  /** Every value of the day per machine, oldest first. */
  values: Record<string, number[]>;
  alerts: string[];
  missing: Equipment[];
};
export function dayTemperatures(
  state: Pick<State, 'temperatures' | 'equipment'>,
  date: string,
): DayTemperatures {
  const logs = state.temperatures
    .filter((t) => t.date === date)
    .sort((a, b) => a.at.localeCompare(b.at));
  const values: Record<string, number[]> = {};
  for (const log of logs)
    for (const r of log.readings) (values[r.equipmentId] ??= []).push(r.value);
  return {
    date,
    logs,
    values,
    alerts: state.equipment
      .filter((e) => values[e.id]?.some((v) => outOfRange(e, v)))
      .map((e) => e.id),
    missing: state.equipment.filter((e) => e.active && !values[e.id]),
  };
}
export function monthDays(month: string) {
  const [y, m] = month.split('-').map(Number);
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
}
export function shiftMonth(month: string, by: number) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 15)).toISOString().slice(0, 7);
}
/** Machines shown for a month: the active ones, plus retired ones that still have readings. */
export function monthEquipment(state: Pick<State, 'temperatures' | 'equipment'>, month: string) {
  const used = new Set(
    state.temperatures
      .filter((t) => t.date.startsWith(month))
      .flatMap((t) => t.readings.map((r) => r.equipmentId)),
  );
  const shown = state.equipment.filter((e) => e.active || used.has(e.id));
  return [
    ...shown.filter((e) => e.kind === 'positive'),
    ...shown.filter((e) => e.kind === 'negative'),
  ];
}
export const initials = (name: string) =>
  name
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join('');
