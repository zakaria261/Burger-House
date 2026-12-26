import {
  Action,
  State,
  today,
  PAYMENTS,
  CATEGORIES,
  INCOME_CATEGORIES,
  Shift,
  ShiftTimes,
  STOCK_CATEGORIES,
  STOCK_UNITS,
  STOCK_ZONES,
  LOSS_REASONS,
  StockItem,
  StockItemInput,
  StockMove,
  money,
  ClockEvent,
  ClockLog,
  CLOCK_EVENTS,
  Employee,
  DEFAULT_EQUIPMENT,
  Equipment,
  PHOTO_MODES,
  TemperatureValues,
} from './model';
import { formatTemperature, outOfRange } from './temperatures';
import { formatQty, roundQty } from './inventory';
import { PIN_INDEX_PATTERN, PIN_LENGTH, pinIndex } from './pin';
export class ValidationError extends Error {}
const check = (ok: unknown, message: string) => {
  if (!ok) throw new ValidationError(message);
};
const text = (v: unknown, max = 200) => {
  check(
    typeof v === 'string' && v.trim().length > 0 && v.length <= max,
    'Un champ est manquant ou trop long.',
  );
  return (v as string).trim();
};
const cents = (n: unknown, allowZero = false) => {
  check(
    typeof n === 'number' && Number.isSafeInteger(n) && n >= (allowZero ? 0 : 1) && n <= 100000000,
    'Le montant doit être positif et exprimé au centime.',
  );
  return n as number;
};
const day = (value: unknown, now: Date, allowFuture = false) => {
  check(
    typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      !Number.isNaN(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value &&
      (allowFuture || value <= today(now)),
    allowFuture ? 'Date invalide.' : 'Choisissez une date valide, aujourd’hui ou dans le passé.',
  );
  return value as string;
};
const quantity = (n: unknown, allowZero = true, label = 'Quantité invalide.') => {
  check(
    typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1000000 && (allowZero || n > 0),
    label,
  );
  return roundQty(n as number);
};
const MAX_STOCK_MOVES = 3000;
function stockInput(input: StockItemInput, now: Date): StockItemInput {
  check(input && typeof input === 'object', 'Article invalide.');
  const name = text(input.name, 80);
  check(
    STOCK_CATEGORIES.includes(input.category as (typeof STOCK_CATEGORIES)[number]),
    'Catégorie d’article invalide.',
  );
  check(STOCK_UNITS.includes(input.unit as (typeof STOCK_UNITS)[number]), 'Unité invalide.');
  check(
    STOCK_ZONES.includes(input.zone as (typeof STOCK_ZONES)[number]),
    'Zone de stockage invalide.',
  );
  check(
    typeof input.supplier === 'string' && input.supplier.length <= 60,
    'Nom du fournisseur trop long.',
  );
  const minQuantity = quantity(input.minQuantity, true, 'Seuil d’alerte invalide.');
  const parQuantity = quantity(input.parQuantity, true, 'Stock idéal invalide.');
  const packSize = input.packSize ? quantity(input.packSize, false, 'Colisage invalide.') : 0;
  check(
    input.ref === undefined || (typeof input.ref === 'string' && input.ref.length <= 40),
    'Référence fournisseur trop longue.',
  );
  check(
    !parQuantity || parQuantity >= minQuantity,
    'Le stock idéal doit être supérieur ou égal au seuil d’alerte.',
  );
  check(
    typeof input.unitCost === 'number' &&
      Number.isSafeInteger(input.unitCost) &&
      input.unitCost >= 0 &&
      input.unitCost <= 10000000,
    'Coût unitaire invalide.',
  );
  return {
    name,
    category: input.category,
    unit: input.unit,
    zone: input.zone,
    supplier: input.supplier.trim(),
    minQuantity,
    parQuantity,
    unitCost: input.unitCost,
    expiresAt: input.expiresAt ? day(input.expiresAt, now, true) : undefined,
    ...(packSize ? { packSize } : {}),
    ...(input.ref?.trim() ? { ref: input.ref.trim() } : {}),
  };
}
function addMove(
  s: State,
  item: StockItem,
  kind: StockMove['kind'],
  delta: number,
  reason: string,
  at: string,
  actor: string,
  extra: Partial<StockMove> = {},
) {
  item.quantity = roundQty(item.quantity + delta);
  item.updatedAt = at;
  s.stockMoves.unshift({
    id: crypto.randomUUID(),
    itemId: item.id,
    kind,
    delta: roundQty(delta),
    after: item.quantity,
    unitCost: item.unitCost,
    reason,
    actor,
    at,
    ...extra,
  });
}
const activeItem = (s: State, id: unknown) => {
  const item = s.stock.find((i) => i.id === id && i.active);
  check(item, 'Article introuvable ou archivé.');
  return item!;
};
const degrees = (n: unknown) => {
  check(
    typeof n === 'number' && Number.isFinite(n) && n >= -60 && n <= 60,
    'Température invalide. Exemple : 3,5 ou -18.',
  );
  return Math.round((n as number) * 10) / 10;
};
/** `existing` keeps the values of machines retired since the reading being corrected. */
function temperatureValues(
  s: State,
  input: TemperatureValues,
  existing?: TemperatureValues,
): TemperatureValues {
  check(
    Array.isArray(input.readings) && input.readings.length > 0 && input.readings.length <= 60,
    'Saisissez au moins une température.',
  );
  check(
    new Set(input.readings.map((r) => r?.equipmentId)).size === input.readings.length,
    'Une machine est relevée deux fois.',
  );
  check(typeof input.note === 'string' && input.note.length <= 500, 'Observation trop longue.');
  const alerts: Equipment[] = [];
  const readings = input.readings.map((r) => {
    const equipment = s.equipment.find(
      (e) =>
        e.id === r?.equipmentId &&
        (e.active || existing?.readings.some((x) => x.equipmentId === e.id)),
    );
    check(equipment, 'Machine introuvable.');
    const value = degrees(r.value);
    if (outOfRange(equipment!, value)) alerts.push(equipment!);
    return { equipmentId: equipment!.id, value };
  });
  const note = input.note.trim();
  check(
    !alerts.length || note.length >= 3,
    `${alerts.map((e) => e.name).join(', ')} : température hors norme. Écrivez ce qui a été fait.`,
  );
  return { readings, note };
}
const sameName = (a: string, b: string) =>
  a.trim().toLocaleLowerCase('fr') === b.trim().toLocaleLowerCase('fr');

export async function hashPin(pin: string, employeeId: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bytes = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: new TextEncoder().encode('burger-house:' + employeeId),
      iterations: 100000,
      hash: 'SHA-256',
    },
    key,
    256,
  );
  return (
    'pbkdf2:' +
    Array.from(new Uint8Array(bytes))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
  );
}
/** Codes created before the server secret: PBKDF2 (or SHA-256 for the first local preview). */
export async function verifyLegacyPin(pin: string, employee: Employee) {
  if (!employee.pinHash || employee.pinIndex) return false;
  if (employee.pinHash.startsWith('pbkdf2:'))
    return (await hashPin(pin, employee.id)) === employee.pinHash;
  const bytes = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`burger-house:${employee.id}:${pin}`),
  );
  return (
    Array.from(new Uint8Array(bytes))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('') === employee.pinHash
  );
}
async function verifyPin(pin: string, employee: Employee) {
  if (employee.pinIndex) return (await pinIndex(pin)) === employee.pinIndex;
  return verifyLegacyPin(pin, employee);
}
export function hasPin(employee: Employee) {
  return !!(employee.pinIndex || employee.pinHash);
}
export function pinStatus(employee: Employee): NonNullable<Employee['pinStatus']> {
  if (employee.pinIndex) return employee.pinDigits === PIN_LENGTH ? 'active' : 'legacy';
  return employee.pinHash ? 'legacy' : 'none';
}
/** The one clock state machine, shared by the manager screen and the staff terminal. */
function clockEvent(
  s: State,
  employee: Employee,
  event: ClockEvent,
  now: Date,
  trace: Omit<ClockLog, 'event' | 'at'>,
) {
  check(CLOCK_EVENTS.includes(event), 'Action de pointage invalide.');
  const at = now.toISOString();
  const shift = s.shifts.find((x) => x.employeeId === employee.id && !x.endedAt);
  const log: ClockLog = { event, at, ...trace };
  if (event === 'in') {
    check(!shift, 'Un service est déjà en cours.');
    s.shifts.unshift({
      id: crypto.randomUUID(),
      employeeId: employee.id,
      startedAt: at,
      pauseMs: 0,
      log: [log],
    });
  } else {
    check(shift, 'Aucun service en cours.');
    // A server clock moving backwards must never produce a negative duration.
    const last = Math.max(
      Date.parse(shift!.startedAt),
      shift!.pauseStartedAt ? Date.parse(shift!.pauseStartedAt) : 0,
    );
    check(now.getTime() >= last, 'Horloge du serveur incohérente. Réessayez dans un instant.');
    if (event === 'pause') {
      check(!shift!.pauseStartedAt, 'Une pause est déjà en cours.');
      shift!.pauseStartedAt = at;
    } else if (event === 'resume') {
      check(shift!.pauseStartedAt, 'Aucune pause en cours.');
      shift!.pauseMs += now.getTime() - Date.parse(shift!.pauseStartedAt!);
      delete shift!.pauseStartedAt;
    } else {
      if (shift!.pauseStartedAt) {
        shift!.pauseMs += now.getTime() - Date.parse(shift!.pauseStartedAt);
        delete shift!.pauseStartedAt;
      }
      shift!.endedAt = at;
    }
    shift!.log = [...(shift!.log ?? []), log];
  }
  return `${employee.name} · ${{ in: 'début du service', pause: 'début de pause', resume: 'reprise du service', out: 'fin du service' }[event]}`;
}
export async function applyAction(
  previous: State,
  action: Action,
  now = new Date(),
  actor = 'Responsable',
): Promise<State> {
  const s = structuredClone(previous);
  s.stock ??= [];
  s.stockMoves ??= [];
  s.orders ??= [];
  s.temperatures ??= [];
  s.equipment ??= structuredClone(DEFAULT_EQUIPMENT);
  const at = now.toISOString();
  let message = '';
  switch (action.type) {
    case 'entry.add': {
      const e = action.entry;
      check(e && ['income', 'expense'].includes(e.type), 'Type d’écriture invalide.');
      // The label is optional: a revenue is named by its channel, an expense by supplier or category.
      if (typeof e.title !== 'string' || !e.title.trim())
        e.title =
          e.type === 'expense' && typeof e.supplier === 'string' && e.supplier.trim()
            ? e.supplier.trim()
            : String(e.category);
      text(e.title, 100);
      cents(e.amount);
      check(
        /^\d{4}-\d{2}-\d{2}$/.test(e.date) &&
          !Number.isNaN(Date.parse(e.date)) &&
          new Date(e.date).toISOString().slice(0, 10) === e.date &&
          e.date <= today(now),
        'Choisissez une date valide, aujourd’hui ou dans le passé.',
      );
      if (e.type === 'income') {
        check(
          INCOME_CATEGORIES.includes(e.category as (typeof INCOME_CATEGORIES)[number]),
          'Choisissez CB, Mypos, Espèces ou Uber pour cette recette.',
        );
        check(e.payment === e.category, 'Le canal de recette et le paiement doivent correspondre.');
      } else {
        check(
          PAYMENTS.includes(e.payment as (typeof PAYMENTS)[number]),
          'Mode de paiement invalide.',
        );
        check(
          CATEGORIES.includes(e.category as (typeof CATEGORIES)[number]),
          'Catégorie de dépense invalide.',
        );
      }
      check(
        typeof e.note === 'string' &&
          e.note.length <= 2000 &&
          typeof e.supplier === 'string' &&
          e.supplier.length <= 100,
        'Description trop longue.',
      );
      check(Array.isArray(e.items) && e.items.length <= 30, 'Trop de lignes.');
      e.items.forEach((i) => {
        text(i.name, 100);
        check(
          Number.isFinite(i.quantity) && i.quantity > 0 && i.quantity <= 100000,
          'Quantité invalide.',
        );
        cents(i.unitPrice);
      });
      if (e.items.length)
        check(
          e.items.reduce((a, i) => a + Math.round(i.quantity * i.unitPrice), 0) === e.amount,
          'Le total des lignes ne correspond pas au montant.',
        );
      s.entries.unshift({ ...e, title: e.title.trim(), id: crypto.randomUUID(), createdAt: at });
      message = `${e.type === 'income' ? 'Recette' : 'Dépense'} ajoutée : ${e.title.trim()}`;
      break;
    }
    case 'entry.void': {
      const e = s.entries.find((e) => e.id === action.id);
      check(e && !e.voidedAt, 'Cette écriture est introuvable ou déjà annulée.');
      e!.voidedAt = at;
      message = `Écriture annulée : ${e!.title}`;
      break;
    }
    case 'employee.add': {
      text(action.name, 80);
      text(action.role, 80);
      cents(action.hourlyCost);
      // The personal code is generated by the server (/api/team/pin), never chosen by hand.
      s.employees.push({
        id: crypto.randomUUID(),
        name: action.name.trim(),
        role: action.role.trim(),
        color: ['lime', 'peach', 'blue', 'violet'][s.employees.length % 4],
        hourlyCost: action.hourlyCost,
        active: true,
      });
      message = `Salarié ajouté : ${action.name}`;
      break;
    }
    case 'employee.archive': {
      const e = s.employees.find((e) => e.id === action.id);
      check(e?.active, 'Salarié introuvable.');
      const shift = s.shifts.find((x) => x.employeeId === action.id && !x.endedAt);
      if (shift) {
        // A forgotten shift must not block a departure, but its end is never made up: it is the
        // start of the pause, the last recorded moment, or the time given by the manager.
        const endedAt = shift.pauseStartedAt ?? action.endedAt;
        check(endedAt, 'Indiquez l’heure de fin de son service en cours.');
        const end = Date.parse(endedAt!);
        check(
          Number.isFinite(end) &&
            new Date(end).toISOString() === endedAt &&
            end <= now.getTime() &&
            end - Date.parse(shift.startedAt) >= shift.pauseMs &&
            end >= Date.parse(shift.startedAt),
          'L’heure de fin doit être après l’arrivée et les pauses, et dans le passé.',
        );
        const before: ShiftTimes = {
          startedAt: shift.startedAt,
          endedAt: undefined,
          pauseStartedAt: shift.pauseStartedAt,
          pauseMs: shift.pauseMs,
        };
        const after: ShiftTimes = { ...before, endedAt, pauseStartedAt: undefined };
        Object.assign(shift, after);
        shift.corrections = [
          ...(shift.corrections ?? []),
          {
            at,
            actor,
            reason: before.pauseStartedAt
              ? 'Départ de l’équipe : service terminé au début de la pause.'
              : 'Départ de l’équipe : heure de fin indiquée par le responsable.',
            before,
            after,
          },
        ];
      }
      e!.active = false;
      // Leaving the team revokes the personal code at once.
      delete e!.pinIndex;
      delete e!.pinHash;
      delete e!.pinSetAt;
      delete e!.pinDigits;
      message = `Salarié retiré de l’équipe : ${e!.name} · heures conservées, code de pointage révoqué`;
      break;
    }
    case 'employee.delete': {
      const e = s.employees.find((e) => e.id === action.id);
      check(e, 'Salarié introuvable.');
      const plain = (v: unknown) => String(v ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('fr');
      check(plain(action.confirmation) === plain(e!.name), 'Le nom saisi ne correspond pas.');
      const shifts = s.shifts.filter((x) => x.employeeId === action.id).length;
      s.employees = s.employees.filter((x) => x.id !== action.id);
      s.shifts = s.shifts.filter((x) => x.employeeId !== action.id);
      // Temperature readings are sanitary records: they stay, signed with the name.
      message = `Salarié effacé définitivement par ${actor} : ${e!.name} · ${shifts} pointage${shifts > 1 ? 's' : ''} supprimé${shifts > 1 ? 's' : ''}`;
      break;
    }
    case 'employee.pin.assign': {
      const e = s.employees.find((e) => e.id === action.id && e.active);
      check(e, 'Salarié introuvable.');
      check(
        typeof action.pinIndex === 'string' && PIN_INDEX_PATTERN.test(action.pinIndex),
        'Code invalide.',
      );
      check(
        !s.employees.some((x) => x.id !== action.id && x.pinIndex === action.pinIndex),
        'Ce code n’est pas disponible.',
      );
      e!.pinIndex = action.pinIndex;
      e!.pinSetAt = at;
      e!.pinDigits = PIN_LENGTH;
      delete e!.pinHash;
      message = `${e!.name} · nouveau code de pointage attribué par ${actor}`;
      break;
    }
    case 'employee.pin.revoke': {
      const e = s.employees.find((e) => e.id === action.id);
      check(e && hasPin(e), 'Ce salarié n’a pas de code actif.');
      delete e!.pinIndex;
      delete e!.pinHash;
      delete e!.pinSetAt;
      delete e!.pinDigits;
      message = `${e!.name} · code de pointage révoqué par ${actor}`;
      break;
    }
    case 'employee.clock.access': {
      const e = s.employees.find((e) => e.id === action.id && e.active);
      check(e, 'Salarié introuvable.');
      check(typeof action.enabled === 'boolean', 'Valeur invalide.');
      if (action.enabled) delete e!.clockDisabled;
      else e!.clockDisabled = true;
      message = `${e!.name} · pointage ${action.enabled ? 'réactivé' : 'désactivé'} par ${actor}`;
      break;
    }
    case 'clock.terminal': {
      const employee = s.employees.find((e) => e.id === action.employeeId && e.active);
      check(employee && !employee.clockDisabled && hasPin(employee), 'Pointage non autorisé.');
      check(
        typeof action.terminalId === 'string' && typeof action.requestId === 'string',
        'Terminal inconnu.',
      );
      message = clockEvent(s, employee!, action.event, now, {
        source: 'terminal',
        terminalId: action.terminalId,
        requestId: action.requestId,
        actor,
        ...(action.photoId ? { photoId: action.photoId } : {}),
        ...(action.photoMissing ? { photoMissing: true as const } : {}),
      });
      break;
    }
    case 'clock': {
      const employee = s.employees.find((e) => e.id === action.employeeId && e.active);
      check(employee, 'Salarié introuvable.');
      check(!employee!.clockDisabled, 'Le pointage est désactivé pour ce salarié.');
      check(
        typeof action.pin === 'string' &&
          /^\d{4,8}$/.test(action.pin) &&
          (await verifyPin(action.pin, employee!)),
        'Code de pointage incorrect.',
      );
      message = clockEvent(s, employee!, action.event, now, { source: 'manager', actor });
      break;
    }
    case 'shift.correct':
    case 'shift.add': {
      const previousShift =
        action.type === 'shift.correct' ? s.shifts.find((x) => x.id === action.id) : undefined;
      check(action.type !== 'shift.correct' || previousShift, 'Pointage introuvable.');
      const employeeId =
        previousShift?.employeeId ?? (action.type === 'shift.add' ? action.employeeId : '');
      const employee = s.employees.find((e) => e.id === employeeId);
      check(employee, 'Salarié introuvable.');
      const reason = text(action.reason, 500);
      check(reason.length >= 5, 'Précisez le motif de la correction (5 caractères minimum).');
      const timestamp = (value: unknown) => {
        check(
          typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value),
          'Horaire invalide.',
        );
        const n = Date.parse(value as string);
        check(
          Number.isFinite(n) && new Date(n).toISOString() === value && n <= now.getTime(),
          'Les horaires doivent être dans le passé.',
        );
        return n;
      };
      const start = timestamp(action.startedAt);
      const end = action.endedAt ? timestamp(action.endedAt) : now.getTime();
      check(end > start, 'Le départ doit être après l’arrivée.');
      check(
        Number.isFinite(action.pauseMinutes) &&
          action.pauseMinutes >= 0 &&
          Number.isSafeInteger(Math.round(action.pauseMinutes * 60000)) &&
          Math.abs(action.pauseMinutes * 60000 - Math.round(action.pauseMinutes * 60000)) < 0.001,
        'Durée de pause invalide.',
      );
      // For an open, currently paused shift, the field represents completed pauses only.
      const pauseStartedAt = !action.endedAt ? previousShift?.pauseStartedAt : undefined;
      check(
        !pauseStartedAt || Date.parse(pauseStartedAt) >= start,
        'L’arrivée doit précéder la pause en cours.',
      );
      check(
        action.pauseMinutes * 60000 + (pauseStartedAt ? end - Date.parse(pauseStartedAt) : 0) <=
          end - start,
        'Les pauses dépassent la durée du service.',
      );
      check(
        !s.shifts.some(
          (x) =>
            x.id !== previousShift?.id &&
            x.employeeId === employeeId &&
            start < (x.endedAt ? Date.parse(x.endedAt) : Infinity) &&
            (action.endedAt ? end : Infinity) > Date.parse(x.startedAt),
        ),
        'Ces horaires chevauchent un autre service du salarié.',
      );
      const times = (x: Shift): ShiftTimes => ({
        startedAt: x.startedAt,
        endedAt: x.endedAt,
        pauseStartedAt: x.pauseStartedAt,
        pauseMs: x.pauseMs,
      });
      const after: ShiftTimes = {
        startedAt: new Date(start).toISOString(),
        endedAt: action.endedAt ? new Date(end).toISOString() : undefined,
        pauseStartedAt,
        pauseMs: Math.round(action.pauseMinutes * 60000),
      };
      const correction = {
        at,
        actor,
        reason,
        before: previousShift ? times(previousShift) : null,
        after,
      };
      if (previousShift) {
        Object.assign(previousShift, after);
        previousShift.corrections = [...(previousShift.corrections ?? []), correction];
      } else
        s.shifts.unshift({
          id: crypto.randomUUID(),
          employeeId,
          ...after,
          corrections: [correction],
        });
      message = `${employee!.name} · pointage ${previousShift ? 'corrigé' : 'ajouté'} par ${actor} : ${reason}`;
      break;
    }
    case 'note.add':
      check(['Service', 'À commander', 'Équipe'].includes(action.category), 'Catégorie invalide.');
      text(action.title, 120);
      check(typeof action.body === 'string' && action.body.length <= 3000, 'Note trop longue.');
      s.notes.unshift({
        id: crypto.randomUUID(),
        title: action.title.trim(),
        body: action.body,
        category: action.category,
        done: false,
        createdAt: at,
      });
      message = `Note ajoutée : ${action.title}`;
      break;
    case 'note.toggle': {
      const n = s.notes.find((n) => n.id === action.id);
      check(n, 'Note introuvable.');
      n!.done = !n!.done;
      message = `Note ${n!.done ? 'terminée' : 'réouverte'} : ${n!.title}`;
      break;
    }
    case 'goal':
      s.goal = cents(action.amount);
      message = 'Objectif quotidien modifié';
      break;
    case 'income.day': {
      const date = day(action.date, now);
      check(action.amounts && typeof action.amounts === 'object', 'Montants invalides.');
      const note = action.note ?? '';
      check(typeof note === 'string' && note.length <= 2000, 'Note trop longue.');
      const added: string[] = [];
      for (const channel of INCOME_CATEGORIES) {
        const amount = action.amounts[channel];
        if (amount === undefined || amount === 0) continue;
        cents(amount);
        s.entries.unshift({
          id: crypto.randomUUID(),
          type: 'income',
          title: channel,
          amount,
          category: channel,
          payment: channel,
          date,
          supplier: '',
          note,
          items: [],
          createdAt: at,
        });
        added.push(`${channel} ${money(amount)}`);
      }
      check(
        Object.keys(action.amounts).every((k) =>
          INCOME_CATEGORIES.includes(k as (typeof INCOME_CATEGORIES)[number]),
        ),
        'Canal de recette inconnu.',
      );
      check(added.length, 'Saisissez au moins un montant.');
      message = `Recettes du ${date.split('-').reverse().join('/')} : ${added.join(' · ')}`;
      break;
    }
    case 'stock.item.save': {
      const input = stockInput(action.item, now);
      check(
        !s.stock.some((i) => i.active && i.id !== action.id && sameName(i.name, input.name)),
        'Un article porte déjà ce nom.',
      );
      if (action.id) {
        const item = activeItem(s, action.id);
        Object.assign(item, input, { updatedAt: at });
        if (!input.expiresAt) delete item.expiresAt;
        if (!input.packSize) delete item.packSize;
        if (!input.ref) delete item.ref;
        message = `Article modifié : ${item.name}`;
      } else {
        check(s.stock.filter((i) => i.active).length < 500, 'Nombre maximal d’articles atteint.');
        const initial = quantity(action.initialQuantity ?? 0);
        const item: StockItem = {
          ...input,
          id: crypto.randomUUID(),
          quantity: 0,
          active: true,
          createdAt: at,
          updatedAt: at,
        };
        if (!item.expiresAt) delete item.expiresAt;
        s.stock.push(item);
        if (initial > 0) {
          addMove(s, item, 'count', initial, 'Stock initial', at, actor);
          item.lastCountedAt = at;
        }
        message = `Article ajouté : ${item.name}`;
      }
      break;
    }
    case 'stock.items.import': {
      check(Array.isArray(action.items) && action.items.length > 0, 'Aucun article sélectionné.');
      check(action.items.length <= 120, 'Trop d’articles en une fois.');
      check(
        s.stock.filter((i) => i.active).length + action.items.length <= 500,
        'Nombre maximal d’articles atteint.',
      );
      let count = 0;
      for (const raw of action.items) {
        const input = stockInput(raw, now);
        if (s.stock.some((i) => i.active && sameName(i.name, input.name))) continue;
        const item: StockItem = {
          ...input,
          id: crypto.randomUUID(),
          quantity: 0,
          active: true,
          createdAt: at,
          updatedAt: at,
        };
        if (!item.expiresAt) delete item.expiresAt;
        s.stock.push(item);
        const initial = quantity(raw.quantity ?? 0);
        if (initial > 0) {
          addMove(s, item, 'count', initial, 'Stock initial', at, actor);
          item.lastCountedAt = at;
        }
        count++;
      }
      check(count, 'Ces articles existent déjà dans l’inventaire.');
      message = `${count} article${count > 1 ? 's' : ''} ajouté${count > 1 ? 's' : ''} à l’inventaire`;
      break;
    }
    case 'stock.item.archive': {
      const item = activeItem(s, action.id);
      item.active = false;
      item.updatedAt = at;
      message = `Article archivé : ${item.name}`;
      break;
    }
    case 'stock.items.archive': {
      check(Array.isArray(action.ids) && action.ids.length > 0, 'Aucun article sélectionné.');
      check(action.ids.length <= 500, 'Trop d’articles en une fois.');
      check(
        new Set(action.ids).size === action.ids.length,
        'Un article est sélectionné deux fois.',
      );
      for (const id of action.ids) {
        const item = activeItem(s, id);
        item.active = false;
        item.updatedAt = at;
      }
      message = `${action.ids.length} article${action.ids.length > 1 ? 's' : ''} retiré${action.ids.length > 1 ? 's' : ''} de l’inventaire`;
      break;
    }
    case 'stock.move': {
      const item = activeItem(s, action.itemId);
      check(['in', 'out', 'loss'].includes(action.kind), 'Mouvement invalide.');
      const q = quantity(action.quantity, false, 'Indiquez une quantité positive.');
      let reason = '';
      if (action.kind === 'loss') {
        check(
          LOSS_REASONS.includes(action.reason as (typeof LOSS_REASONS)[number]),
          'Choisissez le motif de la perte.',
        );
        reason = action.reason!;
      } else {
        check(
          action.reason === undefined ||
            (typeof action.reason === 'string' && action.reason.length <= 200),
          'Commentaire trop long.',
        );
        reason = action.reason?.trim() ?? '';
      }
      if (action.kind === 'in') {
        if (action.unitCost !== undefined) {
          check(
            Number.isSafeInteger(action.unitCost) &&
              action.unitCost >= 0 &&
              action.unitCost <= 10000000,
            'Coût unitaire invalide.',
          );
          if (action.unitCost > 0) item.unitCost = action.unitCost;
        }
        if (action.expiresAt) item.expiresAt = day(action.expiresAt, now, true);
        addMove(s, item, 'in', q, reason || 'Réception', at, actor);
        message = `Réception : ${item.name} +${formatQty(q, item.unit)}`;
      } else {
        check(
          q <= roundQty(item.quantity),
          `Le stock enregistré est de ${formatQty(Math.max(0, item.quantity), item.unit)}. Faites un comptage pour le corriger.`,
        );
        addMove(s, item, action.kind, -q, reason || 'Sortie', at, actor);
        if (item.quantity <= 0) delete item.expiresAt;
        message = `${action.kind === 'loss' ? `Perte (${reason})` : 'Sortie'} : ${item.name} −${formatQty(q, item.unit)}`;
      }
      break;
    }
    case 'stock.count': {
      check(Array.isArray(action.lines) && action.lines.length > 0, 'Aucun article compté.');
      check(action.lines.length <= 500, 'Trop de lignes.');
      check(
        new Set(action.lines.map((l) => l.itemId)).size === action.lines.length,
        'Un article est compté deux fois.',
      );
      const batchId = crypto.randomUUID();
      let changed = 0;
      let value = 0;
      for (const line of action.lines) {
        const item = activeItem(s, line.itemId);
        const counted = quantity(line.quantity);
        const delta = roundQty(counted - item.quantity);
        item.lastCountedAt = at;
        item.updatedAt = at;
        if (delta !== 0) {
          addMove(s, item, 'count', delta, 'Comptage', at, actor, { batchId });
          value += Math.round(delta * item.unitCost);
          changed++;
        }
        if (item.quantity <= 0) delete item.expiresAt;
      }
      message = `Comptage : ${action.lines.length} article${action.lines.length > 1 ? 's' : ''}, ${changed} écart${changed > 1 ? 's' : ''}${value ? ` (${value > 0 ? '+' : '−'}${money(Math.abs(value))})` : ''}`;
      break;
    }
    case 'stock.order.place': {
      const supplier = typeof action.supplier === 'string' ? action.supplier.trim() : '';
      check(supplier.length <= 60, 'Nom du fournisseur trop long.');
      check(
        Number.isInteger(action.coverDays) && action.coverDays >= 1 && action.coverDays <= 31,
        'Nombre de jours à couvrir invalide.',
      );
      check(Array.isArray(action.lines) && action.lines.length > 0, 'La commande est vide.');
      check(action.lines.length <= 200, 'Trop de lignes.');
      check(
        new Set(action.lines.map((l) => l.itemId)).size === action.lines.length,
        'Un article apparaît deux fois dans la commande.',
      );
      const lines = action.lines.map((l) => {
        const item = activeItem(s, l.itemId);
        return {
          itemId: item.id,
          name: item.name,
          unit: item.unit,
          quantity: quantity(l.quantity, false, `Quantité invalide pour ${item.name}.`),
        };
      });
      s.orders.unshift({
        id: crypto.randomUUID(),
        supplier,
        lines,
        coverDays: action.coverDays,
        status: 'placed',
        placedAt: at,
        actor,
      });
      s.orders = s.orders.slice(0, 40);
      message = `Commande ${supplier || 'fournisseur'} passée : ${lines.length} produit${lines.length > 1 ? 's' : ''}`;
      break;
    }
    case 'stock.order.cancel': {
      const order = s.orders.find((o) => o.id === action.id);
      check(order && order.status === 'placed', 'Cette commande est introuvable ou déjà traitée.');
      order!.status = 'cancelled';
      message = `Commande ${order!.supplier} annulée`;
      break;
    }
    case 'stock.receive': {
      const supplier = typeof action.supplier === 'string' ? action.supplier.trim() : '';
      check(supplier.length <= 60, 'Nom du fournisseur trop long.');
      const date = day(action.date, now);
      check(
        Array.isArray(action.lines) && action.lines.length > 0,
        'Ajoutez au moins un article reçu.',
      );
      check(action.lines.length <= 120, 'Trop de lignes.');
      check(
        new Set(action.lines.map((l) => l.itemId)).size === action.lines.length,
        'Un article apparaît deux fois dans la livraison.',
      );
      const note = action.note ?? '';
      check(typeof note === 'string' && note.length <= 2000, 'Note trop longue.');
      const batchId = crypto.randomUUID();
      const entryId = action.expense ? crypto.randomUUID() : undefined;
      const items: State['entries'][number]['items'] = [];
      let total = 0;
      for (const line of action.lines) {
        const item = activeItem(s, line.itemId);
        const q = quantity(line.quantity, false, `Quantité reçue invalide pour ${item.name}.`);
        check(
          Number.isSafeInteger(line.unitCost) && line.unitCost >= 0 && line.unitCost <= 10000000,
          `Prix invalide pour ${item.name}.`,
        );
        if (line.unitCost > 0) item.unitCost = line.unitCost;
        if (line.expiresAt) item.expiresAt = day(line.expiresAt, now, true);
        addMove(s, item, 'in', q, supplier ? `Livraison ${supplier}` : 'Livraison', at, actor, {
          batchId,
          entryId,
        });
        if (action.expense) {
          check(line.unitCost > 0, `Indiquez le prix de ${item.name} pour créer la dépense.`);
          items.push({ name: item.name, quantity: q, unitPrice: line.unitCost });
          total += Math.round(q * line.unitCost);
        }
      }
      if (action.expense) {
        check(
          CATEGORIES.includes(action.expense.category as (typeof CATEGORIES)[number]),
          'Catégorie de dépense invalide.',
        );
        check(
          PAYMENTS.includes(action.expense.payment as (typeof PAYMENTS)[number]),
          'Mode de paiement invalide.',
        );
        cents(total);
        s.entries.unshift({
          id: entryId!,
          type: 'expense',
          title: supplier ? `Livraison ${supplier}` : 'Livraison de marchandises',
          amount: total,
          category: action.expense.category,
          payment: action.expense.payment,
          date,
          supplier,
          note,
          items,
          createdAt: at,
        });
      }
      if (action.orderId) {
        const order = s.orders.find((o) => o.id === action.orderId);
        check(order && order.status === 'placed', 'Cette commande est introuvable ou déjà reçue.');
        order!.status = 'received';
        order!.receivedAt = at;
        order!.missing = order!.lines
          .map((l) => {
            const got = action.lines.find((x) => x.itemId === l.itemId)?.quantity ?? 0;
            return { ...l, quantity: roundQty(l.quantity - got) };
          })
          .filter((l) => l.quantity > 0);
      }
      const short = action.orderId
        ? (s.orders.find((o) => o.id === action.orderId)?.missing?.length ?? 0)
        : 0;
      message = `Livraison${supplier ? ` ${supplier}` : ''}${short ? ` (${short} manquant${short > 1 ? 's' : ''})` : ''} réceptionnée : ${action.lines.length} article${action.lines.length > 1 ? 's' : ''}${action.expense ? ` · dépense ${money(total)}` : ''}`;
      break;
    }
    case 'stock.photo': {
      const item = activeItem(s, action.itemId);
      if (action.photoId) item.photoId = action.photoId;
      else delete item.photoId;
      item.updatedAt = at;
      message = `Photo ${action.photoId ? 'ajoutée' : 'retirée'} : ${item.name} · ${actor}`;
      break;
    }
    case 'clock.photo':
      check(PHOTO_MODES.includes(action.mode), 'Réglage invalide.');
      s.clockPhoto = action.mode;
      message = `Photo au pointage : ${{ always: 'à chaque pointage', random: 'contrôle au hasard', off: 'désactivée' }[action.mode]}`;
      break;
    case 'temperature.add':
    case 'temperature.terminal': {
      const employee =
        action.type === 'temperature.terminal'
          ? s.employees.find((e) => e.id === action.employeeId && e.active)
          : undefined;
      check(action.type === 'temperature.add' || employee, 'Salarié introuvable.');
      const date =
        action.type === 'temperature.add' && action.date ? day(action.date, now) : today(now);
      const values = temperatureValues(s, action);
      s.temperatures.unshift({
        id: crypto.randomUUID(),
        date,
        at,
        actor: employee?.name ?? actor,
        ...(employee ? { employeeId: employee.id } : {}),
        source: employee ? 'terminal' : 'manager',
        ...values,
      });
      const alerts = values.readings.filter((r) =>
        outOfRange(s.equipment.find((e) => e.id === r.equipmentId)!, r.value),
      );
      message = `Températures relevées par ${employee?.name ?? actor} : ${values.readings.length} machine${values.readings.length > 1 ? 's' : ''}${alerts.length ? ` · ALERTE ${alerts.map((r) => `${s.equipment.find((e) => e.id === r.equipmentId)!.name} ${formatTemperature(r.value)}`).join(', ')}` : ''}`;
      break;
    }
    case 'temperature.correct': {
      const log = s.temperatures.find((t) => t.id === action.id);
      check(log, 'Relevé introuvable.');
      const reason = text(action.reason, 300);
      check(reason.length >= 5, 'Précisez le motif de la correction (5 caractères minimum).');
      const before = { readings: log!.readings, note: log!.note };
      Object.assign(log!, temperatureValues(s, action, before));
      log!.corrections = [...(log!.corrections ?? []), { at, actor, reason, before }];
      message = `Relevé du ${log!.date.split('-').reverse().join('/')} corrigé par ${actor} : ${reason}`;
      break;
    }
    case 'equipment.save': {
      const input = action.equipment;
      check(input && typeof input === 'object', 'Machine invalide.');
      const name = text(input.name, 40);
      check(['positive', 'negative'].includes(input.kind), 'Type de machine invalide.');
      const max = degrees(input.max);
      const min = input.min === undefined ? undefined : degrees(input.min);
      check(min === undefined || min < max, 'Le minimum doit être inférieur au maximum.');
      check(
        !s.equipment.some((e) => e.active && e.id !== action.id && sameName(e.name, name)),
        'Une machine porte déjà ce nom.',
      );
      const values = { name, kind: input.kind, max };
      if (action.id) {
        const e = s.equipment.find((e) => e.id === action.id && e.active);
        check(e, 'Machine introuvable.');
        Object.assign(e!, values);
        if (min === undefined) delete e!.min;
        else e!.min = min;
      } else {
        check(s.equipment.filter((e) => e.active).length < 30, 'Nombre maximal de machines atteint.');
        s.equipment.push({
          id: crypto.randomUUID(),
          ...values,
          ...(min === undefined ? {} : { min }),
          active: true,
        });
      }
      message = `Machine ${action.id ? 'modifiée' : 'ajoutée'} : ${name}`;
      break;
    }
    case 'equipment.archive': {
      const e = s.equipment.find((e) => e.id === action.id && e.active);
      check(e, 'Machine introuvable.');
      e!.active = false;
      message = `Machine retirée : ${e!.name} · ses relevés sont conservés`;
      break;
    }
    default:
      throw new ValidationError('Action inconnue.');
  }
  s.audit.unshift({ id: crypto.randomUUID(), text: message, at });
  s.audit = s.audit.slice(0, 300);
  s.stockMoves = s.stockMoves.slice(0, MAX_STOCK_MOVES);
  return s;
}
/** What the manager's browser receives: never a code, nor a digest of one. */
export function publicState(s: State): State {
  return {
    ...s,
    employees: s.employees.map(({ pinHash: _h, pinIndex: _i, ...e }) => ({
      ...e,
      pinStatus: pinStatus({ ...e, pinHash: _h, pinIndex: _i }),
    })),
    requestIds: [],
  };
}
export async function initialState(): Promise<State> {
  return {
    entries: [],
    employees: [],
    shifts: [],
    notes: [],
    audit: [],
    stock: [],
    stockMoves: [],
    orders: [],
    temperatures: [],
    equipment: structuredClone(DEFAULT_EQUIPMENT),
    clockPhoto: 'always',
    goal: 0,
    requestIds: [],
  };
}
