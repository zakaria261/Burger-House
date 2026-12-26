'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CircleCheck,
  Copy,
  KeyRound,
  MonitorSmartphone,
  Pencil,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { Action, Employee, Shift, Snapshot, State } from '@/lib/model';
import { parisCandidates, parisInput } from '@/lib/paris-time';
import { detectAnomalies, type Anomaly } from '@/lib/anomalies';
import { haptic } from '@/lib/native';

const PARIS = 'Europe/Paris';
const dateTime = (value: string) =>
  new Intl.DateTimeFormat('fr-FR', {
    timeZone: PARIS,
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
const day = (value: string) =>
  new Intl.DateTimeFormat('fr-FR', { timeZone: PARIS, day: 'numeric', month: 'long', year: 'numeric' }).format(
    new Date(value),
  );

async function teamFetch<T>(path: string, body?: Record<string, unknown>): Promise<T> {
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Action impossible pour le moment.');
  return data as T;
}

/** What the manager sees about an employee's clock-in access (never the code itself). */
export function accessStatus(e: Employee): { label: string; tone: 'ok' | 'warn' | 'off' } {
  if (e.clockDisabled) return { label: 'Pointage désactivé', tone: 'off' };
  if (e.pinStatus === 'active') return { label: 'Code actif', tone: 'ok' };
  if (e.pinStatus === 'legacy') return { label: 'Code à renouveler', tone: 'warn' };
  return { label: 'Aucun code', tone: 'warn' };
}

export function lastClock(state: State, employeeId: string) {
  let last: { at: string; label: string; source: string } | null = null;
  for (const s of state.shifts) {
    if (s.employeeId !== employeeId) continue;
    const entries = s.log?.length
      ? s.log.map((l) => ({ at: l.at, event: l.event, source: l.source }))
      : [
          { at: s.startedAt, event: 'in', source: '' },
          ...(s.endedAt ? [{ at: s.endedAt, event: 'out', source: '' }] : []),
        ];
    for (const l of entries)
      if (!last || l.at > last.at)
        last = {
          at: l.at,
          label: { in: 'Arrivée', pause: 'Pause', resume: 'Reprise', out: 'Départ' }[l.event] ?? l.event,
          source: l.source === 'terminal' ? 'terminal' : l.source === 'manager' ? 'responsable' : '',
        };
  }
  return last;
}

/** Sheet content: generate / revoke the personal code, toggle clock-in, remove. */
export function EmployeeAccess({
  employee,
  welcome,
  onSnapshot,
  mutate,
  onRemove,
  busy,
  error,
  unavailable,
}: {
  employee: Employee;
  welcome?: boolean;
  onSnapshot: (data: Snapshot) => void;
  mutate: (action: Action, closeAfter?: boolean) => Promise<boolean>;
  onRemove: () => void;
  busy: boolean;
  error: string;
  unavailable: boolean;
}) {
  const [pin, setPin] = useState('');
  const [working, setWorking] = useState(false);
  const [localError, setLocalError] = useState('');
  const [copied, setCopied] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const status = accessStatus(employee);

  async function generate() {
    setWorking(true);
    setLocalError('');
    try {
      const data = await teamFetch<{ pin: string } & Snapshot>('/api/team/pin', {
        employeeId: employee.id,
      });
      onSnapshot({ state: data.state, revision: data.revision });
      setPin(data.pin);
      haptic('success');
    } catch (e) {
      haptic('error');
      setLocalError(e instanceof Error ? e.message : 'Génération impossible.');
    } finally {
      setWorking(false);
    }
  }

  if (pin)
    return (
      <div className="access-sheet">
        <div className="pin-reveal" aria-live="polite">
          <span>Code personnel de {employee.name.split(' ')[0]}</span>
          <strong>
            {pin.slice(0, Math.ceil(pin.length / 2))} {pin.slice(Math.ceil(pin.length / 2))}
          </strong>
          <button
            className="text-button"
            onClick={() => {
              void navigator.clipboard?.writeText(pin).then(() => setCopied(true));
            }}
          >
            <Copy size={14} /> {copied ? 'Copié' : 'Copier'}
          </button>
        </div>
        <div className="info-box">
          <ShieldAlert size={18} />
          <p>
            Remettez ce code au salarié en main propre. <strong>Il ne sera plus jamais affiché</strong>{' '}
            : seule une empreinte chiffrée est conservée. En cas d’oubli, générez-en un nouveau.
          </p>
        </div>
        <button className="button button-primary full" onClick={() => setPin('')}>
          C’est noté
        </button>
      </div>
    );

  return (
    <div className="access-sheet">
      {welcome && (
        <p className="access-welcome">
          <CircleCheck size={18} /> {employee.name} fait partie de l’équipe. Générez maintenant son
          code de pointage.
        </p>
      )}
      <div className="access-row">
        <div>
          <span>Code de pointage</span>
          <strong className={`access-pill tone-${status.tone}`}>{status.label}</strong>
          {employee.pinSetAt && <small>Généré le {day(employee.pinSetAt)}</small>}
          {employee.pinStatus === 'legacy' && (
            <small>Ancien code : les codes ont maintenant 4 chiffres, générez-en un nouveau.</small>
          )}
        </div>
        <button
          className="button button-primary"
          disabled={working || busy || unavailable || employee.clockDisabled}
          onClick={() => void generate()}
        >
          <KeyRound size={16} />
          {working ? 'Génération…' : employee.pinStatus === 'none' ? 'Générer' : 'Réinitialiser'}
        </button>
      </div>
      {employee.pinStatus !== 'none' &&
        (confirmRevoke ? (
          <div className="access-confirm">
            <p>Le code ne fonctionnera plus sur aucun terminal.</p>
            <button className="button button-secondary" onClick={() => setConfirmRevoke(false)}>
              Annuler
            </button>
            <button
              className="button button-danger"
              disabled={busy || unavailable}
              onClick={async () => {
                if (await mutate({ type: 'employee.pin.revoke', id: employee.id }, false))
                  setConfirmRevoke(false);
              }}
            >
              Révoquer
            </button>
          </div>
        ) : (
          <button
            className="text-button access-link"
            disabled={busy || unavailable}
            onClick={() => setConfirmRevoke(true)}
          >
            <Ban size={15} /> Révoquer le code
          </button>
        ))}
      <label className="access-toggle">
        <span>
          Autoriser le pointage
          <small>Désactivé, le salarié ne peut plus pointer, même avec un code valide.</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={!employee.clockDisabled}
          disabled={busy || unavailable}
          onChange={(e) =>
            void mutate(
              { type: 'employee.clock.access', id: employee.id, enabled: e.target.checked },
              false,
            )
          }
        />
      </label>
      {(localError || error) && <p className="form-error">{localError || error}</p>}
      <button
        className="text-button access-link access-remove"
        disabled={busy || unavailable}
        onClick={onRemove}
      >
        <Trash2 size={15} /> Supprimer ce salarié
      </button>
    </div>
  );
}

/** Two ways to remove someone: keep the hours (a real departure) or erase everything (a test). */
export function RemoveEmployee({
  employee,
  shifts,
  mutate,
  onSnapshot,
  onErased,
  busy,
  error,
  unavailable,
}: {
  employee: Employee;
  shifts: Shift[];
  mutate: (action: Action) => Promise<boolean>;
  onSnapshot: (data: Snapshot) => void;
  onErased: () => void;
  busy: boolean;
  error: string;
  unavailable: boolean;
}) {
  const [erase, setErase] = useState(!employee.active);
  const [name, setName] = useState('');
  const [end, setEnd] = useState('');
  const [working, setWorking] = useState(false);
  const [localError, setLocalError] = useState('');
  const open = shifts.find((s) => !s.endedAt);
  const needsEnd = !erase && !!open && !open.pauseStartedAt;
  const same = (v: string) => v.trim().replace(/\s+/g, ' ').toLocaleLowerCase('fr');
  const waiting = busy || working;

  async function submit() {
    setLocalError('');
    if (!erase) {
      const endedAt = needsEnd ? parisCandidates(end).at(-1) : undefined;
      if (needsEnd && !endedAt) return setLocalError('Indiquez l’heure de fin de son service.');
      await mutate({ type: 'employee.archive', id: employee.id, ...(endedAt ? { endedAt } : {}) });
      return;
    }
    setWorking(true);
    try {
      const data = await teamFetch<Snapshot>('/api/team/employee-delete', {
        employeeId: employee.id,
        confirmation: name,
      });
      onSnapshot({ state: data.state, revision: data.revision });
      haptic('success');
      onErased();
    } catch (e) {
      haptic('error');
      setLocalError(e instanceof Error ? e.message : 'Suppression impossible.');
      setWorking(false);
    }
  }

  return (
    <form
      className="access-sheet"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {employee.active && (
        <fieldset className="remove-choices">
          <legend>Que faire de ses heures ?</legend>
          <label>
            <input type="radio" name="mode" checked={!erase} onChange={() => setErase(false)} />
            <span>
              <strong>Retirer de l’équipe et garder ses heures</strong>
              <small>
                Pour un vrai salarié qui part. Son code ne marche plus, ses heures restent dans
                l’historique et les exports.
              </small>
            </span>
          </label>
          <label className="choice-erase">
            <input type="radio" name="mode" checked={erase} onChange={() => setErase(true)} />
            <span>
              <strong>Tout effacer</strong>
              <small>Pour un test ou une erreur. Sa fiche, ses heures et ses photos disparaissent.</small>
            </span>
          </label>
        </fieldset>
      )}
      {!erase && open?.pauseStartedAt && (
        <p className="remove-note">
          Son service ouvert depuis le {dateTime(open.startedAt)} sera terminé au début de sa pause,
          le {dateTime(open.pauseStartedAt)}. Vous pourrez corriger l’horaire dans l’historique.
        </p>
      )}
      {needsEnd && (
        <label className="remove-field">
          Son service est ouvert depuis le {dateTime(open!.startedAt)}. À quelle heure s’est-il
          terminé ?
          <input
            type="datetime-local"
            min={parisInput(open!.startedAt)}
            max={parisInput(new Date())}
            value={end}
            onChange={(e) => setEnd(e.target.value)}
            required
          />
        </label>
      )}
      {erase && (
        <>
          <div className="info-box remove-warning">
            <AlertTriangle size={18} />
            <p>
              {shifts.length
                ? `${shifts.length} pointage${shifts.length > 1 ? 's' : ''} et les photos associées seront perdus, sans retour possible. `
                : 'Cette suppression est sans retour possible. '}
              Les heures d’un vrai salarié doivent être conservées (en général 3 ans).
            </p>
          </div>
          <label className="remove-field">
            <span>
              Pour confirmer, écrivez <strong>{employee.name}</strong>
            </span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="off"
              autoCapitalize="words"
              maxLength={120}
              required
            />
          </label>
        </>
      )}
      {(localError || error) && <p className="form-error">{localError || error}</p>}
      <button
        className={`button full ${erase ? 'button-danger' : 'button-dark'}`}
        disabled={waiting || unavailable || (erase && same(name) !== same(employee.name))}
      >
        {waiting ? 'Suppression…' : erase ? 'Effacer définitivement' : 'Retirer de l’équipe'}
      </button>
    </form>
  );
}

type TerminalRow = {
  id: string;
  name: string;
  status: 'active' | 'revoked';
  connectedAt: string | null;
  lastSeenAt: string | null;
  revokedAt: string | null;
};
/** A tablet opened less than this long ago is in use; the others are set apart, never hidden. */
const UNUSED_AFTER_MS = 30 * 24 * 3600 * 1000;
type JournalRow = {
  id: string;
  at: string;
  outcome: string;
  source: string;
  event: string | null;
  employeeId: string | null;
  terminal: string | null;
  actor: string | null;
  detail: string | null;
};
const OUTCOMES: Record<string, [string, 'ok' | 'warn' | 'bad' | 'info']> = {
  ok: ['Pointage enregistré', 'ok'],
  ok_no_photo: ['Pointage enregistré sans photo', 'warn'],
  terminal_connected: ['Nouvelle tablette connectée', 'info'],
  identified: ['Salarié identifié', 'info'],
  pin_invalid: ['Code incorrect', 'warn'],
  pin_ambiguous: ['Ancien code partagé par plusieurs salariés', 'warn'],
  locked: ['Terminal bloqué temporairement', 'bad'],
  bruteforce_suspected: ['Trop d’essais : saisie bloquée', 'bad'],
  refused: ['Pointage refusé', 'warn'],
  access_disabled: ['Pointage désactivé pour ce salarié', 'warn'],
  access_revoked: ['Accès retiré', 'warn'],
  session_invalid: ['Session expirée', 'info'],
  // Kept for the events recorded by the former pairing system.
  signature_invalid: ['Signature du terminal invalide', 'bad'],
  terminal_denied: ['Appareil non autorisé', 'bad'],
  network_denied: ['Réseau non autorisé', 'bad'],
  terminal_requested: ['Demande d’autorisation', 'info'],
  terminal_approved: ['Terminal autorisé', 'ok'],
  terminal_renewed: ['Terminal renouvelé', 'ok'],
  terminal_revoked: ['Terminal révoqué', 'warn'],
  pairing_failed: ['Code d’appairage incorrect', 'warn'],
  pin_reset: ['Nouveau code généré', 'info'],
  employee_deleted: ['Salarié effacé définitivement', 'warn'],
};
const EVENTS: Record<string, string> = { in: 'arrivée', pause: 'pause', resume: 'reprise', out: 'départ' };
/** Terminals, anomalies and the clock journal, in the Team tab. */
export function TeamSecurity({
  state,
  now,
  unavailable,
  onCorrect,
}: {
  state: State;
  now: number;
  unavailable: boolean;
  onCorrect: (shiftId: string) => void;
}) {
  const [terminals, setTerminals] = useState<TerminalRow[] | null>(null);
  const [networkRule, setNetworkRule] = useState(false);
  const [journal, setJournal] = useState<JournalRow[] | null>(null);
  const [error, setError] = useState('');
  const [rename, setRename] = useState<{ id: string; name: string } | null>(null);
  const [working, setWorking] = useState('');
  const [showReviewed, setShowReviewed] = useState(false);
  const [journalOpen, setJournalOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const [t, j] = await Promise.all([
        teamFetch<{ terminals: TerminalRow[]; networkRule: boolean }>('/api/team/terminals'),
        teamFetch<{ journal: JournalRow[] }>('/api/team/journal'),
      ]);
      setTerminals(t.terminals);
      setNetworkRule(t.networkRule);
      setJournal(j.journal);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Chargement impossible.');
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 30000);
    return () => clearInterval(timer);
  }, [load]);

  async function terminalOp(body: Record<string, unknown>) {
    setWorking(String(body.id));
    setError('');
    try {
      await teamFetch('/api/team/terminal', body);
      haptic('success');
      setRename(null);
      await load();
    } catch (e) {
      haptic('error');
      setError(e instanceof Error ? e.message : 'Action impossible.');
    } finally {
      setWorking('');
    }
  }

  const names = useMemo(() => new Map(state.employees.map((e) => [e.id, e.name])), [state.employees]);
  const anomalies = useMemo(() => detectAnomalies(state, now), [state, now]);
  const open = anomalies.filter((a) => !a.reviewed);
  const shown = showReviewed ? anomalies : open;

  const inUse = (t: TerminalRow) =>
    t.status === 'active' && !!t.lastSeenAt && now - Date.parse(t.lastSeenAt) < UNUSED_AFTER_MS;
  const used = terminals?.filter(inUse) ?? [];
  const unused = terminals?.filter((t) => !inUse(t)) ?? [];
  const row = (t: TerminalRow) => (
    <li key={t.id} className={`terminal-row terminal-${t.status}`}>
      <MonitorSmartphone size={20} />
      <div>
        <strong>{t.name}</strong>
        <small>
          {t.status === 'revoked'
            ? `Déconnectée${t.revokedAt ? ` le ${dateTime(t.revokedAt)}` : ''}`
            : [
                t.connectedAt ? `Connectée le ${dateTime(t.connectedAt)}` : '',
                t.lastSeenAt ? `utilisée le ${dateTime(t.lastSeenAt)}` : '',
              ]
                .filter(Boolean)
                .join(' · ')}
        </small>
        {rename?.id === t.id && (
          <form
            className="terminal-rename"
            onSubmit={(e) => {
              e.preventDefault();
              void terminalOp({ id: t.id, op: 'rename', name: rename.name });
            }}
          >
            <input
              aria-label="Nom de la tablette"
              maxLength={40}
              value={rename.name}
              onChange={(e) => setRename({ id: t.id, name: e.target.value })}
              autoFocus
            />
            <button
              className="button button-primary"
              disabled={working === t.id || rename.name.trim().length < 2}
            >
              Enregistrer
            </button>
            <button type="button" className="text-button" onClick={() => setRename(null)}>
              Annuler
            </button>
          </form>
        )}
      </div>
      <span className={`access-pill tone-${t.status === 'active' ? 'ok' : 'off'}`}>
        {t.status === 'active' ? 'Connectée' : 'Déconnectée'}
      </span>
      {t.status === 'active' && rename?.id !== t.id && (
        <div className="terminal-actions">
          <button
            className="button button-secondary"
            disabled={unavailable}
            onClick={() => setRename({ id: t.id, name: t.name })}
          >
            Renommer
          </button>
          <button
            className="button button-secondary danger-text"
            disabled={unavailable || working === t.id}
            onClick={() => {
              if (
                confirm(
                  `Déconnecter « ${t.name} » ? Il faudra le code envoyé par e-mail pour la remettre en service.`,
                )
              )
                void terminalOp({ id: t.id, op: 'revoke' });
            }}
          >
            Déconnecter
          </button>
        </div>
      )}
    </li>
  );

  return (
    <div className="security-grid">
      <section className="panel security-panel">
        <header className="panel-header">
          <div>
            <h2>Tablettes de pointage</h2>
            <p>
              La tablette se connecte une seule fois avec l’adresse e-mail du restaurant, puis reste
              connectée.
              {networkRule ? ' Le réseau du restaurant est exigé.' : ''}
            </p>
          </div>
          <button className="icon-button" aria-label="Actualiser" onClick={() => void load()}>
            <RefreshCw size={16} />
          </button>
        </header>
        {error && <p className="form-error">{error}</p>}
        {terminals === null && !error && <p className="security-empty">Chargement…</p>}
        {terminals && !used.length && (
          <p className="security-empty">
            Aucune tablette utilisée ces 30 derniers jours. Ouvrez l’application dessus et
            connectez-la avec l’adresse e-mail du compte Pointage.
          </p>
        )}
        {!!used.length && <ul className="terminal-list">{used.map(row)}</ul>}
        {!!unused.length && (
          <details className="terminal-old">
            <summary>Anciennes connexions ({unused.length})</summary>
            <p>
              Elles ne servent plus. Vous pouvez les déconnecter sans effet sur la tablette utilisée.
            </p>
            <ul className="terminal-list">{unused.map(row)}</ul>
          </details>
        )}
      </section>

      <section className="panel security-panel">
        <header className="panel-header">
          <div>
            <h2>Anomalies de pointage</h2>
            <p>Rien n’est corrigé automatiquement : vérifiez puis corrigez avec un motif.</p>
          </div>
          {anomalies.length > open.length && (
            <button className="text-button" onClick={() => setShowReviewed((v) => !v)}>
              {showReviewed ? 'Masquer les corrigées' : `Corrigées (${anomalies.length - open.length})`}
            </button>
          )}
        </header>
        {!shown.length ? (
          <p className="security-empty">
            <ShieldCheck size={16} /> Aucune anomalie à vérifier sur les 120 derniers jours.
          </p>
        ) : (
          <ul className="anomaly-list">
            {shown.map((a: Anomaly) => (
              <li key={a.id} className={`anomaly-row severity-${a.severity} ${a.reviewed ? 'reviewed' : ''}`}>
                <AlertTriangle size={18} />
                <div>
                  <strong>
                    {a.title} · {names.get(a.employeeId) ?? 'Salarié'}
                  </strong>
                  <small>
                    {dateTime(a.at)} · {a.detail}
                    {a.reviewed ? ' · corrigé' : ''}
                  </small>
                </div>
                <button
                  className="button button-secondary"
                  disabled={unavailable}
                  onClick={() => onCorrect(a.shiftId)}
                >
                  <Pencil size={14} /> Corriger
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel security-panel security-journal">
        <header className="panel-header">
          <div>
            <h2>Journal de pointage</h2>
            <p>Tentatives, pointages et opérations sur les tablettes. Aucun code n’y figure.</p>
          </div>
          <button className="text-button" onClick={() => setJournalOpen((v) => !v)}>
            {journalOpen ? 'Réduire' : 'Afficher'}
          </button>
        </header>
        {journalOpen &&
          (journal === null ? (
            <p className="security-empty">Chargement…</p>
          ) : !journal.length ? (
            <p className="security-empty">Aucun événement pour le moment.</p>
          ) : (
            <ul className="journal-list">
              {journal.map((j) => {
                const [label, tone] = OUTCOMES[j.outcome] ?? [j.outcome, 'info'];
                return (
                  <li key={j.id}>
                    <i className={`journal-dot tone-${tone}`} />
                    <span>
                      <strong>
                        {label}
                        {j.event ? ` · ${EVENTS[j.event] ?? j.event}` : ''}
                      </strong>
                      <small>
                        {[
                          j.employeeId ? (names.get(j.employeeId) ?? 'Salarié supprimé') : null,
                          j.terminal,
                          j.source === 'admin' && j.actor ? 'responsable' : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    </span>
                    <time>{dateTime(j.at)}</time>
                  </li>
                );
              })}
            </ul>
          ))}
      </section>
    </div>
  );
}
