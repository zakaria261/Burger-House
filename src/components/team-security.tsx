'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Ban,
  CircleCheck,
  Copy,
  KeyRound,
  MonitorSmartphone,
  Pencil,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { Action, Employee, Snapshot, State } from '@/lib/model';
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

/** Sheet content: generate / revoke the personal code, toggle clock-in, archive. */
export function EmployeeAccess({
  employee,
  welcome,
  onSnapshot,
  mutate,
  onArchive,
  archivable,
  busy,
  error,
  unavailable,
}: {
  employee: Employee;
  welcome?: boolean;
  onSnapshot: (data: Snapshot) => void;
  mutate: (action: Action, closeAfter?: boolean) => Promise<boolean>;
  onArchive: () => void;
  archivable: boolean;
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
            <small>Ancien code choisi à la main : renouvelez-le pour un code sûr à 6 chiffres.</small>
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
        className="text-button access-link access-archive"
        disabled={!archivable || unavailable}
        onClick={onArchive}
      >
        <Archive size={15} />
        {archivable ? 'Archiver ce salarié' : 'Terminez son service pour pouvoir l’archiver'}
      </button>
    </div>
  );
}

type TerminalRow = {
  id: string;
  name: string;
  status: 'pending' | 'active' | 'expired' | 'revoked';
  requestedAt: string;
  approvedAt: string | null;
  approvedBy: string | null;
  expiresAt: string | null;
  lastSeenAt: string | null;
  revokedAt: string | null;
  revokeReason: string | null;
  pairingExpiresAt: string | null;
  fingerprint: string;
};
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
  identified: ['Salarié identifié', 'info'],
  pin_invalid: ['Code incorrect', 'warn'],
  pin_ambiguous: ['Ancien code partagé par plusieurs salariés', 'warn'],
  locked: ['Terminal bloqué temporairement', 'bad'],
  bruteforce_suspected: ['Trop d’essais : saisie bloquée', 'bad'],
  refused: ['Pointage refusé', 'warn'],
  access_disabled: ['Pointage désactivé pour ce salarié', 'warn'],
  access_revoked: ['Accès retiré', 'warn'],
  session_invalid: ['Session expirée', 'info'],
  signature_invalid: ['Signature du terminal invalide', 'bad'],
  terminal_denied: ['Appareil non autorisé', 'bad'],
  network_denied: ['Réseau non autorisé', 'bad'],
  terminal_requested: ['Demande d’autorisation', 'info'],
  terminal_approved: ['Terminal autorisé', 'ok'],
  terminal_renewed: ['Terminal renouvelé', 'ok'],
  terminal_revoked: ['Terminal révoqué', 'warn'],
  pairing_failed: ['Code d’appairage incorrect', 'warn'],
  pin_reset: ['Nouveau code généré', 'info'],
};
const EVENTS: Record<string, string> = { in: 'arrivée', pause: 'pause', resume: 'reprise', out: 'départ' };
const TERMINAL_STATUS = {
  pending: ['En attente', 'warn'],
  active: ['Autorisé', 'ok'],
  expired: ['Expiré', 'warn'],
  revoked: ['Révoqué', 'off'],
} as const;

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
  const [validityDays, setValidityDays] = useState(180);
  const [networkRule, setNetworkRule] = useState(false);
  const [journal, setJournal] = useState<JournalRow[] | null>(null);
  const [error, setError] = useState('');
  const [approve, setApprove] = useState<{ id: string; code: string; name: string } | null>(null);
  const [working, setWorking] = useState('');
  const [showReviewed, setShowReviewed] = useState(false);
  const [journalOpen, setJournalOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const t = await teamFetch<{ terminals: TerminalRow[]; validityDays: number; networkRule: boolean }>(
        '/api/team/terminals',
      );
      setTerminals(t.terminals);
      setValidityDays(t.validityDays);
      setNetworkRule(t.networkRule);
      const j = await teamFetch<{ journal: JournalRow[] }>('/api/team/journal');
      setJournal(j.journal);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Chargement impossible.');
    }
  }, []);
  useEffect(() => {
    void load();
    // Pending requests appear without reloading the page.
    const timer = setInterval(() => void load(), 15000);
    return () => clearInterval(timer);
  }, [load]);

  async function terminalOp(body: Record<string, unknown>) {
    setWorking(String(body.id));
    setError('');
    try {
      await teamFetch('/api/team/terminal', body);
      haptic('success');
      setApprove(null);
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

  return (
    <div className="security-grid">
      <section className="panel security-panel">
        <header className="panel-header">
          <div>
            <h2>Terminaux de pointage</h2>
            <p>
              Seuls ces appareils, validés par vous, peuvent enregistrer des horaires. Validité{' '}
              {validityDays} jours{networkRule ? ' · réseau du restaurant exigé' : ''}.
            </p>
          </div>
          <button className="icon-button" aria-label="Actualiser" onClick={() => void load()}>
            <RefreshCw size={16} />
          </button>
        </header>
        {error && <p className="form-error">{error}</p>}
        {terminals === null && !error && <p className="security-empty">Chargement…</p>}
        {terminals?.length === 0 && (
          <p className="security-empty">
            Aucun terminal. Connectez la tablette du restaurant avec le compte Pointage, puis
            demandez l’autorisation depuis la tablette.
          </p>
        )}
        <ul className="terminal-list">
          {terminals?.map((t) => {
            const [label, tone] = TERMINAL_STATUS[t.status];
            return (
              <li key={t.id} className={`terminal-row terminal-${t.status}`}>
                <MonitorSmartphone size={20} />
                <div>
                  <strong>{t.name}</strong>
                  <small>
                    {t.status === 'pending'
                      ? `Demandé le ${dateTime(t.requestedAt)}`
                      : t.status === 'revoked'
                        ? `${t.revokeReason ?? 'Révoqué'}${t.revokedAt ? ` · ${dateTime(t.revokedAt)}` : ''}`
                        : `${t.expiresAt ? `Jusqu’au ${day(t.expiresAt)}` : ''}${t.lastSeenAt ? ` · actif ${dateTime(t.lastSeenAt)}` : ''}`}
                    {' · '}clé {t.fingerprint}
                  </small>
                  {approve?.id === t.id && (
                    <form
                      className="terminal-approve"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void terminalOp({ id: t.id, op: 'approve', code: approve.code, name: approve.name });
                      }}
                    >
                      <input
                        aria-label="Code affiché sur le terminal"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        placeholder="Code à 6 chiffres"
                        maxLength={7}
                        value={approve.code}
                        onChange={(e) => setApprove({ ...approve, code: e.target.value.replace(/[^\d ]/g, '') })}
                        autoFocus
                      />
                      <input
                        aria-label="Nom du terminal"
                        maxLength={40}
                        value={approve.name}
                        onChange={(e) => setApprove({ ...approve, name: e.target.value })}
                      />
                      <button
                        className="button button-primary"
                        disabled={working === t.id || approve.code.replace(/\s/g, '').length !== 6}
                      >
                        Autoriser
                      </button>
                      <button type="button" className="text-button" onClick={() => setApprove(null)}>
                        Annuler
                      </button>
                    </form>
                  )}
                </div>
                <span className={`access-pill tone-${tone}`}>{label}</span>
                <div className="terminal-actions">
                  {t.status === 'pending' && approve?.id !== t.id && (
                    <button
                      className="button button-soft"
                      disabled={unavailable}
                      onClick={() => setApprove({ id: t.id, code: '', name: t.name })}
                    >
                      Valider
                    </button>
                  )}
                  {(t.status === 'active' || t.status === 'expired') && (
                    <button
                      className="button button-secondary"
                      disabled={unavailable || working === t.id}
                      onClick={() => void terminalOp({ id: t.id, op: 'renew' })}
                    >
                      Renouveler
                    </button>
                  )}
                  {t.status !== 'revoked' && (
                    <button
                      className="button button-secondary danger-text"
                      disabled={unavailable || working === t.id}
                      onClick={() => {
                        if (confirm(`Révoquer « ${t.name} » ? Il ne pourra plus enregistrer de pointage.`))
                          void terminalOp({ id: t.id, op: 'revoke' });
                      }}
                    >
                      Révoquer
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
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
            <p>Tentatives, pointages et opérations sur les terminaux. Aucun code n’y figure.</p>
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
                          j.employeeId ? (names.get(j.employeeId) ?? 'Salarié archivé') : null,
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
