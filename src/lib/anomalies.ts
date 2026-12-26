import { State, Shift, duration, shiftMs } from './model';

/**
 * Clock anomalies, computed on demand and never "fixed" automatically: hours really worked are
 * never deleted. The manager reviews each one and corrects it with a reason (`shift.correct`),
 * which keeps the before/after values in the shift's history.
 */
export const LIMITS = {
  /** An open service older than this was probably not closed. */
  openShiftMs: 14 * 3600000,
  closedShiftMs: 14 * 3600000,
  /** A break still running after this was probably not ended. */
  openPauseMs: 2 * 3600000,
  /** Total breaks above this are worth a check (e.g. a break forgotten overnight). */
  totalPauseMs: 3 * 3600000,
  futureToleranceMs: 5 * 60000,
  lookbackMs: 120 * 24 * 3600000,
};
export type AnomalyKind =
  | 'open_too_long'
  | 'pause_open_too_long'
  | 'pause_too_long'
  | 'shift_too_long'
  | 'inconsistent'
  | 'overlap'
  | 'multiple_open';
export type Anomaly = {
  id: string;
  kind: AnomalyKind;
  shiftId: string;
  employeeId: string;
  severity: 'warning' | 'critical';
  title: string;
  detail: string;
  at: string;
  /** The shift has already been corrected by the manager since the anomaly appeared. */
  reviewed: boolean;
};
const TITLES: Record<AnomalyKind, string> = {
  open_too_long: 'Service resté ouvert',
  pause_open_too_long: 'Pause non terminée',
  pause_too_long: 'Pauses anormalement longues',
  shift_too_long: 'Service anormalement long',
  inconsistent: 'Horaires incohérents',
  overlap: 'Services qui se chevauchent',
  multiple_open: 'Plusieurs services ouverts',
};
function span(s: Shift, now: number) {
  return (s.endedAt ? Date.parse(s.endedAt) : now) - Date.parse(s.startedAt);
}
export function detectAnomalies(state: Pick<State, 'shifts'>, now = Date.now()): Anomaly[] {
  const found: Anomaly[] = [];
  const recent = state.shifts.filter((s) => now - Date.parse(s.startedAt) <= LIMITS.lookbackMs);
  const add = (
    s: Shift,
    kind: AnomalyKind,
    severity: Anomaly['severity'],
    detail: string,
    measurable = true,
  ) =>
    found.push({
      id: `${kind}:${s.id}`,
      kind,
      shiftId: s.id,
      employeeId: s.employeeId,
      severity,
      title: TITLES[kind],
      detail,
      at: s.startedAt,
      // Length-based anomalies are considered reviewed once the manager has corrected the shift.
      reviewed: measurable && !!s.corrections?.length,
    });
  for (const s of recent) {
    const start = Date.parse(s.startedAt);
    // Someone who has just clocked in can be a few seconds ahead of this device's clock.
    const justStarted = !s.endedAt && start > now && start <= now + LIMITS.futureToleranceMs;
    if (justStarted) continue;
    const end = s.endedAt ? Date.parse(s.endedAt) : now;
    const pauseRunning = s.pauseStartedAt ? Math.max(0, now - Date.parse(s.pauseStartedAt)) : 0;
    const totalPause = s.pauseMs + (s.endedAt ? 0 : pauseRunning);
    if (
      !Number.isFinite(start) ||
      end < start ||
      s.pauseMs < 0 ||
      totalPause > end - start ||
      start > now + LIMITS.futureToleranceMs ||
      (s.pauseStartedAt && (s.endedAt || Date.parse(s.pauseStartedAt) < start))
    ) {
      add(s, 'inconsistent', 'critical', 'Durée négative, pause plus longue que le service ou horaire futur.', false);
      continue;
    }
    if (!s.endedAt && now - start > LIMITS.openShiftMs)
      add(s, 'open_too_long', 'critical', `Ouvert depuis ${duration(now - start)} : départ oublié ?`, false);
    if (s.endedAt && end - start > LIMITS.closedShiftMs)
      add(s, 'shift_too_long', 'warning', `Amplitude de ${duration(end - start)}.`);
    if (!s.endedAt && pauseRunning > LIMITS.openPauseMs)
      add(s, 'pause_open_too_long', 'warning', `En pause depuis ${duration(pauseRunning)}.`, false);
    else if (totalPause > LIMITS.totalPauseMs)
      add(
        s,
        'pause_too_long',
        totalPause > 8 * 3600000 ? 'critical' : 'warning',
        `${duration(totalPause)} de pause pour ${duration(shiftMs(s, now))} travaillées.`,
      );
  }
  const byEmployee = new Map<string, Shift[]>();
  for (const s of recent) byEmployee.set(s.employeeId, [...(byEmployee.get(s.employeeId) ?? []), s]);
  for (const shifts of byEmployee.values()) {
    const open = shifts.filter((s) => !s.endedAt);
    if (open.length > 1)
      for (const s of open)
        add(s, 'multiple_open', 'critical', `${open.length} services ouverts en même temps.`, false);
    const sorted = [...shifts].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    for (let i = 1; i < sorted.length; i++) {
      const previous = sorted[i - 1];
      const end = previous.endedAt ? Date.parse(previous.endedAt) : now;
      if (Date.parse(sorted[i].startedAt) < end && span(previous, now) >= 0)
        add(sorted[i], 'overlap', 'critical', 'Commence avant la fin du service précédent.', false);
    }
  }
  return found.sort(
    (a, b) =>
      Number(a.reviewed) - Number(b.reviewed) ||
      (a.severity === b.severity ? 0 : a.severity === 'critical' ? -1 : 1) ||
      b.at.localeCompare(a.at),
  );
}
