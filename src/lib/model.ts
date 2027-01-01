export type Mode = 'live';
/** Changes with the shape of the state, so a cached copy from an older version is never reused. */
export const STATE_VERSION = 5;
export type Period = 'day' | 'month' | 'year';
export type Tab = 'overview' | 'ledger' | 'inventory' | 'team' | 'temperatures' | 'settings';
export const INCOME_CATEGORIES = ['CB', 'Mypos', 'Espèces', 'Uber'] as const;
export type IncomeChannel = (typeof INCOME_CATEGORIES)[number];
export const LEGACY_INCOME_CATEGORIES = ['Sur place', 'À emporter', 'Livraison'] as const;
export const CATEGORIES = [
  'Salaires',
  'Ingrédients',
  'Emballages',
  'Loyer & charges',
  'Énergie',
  'Équipement',
  'Gfd',
  'Gasoil',
  'Carrefour',
  'Autres',
] as const;
export const PAYMENTS = ['Carte bancaire', 'Espèces', 'Plateforme', 'Virement'] as const;
export type Entry = {
  id: string;
  type: 'income' | 'expense';
  title: string;
  amount: number;
  category: string;
  payment: string;
  date: string;
  supplier: string;
  note: string;
  items: { name: string; quantity: number; unitPrice: number }[];
  createdAt: string;
  voidedAt?: string;
};
export type Employee = {
  id: string;
  name: string;
  role: string;
  color: string;
  hourlyCost: number;
  active: boolean;
  /** Legacy PBKDF2 digest (first versions). Never sent to the browser. */
  pinHash?: string;
  /** HMAC-SHA-256 of the code with the server secret PIN_PEPPER. Never sent to the browser. */
  pinIndex?: string;
  pinSetAt?: string;
  /** Length of the current code: codes of a former length must be renewed. */
  pinDigits?: number;
  /** Computed for the browser only: the digests themselves are stripped. */
  pinStatus?: 'active' | 'legacy' | 'none';
  /** The manager can suspend clocking without archiving the employee. */
  clockDisabled?: boolean;
};
export const CLOCK_EVENTS = ['in', 'pause', 'resume', 'out'] as const;
export type ClockEvent = (typeof CLOCK_EVENTS)[number];
/** Traceability of each clock event; timestamps are always set by the server. */
export type ClockLog = {
  event: ClockEvent;
  at: string;
  source: 'terminal' | 'manager';
  terminalId?: string;
  requestId?: string;
  actor?: string;
  /** Picture taken by the tablet at this event (manager only, see CLOCK_PHOTO_DAYS). */
  photoId?: string;
  /** A picture was expected but the camera was not available. */
  photoMissing?: true;
};
export type ShiftTimes = {
  startedAt: string;
  endedAt?: string;
  pauseStartedAt?: string;
  pauseMs: number;
};
export type ShiftCorrection = {
  at: string;
  actor: string;
  reason: string;
  before: ShiftTimes | null;
  after: ShiftTimes;
};
export type Shift = {
  id: string;
  employeeId: string;
  startedAt: string;
  endedAt?: string;
  pauseStartedAt?: string;
  pauseMs: number;
  corrections?: ShiftCorrection[];
  log?: ClockLog[];
};
export type Note = {
  id: string;
  title: string;
  body: string;
  category: 'Service' | 'À commander' | 'Équipe';
  done: boolean;
  createdAt: string;
};
export type Audit = { id: string; text: string; at: string };
export const STOCK_CATEGORIES = [
  'Viandes',
  'Pains',
  'Fromages',
  'Légumes & fruits',
  'Sauces & condiments',
  'Frites & surgelés',
  'Boissons',
  'Desserts',
  'Emballages',
  'Hygiène & entretien',
  'Épicerie',
  'Autres',
] as const;
export const STOCK_UNITS = [
  'pièce',
  'kg',
  'g',
  'L',
  'cl',
  'carton',
  'sachet',
  'boîte',
  'bouteille',
  'canette',
  'paquet',
  'rouleau',
  'pack',
  'seau',
] as const;
export const STOCK_ZONES = [
  'Chambre froide',
  'Frigo',
  'Congélateur',
  'Réserve sèche',
  'Boissons',
  'Cuisine',
] as const;
export const LOSS_REASONS = [
  'Périmé',
  'Abîmé',
  'Erreur de préparation',
  'Repas du personnel',
  'Offert',
  'Autre',
] as const;
export type StockItemInput = {
  name: string;
  category: string;
  unit: string;
  zone: string;
  supplier: string;
  /** Alert threshold: at or below this quantity the item must be ordered. */
  minQuantity: number;
  /** Target quantity after a delivery (par level). */
  parQuantity: number;
  /** Cost of one unit, in cents. */
  unitCost: number;
  /** Closest use-by date of the stock on hand (YYYY-MM-DD). */
  expiresAt?: string;
  /** Units per supplier pack (carton, colis): orders are rounded to whole packs. */
  packSize?: number;
  /** Supplier reference, to find the product quickly on the ordering site. */
  ref?: string;
};
export type StockItem = StockItemInput & {
  id: string;
  quantity: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  lastCountedAt?: string;
  photoId?: string;
};
export type PurchaseOrder = {
  id: string;
  supplier: string;
  lines: { itemId: string; name: string; unit: string; quantity: number }[];
  /** Days of service the order is meant to cover (Tuesday to Sunday = 6). */
  coverDays: number;
  status: 'placed' | 'received' | 'cancelled';
  placedAt: string;
  actor: string;
  receivedAt?: string;
  /** Lines delivered short at reception: ordered minus received. */
  missing?: { itemId: string; name: string; unit: string; quantity: number }[];
};
export type StockMoveKind = 'in' | 'out' | 'loss' | 'count';
export type StockMove = {
  id: string;
  itemId: string;
  kind: StockMoveKind;
  /** Signed quantity change. */
  delta: number;
  /** Quantity after the movement. */
  after: number;
  /** Unit cost in cents at the time of the movement. */
  unitCost: number;
  reason: string;
  batchId?: string;
  entryId?: string;
  actor: string;
  at: string;
};
export type EquipmentKind = 'positive' | 'negative';
export type EquipmentInput = {
  name: string;
  kind: EquipmentKind;
  /** Highest accepted temperature, in °C. */
  max: number;
  /** Lowest accepted temperature (fridges only: below it, food freezes). */
  min?: number;
};
export type Equipment = EquipmentInput & { id: string; active: boolean };
/** Same machines, same order as the restaurant's former Excel sheet. */
export const DEFAULT_EQUIPMENT: Equipment[] = [
  ['double', 'Double', 'positive'],
  ['table-pizza', 'Table à pizza', 'positive'],
  ['table-tacos', 'Table à tacos', 'positive'],
  ['table-tiroir', 'Table tiroir', 'negative'],
  ['table-2-portes', 'Table 2 portes', 'negative'],
  ['congelateur-cave', 'Congélateur cave', 'negative'],
  ['congelateur-haut', 'Congélateur haut', 'negative'],
].map(([id, name, kind]) =>
  kind === 'positive'
    ? { id, name, kind, min: 0, max: 4, active: true }
    : { id, name, kind: 'negative', max: -18, active: true },
);
export type TemperatureReading = { equipmentId: string; value: number };
export type TemperatureValues = { readings: TemperatureReading[]; note: string };
export type TemperatureLog = TemperatureValues & {
  id: string;
  /** Paris calendar day. */
  date: string;
  at: string;
  actor: string;
  employeeId?: string;
  source: 'terminal' | 'manager';
  corrections?: { at: string; actor: string; reason: string; before: TemperatureValues }[];
};
/** When the tablet takes a picture: at every event, now and then, or never. */
export const PHOTO_MODES = ['always', 'random', 'off'] as const;
export type PhotoMode = (typeof PHOTO_MODES)[number];
/** Clock-in pictures only serve to check recent events: they are deleted after this delay. */
export const CLOCK_PHOTO_DAYS = 7;
export type State = {
  entries: Entry[];
  employees: Employee[];
  shifts: Shift[];
  notes: Note[];
  audit: Audit[];
  stock: StockItem[];
  stockMoves: StockMove[];
  orders: PurchaseOrder[];
  temperatures: TemperatureLog[];
  equipment: Equipment[];
  clockPhoto: PhotoMode;
  goal: number;
  requestIds: string[];
};
export type Snapshot = { state: State; revision: number; user?: { email: string; name?: string } };
export type Action =
  | { type: 'entry.add'; entry: Omit<Entry, 'id' | 'createdAt' | 'voidedAt'> }
  | { type: 'entry.void'; id: string }
  /** The personal code is generated by the server afterwards (`pin` from older clients is ignored). */
  | { type: 'employee.add'; name: string; role: string; hourlyCost: number; pin?: string }
  /** `endedAt` closes a shift still running; a paused one ends when its pause began. */
  | { type: 'employee.archive'; id: string; endedAt?: string }
  /** Server only: photos and sessions are erased by the same transaction. */
  | { type: 'employee.delete'; id: string; confirmation: string }
  | { type: 'employee.pin.revoke'; id: string }
  | { type: 'employee.clock.access'; id: string; enabled: boolean }
  /** Server only: the digest of a code generated by /api/team/pin. */
  | { type: 'employee.pin.assign'; id: string; pinIndex: string }
  | { type: 'clock'; employeeId: string; pin: string; event: ClockEvent }
  /** Server only: identity comes from the terminal session opened with the personal code. */
  | {
      type: 'clock.terminal';
      employeeId: string;
      event: ClockEvent;
      terminalId: string;
      requestId: string;
      photoId?: string;
      photoMissing?: boolean;
    }
  | { type: 'clock.photo'; mode: PhotoMode }
  /** `date` lets the manager enter a day that was noted on paper. */
  | ({ type: 'temperature.add'; date?: string } & TemperatureValues)
  /** Server only: signed by the employee identified on the tablet. */
  | ({ type: 'temperature.terminal'; employeeId: string } & TemperatureValues)
  | ({ type: 'temperature.correct'; id: string; reason: string } & TemperatureValues)
  | { type: 'equipment.save'; id?: string; equipment: EquipmentInput }
  | { type: 'equipment.archive'; id: string }
  /** Server only: the picture itself is stored by the same transaction. */
  | { type: 'stock.photo'; itemId: string; photoId: string | null }
  | {
      type: 'shift.correct';
      id: string;
      startedAt: string;
      endedAt?: string;
      pauseMinutes: number;
      reason: string;
    }
  | {
      type: 'shift.add';
      employeeId: string;
      startedAt: string;
      endedAt?: string;
      pauseMinutes: number;
      reason: string;
    }
  | { type: 'note.add'; title: string; body: string; category: Note['category'] }
  | { type: 'note.toggle'; id: string }
  | { type: 'goal'; amount: number }
  | {
      type: 'income.day';
      date: string;
      amounts: Partial<Record<IncomeChannel, number>>;
      note?: string;
    }
  | { type: 'stock.item.save'; id?: string; item: StockItemInput; initialQuantity?: number }
  | { type: 'stock.items.import'; items: (StockItemInput & { quantity?: number })[] }
  | { type: 'stock.item.archive'; id: string }
  | { type: 'stock.items.archive'; ids: string[] }
  | {
      type: 'stock.move';
      itemId: string;
      kind: 'in' | 'out' | 'loss';
      quantity: number;
      reason?: string;
      unitCost?: number;
      expiresAt?: string;
    }
  | { type: 'stock.count'; lines: { itemId: string; quantity: number }[] }
  | {
      type: 'stock.order.place';
      supplier: string;
      coverDays: number;
      lines: { itemId: string; quantity: number }[];
    }
  | { type: 'stock.order.cancel'; id: string }
  | {
      type: 'stock.receive';
      supplier: string;
      date: string;
      lines: { itemId: string; quantity: number; unitCost: number; expiresAt?: string }[];
      expense?: { category: string; payment: string };
      note?: string;
      orderId?: string;
    };
/** Actions built by the server; /api/state refuses them from any client. */
export const SERVER_ONLY_ACTIONS: readonly Action['type'][] = [
  'employee.pin.assign',
  'employee.delete',
  'clock.terminal',
  'temperature.terminal',
  'stock.photo',
];
export const money = (cents: number, decimals = true) =>
  new Intl.NumberFormat('fr-FR', {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: decimals ? 2 : 0,
    minimumFractionDigits: decimals ? 2 : 0,
  }).format(cents / 100);
export function today(date = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Paris',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}
export function addDays(value: string, days: number) {
  const d = new Date(value + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function inPeriod(date: string, selected: string, period: Period) {
  return period === 'day'
    ? date === selected
    : period === 'month'
      ? date.slice(0, 7) === selected.slice(0, 7)
      : date.slice(0, 4) === selected.slice(0, 4);
}
export function totals(entries: Entry[]) {
  return entries
    .filter((e) => !e.voidedAt)
    .reduce(
      (a, e) => {
        a[e.type] += e.amount;
        return a;
      },
      { income: 0, expense: 0 },
    );
}
export function shiftMs(s: Shift, now = Date.now()) {
  const end = s.endedAt ? Date.parse(s.endedAt) : now;
  const currentPause = s.pauseStartedAt ? end - Date.parse(s.pauseStartedAt) : 0;
  return Math.max(0, end - Date.parse(s.startedAt) - s.pauseMs - currentPause);
}
export function duration(ms: number) {
  const m = Math.floor(ms / 60000);
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}
export function periodShiftMs(s: Shift, selected: string, period: Period, now = Date.now()) {
  const start =
    period === 'day'
      ? selected
      : period === 'month'
        ? selected.slice(0, 7) + '-01'
        : selected.slice(0, 4) + '-01-01';
  const finish =
    period === 'day'
      ? addDays(start, 1)
      : period === 'month'
        ? (() => {
            const d = new Date(start + 'T12:00:00Z');
            d.setUTCMonth(d.getUTCMonth() + 1);
            return d.toISOString().slice(0, 10);
          })()
        : `${Number(start.slice(0, 4)) + 1}-01-01`;
  // Work sessions are attributed to the Paris calendar day on which the shift starts.
  return today(new Date(s.startedAt)) >= start && today(new Date(s.startedAt)) < finish
    ? shiftMs(s, now)
    : 0;
}
export function csv(rows: (string | number)[][]) {
  return (
    '\uFEFF' +
    rows
      .map((row) =>
        row
          .map((v) => {
            const s = String(v);
            return '"' + (/^[=+@\-\t\r]/.test(s) ? "'" + s : s).replaceAll('"', '""') + '"';
          })
          .join(';'),
      )
      .join('\r\n')
  );
}
