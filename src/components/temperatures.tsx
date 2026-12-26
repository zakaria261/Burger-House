'use client';
import { useEffect, useMemo, useState, type ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Pencil,
  Plus,
  Printer,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import {
  csv,
  today,
  type Action,
  type Equipment,
  type State,
  type TemperatureLog,
} from '@/lib/model';
import {
  dayTemperatures,
  degreesText,
  formatTemperature,
  initials,
  monthDays,
  monthEquipment,
  outOfRange,
  parseTemperature,
  rangeText,
  shiftMonth,
} from '@/lib/temperatures';
import { Modal as Dialog, SegmentedControl } from './ui';
import { KIND_LABELS, TemperatureForm } from './temperature-form';
import { Symbol } from './symbols';

/** Opened above the whole app: the animated page would otherwise trap the window inside it. */
const Modal = (props: ComponentProps<typeof Dialog>) =>
  createPortal(<Dialog {...props} />, document.body);
const PARIS = 'Europe/Paris';
const format = (value: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('fr-FR', { timeZone: PARIS, ...options }).format(
    new Date(value.length === 10 ? value + 'T12:00:00Z' : value),
  );
const monthName = (month: string) => format(month + '-15', { month: 'long', year: 'numeric' });
const longDay = (date: string) => format(date, { weekday: 'long', day: 'numeric', month: 'long' });
const time = (value: string) => format(value, { hour: '2-digit', minute: '2-digit' });
const actorName = (actor: string) => (actor.includes('@') ? actor.split('@')[0] : actor);

const loadPdf = () => import('@/lib/temperature-pdf');
/** The record stays complete without its logo, e.g. on a poor connection. */
const loadLogo = () =>
  fetch('/logo-burger-house.jpg')
    .then((r) => (r.ok ? r.blob() : Promise.reject()))
    .then(
      (blob) =>
        new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        }),
    )
    .catch(() => undefined);

type Sheet =
  | null
  | { type: 'add'; date: string }
  | { type: 'day'; date: string }
  | { type: 'correct'; id: string }
  | { type: 'machines' }
  | { type: 'machine'; id?: string };
type Props = {
  state: State;
  mutate: (action: Action, closeAfter?: boolean) => Promise<boolean>;
  busy: boolean;
  error: string;
  clearError: () => void;
  unavailable: boolean;
  download: (name: string, content: string | Blob, type?: string) => void;
  onPrint: (month: string) => void;
};

export default function Temperatures({
  state,
  mutate,
  busy,
  error,
  clearError,
  unavailable,
  download,
  onPrint,
}: Props) {
  const now = today();
  const [month, setMonth] = useState(now.slice(0, 7));
  const [sheet, setSheet] = useState<Sheet>(null);
  const [pdf, setPdf] = useState<'' | 'working' | 'failed'>('');
  // Loaded ahead: iPhone and iPad only open the share sheet right after the tap.
  useEffect(() => {
    void loadPdf().catch(() => {});
  }, []);
  const machines = useMemo(() => monthEquipment(state, month), [state, month]);
  const days = useMemo(
    () => monthDays(month).map((d) => dayTemperatures(state, d)),
    [state, month],
  );
  const current = useMemo(() => dayTemperatures(state, now), [state, now]);
  const first = useMemo(
    () => state.temperatures.reduce((a, t) => (t.date < a ? t.date : a), '9999'),
    [state.temperatures],
  );
  const active = state.equipment.filter((e) => e.active);
  const forms = [
    ...active.filter((e) => e.kind === 'positive'),
    ...active.filter((e) => e.kind === 'negative'),
  ];
  const open = (s: Sheet) => {
    clearError();
    setSheet(s);
  };
  const close = () => open(null);
  const correcting =
    sheet?.type === 'correct' ? state.temperatures.find((t) => t.id === sheet.id) : undefined;

  async function exportPdf() {
    setPdf('working');
    try {
      const [{ temperaturePdf }, logo] = await Promise.all([loadPdf(), loadLogo()]);
      download(
        `burger-house-temperatures-${month}.pdf`,
        temperaturePdf(state, month, { logo }).output('blob'),
        'application/pdf',
      );
      setPdf('');
    } catch {
      setPdf('failed');
    }
  }
  function exportMonth() {
    download(
      `burger-house-temperatures-${month}.csv`,
      csv([
        ['Jour', ...machines.map((e) => `${e.name} (°C)`), 'Observations', 'Initiales'],
        ...days.flatMap((d) =>
          d.logs.length
            ? d.logs.map((l) => [
                `${d.date} ${time(l.at)}`,
                ...machines.map((e) => {
                  const v = l.readings.find((r) => r.equipmentId === e.id)?.value;
                  return v === undefined ? '' : String(v).replace('.', ',');
                }),
                l.note,
                initials(actorName(l.actor)),
              ])
            : [[d.date, ...machines.map(() => ''), '', '']],
        ),
      ]),
    );
  }

  return (
    <div className="temps">
      <section className="panel temps-today">
        <header className="panel-header">
          <div>
            <h2>Aujourd’hui</h2>
            <p>
              {current.logs.length
                ? `${current.logs.length} relevé${current.logs.length > 1 ? 's' : ''} · dernier à ${time(current.logs.at(-1)!.at)} par ${actorName(current.logs.at(-1)!.actor)}`
                : 'Aucun relevé pour le moment. L’équipe le fait depuis la tablette, après avoir pointé.'}
            </p>
          </div>
          <button
            className="button button-primary"
            disabled={unavailable || !active.length}
            onClick={() => open({ type: 'add', date: now })}
          >
            <Plus size={17} /> Faire un relevé
          </button>
        </header>
        <ul className="temps-machines">
          {forms.map((e) => {
            const values = current.values[e.id];
            const last = values?.at(-1);
            const alert = current.alerts.includes(e.id);
            return (
              <li key={e.id} className={last === undefined ? 'is-missing' : alert ? 'is-alert' : 'is-ok'}>
                <small>{e.name}</small>
                <strong>{last === undefined ? '—' : formatTemperature(last)}</strong>
                <span>
                  {last === undefined ? (
                    'À relever'
                  ) : alert ? (
                    <>
                      <AlertTriangle size={13} /> Hors norme
                    </>
                  ) : (
                    <>
                      <Check size={13} strokeWidth={3} /> Conforme
                    </>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
        {current.logs.some((l) => l.note) && (
          <div className="temps-notes">
            {current.logs
              .filter((l) => l.note)
              .map((l) => (
                <p key={l.id}>
                  <b>{time(l.at)}</b> {l.note}
                </p>
              ))}
          </div>
        )}
      </section>

      <section className="panel temps-month">
        <header className="panel-header">
          <div className="date-controls">
            <button className="icon-button" aria-label="Mois précédent" onClick={() => setMonth(shiftMonth(month, -1))}>
              <ChevronLeft size={17} />
            </button>
            <h2>{monthName(month)}</h2>
            <button
              className="icon-button"
              aria-label="Mois suivant"
              disabled={month >= now.slice(0, 7)}
              onClick={() => setMonth(shiftMonth(month, 1))}
            >
              <ChevronRight size={17} />
            </button>
          </div>
          <div className="temps-tools">
            <button className="button button-secondary" onClick={() => open({ type: 'machines' })}>
              <SlidersHorizontal size={16} /> Machines
            </button>
            <button className="button button-secondary" onClick={exportMonth}>
              <Download size={16} /> Excel
            </button>
            <button className="button button-secondary" onClick={() => onPrint(month)}>
              <Printer size={16} /> Imprimer
            </button>
            <button
              className="button button-primary"
              disabled={pdf === 'working'}
              onClick={() => void exportPdf()}
            >
              <FileText size={16} /> {pdf === 'working' ? 'Création…' : 'Exporter en PDF'}
            </button>
          </div>
        </header>
        {pdf === 'failed' && (
          <p className="form-error">Le PDF n’a pas pu être créé. Vérifiez la connexion et réessayez.</p>
        )}
        <div className="temps-scroll">
          <table className="temps-table">
            <TableHead machines={machines} />
            <tbody>
              {days.map((d) => {
                const future = d.date > now;
                const forgotten = !d.logs.length && d.date < now && d.date >= first;
                return (
                  <tr
                    key={d.date}
                    className={`${d.date === now ? 'is-today' : ''} ${future ? 'is-future' : ''} ${forgotten ? 'is-forgotten' : ''}`}
                    onClick={future ? undefined : () => open({ type: 'day', date: d.date })}
                  >
                    <th scope="row">
                      {future ? (
                        <span>{d.date.slice(8)}</span>
                      ) : (
                        <button aria-label={`Relevés du ${longDay(d.date)}`}>{d.date.slice(8)}</button>
                      )}
                      <small>{format(d.date, { weekday: 'short' })}</small>
                    </th>
                    {machines.map((e) => (
                      <td key={e.id}>
                        {d.values[e.id]?.map((v, i) => (
                          <span key={i} className={outOfRange(e, v) ? 'is-alert' : ''}>
                            {degreesText(v)}
                          </span>
                        ))}
                      </td>
                    ))}
                    <td className="temps-observation">
                      {forgotten
                        ? 'Pas de relevé'
                        : d.logs
                            .map((l) => l.note)
                            .filter(Boolean)
                            .join(' · ')}
                    </td>
                    <td className="temps-initials">
                      {[...new Set(d.logs.map((l) => initials(actorName(l.actor))))].join(', ')}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="footnote">
          Températures en °C. En rouge : hors de la plage réglée pour la machine. Touchez un jour
          pour voir le détail, ajouter un relevé noté sur papier ou corriger.
        </p>
      </section>

      {sheet?.type === 'add' && (
        <Modal
          title={sheet.date === now ? 'Relevé de température' : 'Relevé noté sur papier'}
          subtitle={longDay(sheet.date)}
          onClose={close}
        >
          <TemperatureForm
            equipment={forms}
            submitLabel="Enregistrer"
            busy={busy}
            error={error}
            disabled={unavailable}
            onDirty={clearError}
            onSubmit={async (values) => {
              const ok = await mutate(
                {
                  type: 'temperature.add',
                  ...(sheet.date === now ? {} : { date: sheet.date }),
                  ...values,
                },
                false,
              );
              if (ok) close();
            }}
          />
        </Modal>
      )}
      {sheet?.type === 'day' && (
        <Modal title={longDay(sheet.date)} subtitle="Relevés de la journée." onClose={close}>
          <DaySheet
            logs={dayTemperatures(state, sheet.date).logs}
            equipment={state.equipment}
            unavailable={unavailable || !active.length}
            onAdd={() => open({ type: 'add', date: sheet.date })}
            onCorrect={(id) => open({ type: 'correct', id })}
          />
        </Modal>
      )}
      {correcting && (
        <Modal
          title="Corriger le relevé"
          subtitle={`${longDay(correcting.date)} · ${time(correcting.at)} · l’ancienne valeur est conservée.`}
          onClose={close}
        >
          <TemperatureForm
            key={correcting.id}
            reason
            equipment={[
              ...forms,
              ...state.equipment.filter(
                (e) => !e.active && correcting.readings.some((r) => r.equipmentId === e.id),
              ),
            ]}
            initial={correcting}
            submitLabel="Enregistrer la correction"
            busy={busy}
            error={error}
            disabled={unavailable}
            onDirty={clearError}
            onSubmit={async (values, reason) => {
              if (
                await mutate(
                  { type: 'temperature.correct', id: correcting.id, reason, ...values },
                  false,
                )
              )
                open({ type: 'day', date: correcting.date });
            }}
          />
        </Modal>
      )}
      {sheet?.type === 'machines' && (
        <Modal
          title="Machines"
          subtitle="Les machines à relever et leur température normale."
          onClose={close}
        >
          <div className="temps-sheet">
            {(['positive', 'negative'] as const).map((kind) => (
              <div key={kind} className="temps-kind">
                <h3>{KIND_LABELS[kind]}</h3>
                {active
                  .filter((e) => e.kind === kind)
                  .map((e) => (
                    <button key={e.id} onClick={() => open({ type: 'machine', id: e.id })}>
                      <span>
                        <strong>{e.name}</strong>
                        <small>{rangeText(e)}</small>
                      </span>
                      <ChevronRight size={16} />
                    </button>
                  ))}
              </div>
            ))}
            <button
              className="button button-primary full"
              disabled={unavailable}
              onClick={() => open({ type: 'machine' })}
            >
              <Plus size={17} /> Ajouter une machine
            </button>
          </div>
        </Modal>
      )}
      {sheet?.type === 'machine' && (
        <Modal
          title={sheet.id ? 'Modifier la machine' : 'Nouvelle machine'}
          subtitle="Une température hors de cette plage déclenche une alerte."
          onClose={() => open({ type: 'machines' })}
        >
          <MachineForm
            machine={state.equipment.find((e) => e.id === sheet.id)}
            busy={busy}
            error={error}
            unavailable={unavailable}
            onSubmit={async (action) => {
              if (await mutate(action, false)) open({ type: 'machines' });
            }}
          />
        </Modal>
      )}
    </div>
  );
}

function TableHead({ machines }: { machines: Equipment[] }) {
  const count = (kind: Equipment['kind']) => machines.filter((e) => e.kind === kind).length;
  return (
    <thead>
      <tr>
        <th rowSpan={2} scope="col">
          Jour
        </th>
        {(['positive', 'negative'] as const).map(
          (kind) =>
            !!count(kind) && (
              <th key={kind} colSpan={count(kind)} scope="colgroup" className={`kind-${kind}`}>
                {KIND_LABELS[kind]}
              </th>
            ),
        )}
        <th rowSpan={2} scope="col">
          Observations
        </th>
        <th rowSpan={2} scope="col">
          Initiales
        </th>
      </tr>
      <tr>
        {machines.map((e) => (
          <th key={e.id} scope="col" className={`kind-${e.kind}`}>
            {e.name}
          </th>
        ))}
      </tr>
    </thead>
  );
}

function DaySheet({
  logs,
  equipment,
  unavailable,
  onAdd,
  onCorrect,
}: {
  logs: TemperatureLog[];
  equipment: Equipment[];
  unavailable: boolean;
  onAdd: () => void;
  onCorrect: (id: string) => void;
}) {
  const names = new Map(equipment.map((e) => [e.id, e]));
  return (
    <div className="temps-sheet">
      {!logs.length && <p className="muted">Aucun relevé ce jour-là.</p>}
      {logs.map((l) => (
        <article key={l.id} className="temps-log">
          <header>
            <strong>{time(l.at)}</strong>
            <span>
              {actorName(l.actor)} · {l.source === 'terminal' ? 'tablette' : 'responsable'}
              {today(new Date(l.at)) !== l.date
                ? ` · saisi le ${format(l.at, { day: 'numeric', month: 'short' })}`
                : ''}
            </span>
            <button
              className="icon-button"
              aria-label={`Corriger le relevé de ${time(l.at)}`}
              disabled={unavailable}
              onClick={() => onCorrect(l.id)}
            >
              <Pencil size={15} />
            </button>
          </header>
          <ul>
            {l.readings.map((r) => {
              const e = names.get(r.equipmentId);
              return (
                <li key={r.equipmentId} className={e && outOfRange(e, r.value) ? 'is-alert' : ''}>
                  <span>{e?.name ?? 'Machine'}</span>
                  <b>{formatTemperature(r.value)}</b>
                </li>
              );
            })}
          </ul>
          {l.note && <p>{l.note}</p>}
          {l.corrections?.map((c, i) => (
            <small key={i}>
              Corrigé le {format(c.at, { day: 'numeric', month: 'short' })} à {time(c.at)} :{' '}
              {c.reason}. Avant :{' '}
              {c.before.readings
                .map((r) => `${names.get(r.equipmentId)?.name ?? 'Machine'} ${formatTemperature(r.value)}`)
                .join(', ')}
            </small>
          ))}
        </article>
      ))}
      <button className="button button-secondary full" disabled={unavailable} onClick={onAdd}>
        <Plus size={17} /> Ajouter un relevé
      </button>
    </div>
  );
}

function MachineForm({
  machine,
  busy,
  error,
  unavailable,
  onSubmit,
}: {
  machine?: Equipment;
  busy: boolean;
  error: string;
  unavailable: boolean;
  onSubmit: (action: Action) => Promise<void>;
}) {
  const [name, setName] = useState(machine?.name ?? '');
  const [kind, setKind] = useState<Equipment['kind']>(machine?.kind ?? 'positive');
  const [min, setMin] = useState(
    machine ? (machine.min === undefined ? '' : degreesText(machine.min)) : '0',
  );
  const [max, setMax] = useState(degreesText(machine?.max ?? 4));
  const [localError, setLocalError] = useState('');
  const [confirm, setConfirm] = useState(false);
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        const high = parseTemperature(max);
        const low = min.trim() ? parseTemperature(min) : undefined;
        if (high === null || low === null)
          return setLocalError('Température mal saisie. Exemple : 4 ou -18.');
        setLocalError('');
        void onSubmit({
          type: 'equipment.save',
          id: machine?.id,
          equipment: { name, kind, max: high, ...(low === undefined ? {} : { min: low }) },
        });
      }}
    >
      <label>
        Nom
        <input
          value={name}
          maxLength={40}
          required
          placeholder="Ex. Vitrine boissons"
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <SegmentedControl
        label="Type de machine"
        options={[
          { value: 'positive', label: 'Positive (frigo)' },
          { value: 'negative', label: 'Négative (congélateur)' },
        ]}
        value={kind}
        onChange={(k) => {
          setKind(k);
          setMin(k === 'positive' ? '0' : '');
          setMax(k === 'positive' ? '4' : '−18');
        }}
      />
      <div className="form-grid">
        <label>
          Minimum (°C)
          <input value={min} placeholder="Aucun" onChange={(e) => setMin(e.target.value)} />
        </label>
        <label>
          Maximum (°C)
          <input value={max} required onChange={(e) => setMax(e.target.value)} />
        </label>
      </div>
      {(localError || error) && <p className="form-error">{localError || error}</p>}
      <button className="button button-primary full" disabled={busy || unavailable}>
        {busy ? 'Enregistrement…' : 'Enregistrer'}
      </button>
      {machine &&
        (confirm ? (
          <button
            type="button"
            className="button button-danger full"
            disabled={busy || unavailable}
            onClick={() => void onSubmit({ type: 'equipment.archive', id: machine.id })}
          >
            Retirer « {machine.name} » (ses relevés sont conservés)
          </button>
        ) : (
          <button type="button" className="text-button danger-text" onClick={() => setConfirm(true)}>
            <Trash2 size={15} /> Retirer cette machine
          </button>
        ))}
    </form>
  );
}

/** Today's readings on the summary page. */
export function TemperatureCard({ state, onOpen }: { state: State; onOpen: () => void }) {
  const d = dayTemperatures(state, today());
  const alerts = state.equipment.filter((e) => d.alerts.includes(e.id));
  return (
    <section className="panel stock-alert-card">
      <header className="panel-header">
        <div>
          <h2>Températures</h2>
          <p>
            {d.logs.length
              ? `Dernier relevé à ${time(d.logs.at(-1)!.at)} · ${actorName(d.logs.at(-1)!.actor)}`
              : 'Aucun relevé aujourd’hui'}
          </p>
        </div>
        <span className="sidebar-symbol sidebar-temperatures">
          <Symbol name="temperatures" size={18} filled />
        </span>
      </header>
      <div className="stock-alert-lines">
        <button onClick={onOpen} className={alerts.length || !d.logs.length ? 'is-warning' : ''}>
          {alerts.length || !d.logs.length ? <AlertTriangle size={16} /> : <Check size={16} />}
          <span>
            {alerts.length
              ? `Hors norme : ${alerts.map((e) => e.name).join(', ')}`
              : !d.logs.length
                ? 'Relevé du jour à faire'
                : d.missing.length
                  ? `Reste à relever : ${d.missing.map((e) => e.name).join(', ')}`
                  : 'Toutes les machines sont conformes'}
          </span>
          <ChevronRight size={14} />
        </button>
      </div>
    </section>
  );
}

/** A4 version of the monthly sheet, in the same layout as the former Excel file. */
export function PrintTemperatures({ state, month }: { state: State; month: string }) {
  const machines = monthEquipment(state, month);
  return (
    <div className="print-sheet print-temps" aria-hidden="true">
      <header>
        <img src="/logo-burger-house.jpg" alt="" />
        <div>
          <h1>Relevé des températures</h1>
          <p>Burger House · Saint-Rambert-d’Albon · {monthName(month)}</p>
        </div>
      </header>
      <table>
        <TableHead machines={machines} />
        <tbody>
          {monthDays(month).map((date) => {
            const d = dayTemperatures(state, date);
            return (
              <tr key={date}>
                <td>{date.slice(8)}</td>
                {machines.map((e) => (
                  <td key={e.id} className={d.alerts.includes(e.id) ? 'is-alert' : ''}>
                    {d.values[e.id]?.map(degreesText).join(' / ')}
                  </td>
                ))}
                <td>
                  {d.logs
                    .map((l) => l.note)
                    .filter(Boolean)
                    .join(' · ')}
                </td>
                <td>{[...new Set(d.logs.map((l) => initials(actorName(l.actor))))].join(', ')}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="print-note">
        Températures en °C, hors norme en gras souligné.{' '}
        {machines.map((e) => `${e.name} : ${rangeText(e)}`).join(' · ')}
      </p>
    </div>
  );
}
