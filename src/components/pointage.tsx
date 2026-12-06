'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  CalendarDays,
  Check,
  Clock3,
  Coffee,
  Delete,
  LogOut,
  MoreHorizontal,
  Play,
  ShieldCheck,
  WifiOff,
  X,
} from 'lucide-react';
import { authClient } from '@/lib/auth/client';
import { duration } from '@/lib/model';
import { haptic } from '@/lib/native';
import {
  createTerminalKey,
  deleteTerminalKey,
  readTerminalKey,
  serverNow,
  signedPost,
  syncServerTime,
  TerminalError,
} from '@/lib/terminal-client';

type TerminalStatus = 'none' | 'pending' | 'active' | 'expired' | 'revoked';
type Terminal = {
  status: TerminalStatus;
  name: string | null;
  pinLength: number;
  message: string | null;
  expiresAt: string | null;
};
type Event = 'in' | 'pause' | 'resume' | 'out';
type Person = {
  session: string;
  employee: { firstName: string; role: string };
  status: 'off' | 'working' | 'paused';
  startedAt: string | null;
  pauseStartedAt: string | null;
  workedMs: number;
  actions: Event[];
  legacyPin?: boolean;
  receivedAt: number;
};
type Hours = {
  totals: { todayMs: number; weekMs: number; monthMs: number };
  shifts: {
    id: string;
    date: string;
    startedAt: string;
    endedAt: string | null;
    pauseMinutes: number;
    workedMs: number;
    corrected: boolean;
  }[];
};
type Screen =
  | { name: 'loading' }
  | { name: 'setup'; reason?: string }
  | { name: 'pending'; code?: string; expiresAt?: string }
  | { name: 'keypad' }
  | { name: 'person'; person: Person }
  | { name: 'hours'; person: Person; hours: Hours }
  | { name: 'done'; label: string; at: string; firstName: string };

const PARIS = 'Europe/Paris';
const clock = (value: number | string) =>
  new Intl.DateTimeFormat('fr-FR', { timeZone: PARIS, hour: '2-digit', minute: '2-digit' }).format(
    new Date(value),
  );
const longDate = (value: number) =>
  new Intl.DateTimeFormat('fr-FR', {
    timeZone: PARIS,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(new Date(value));
const shortDate = (value: string) =>
  new Intl.DateTimeFormat('fr-FR', { timeZone: PARIS, weekday: 'short', day: 'numeric', month: 'short' }).format(
    new Date(value + 'T12:00:00Z'),
  );
const ACTION_LABELS: Record<Event, string> = {
  in: 'Commencer le service',
  pause: 'Partir en pause',
  resume: 'Reprendre le service',
  out: 'Terminer le service',
};
const STATUS_LABELS = { off: 'Hors service', working: 'En service', paused: 'En pause' };
/** Inactivity before the terminal forgets the person and returns to the keypad. */
const PERSON_IDLE_MS = 30_000;
const HOURS_IDLE_MS = 45_000;
const DONE_MS = 4_000;

export default function Pointage({ onSignedOut }: { onSignedOut: () => void }) {
  const [terminal, setTerminal] = useState<Terminal | null>(null);
  const [screen, setScreen] = useState<Screen>({ name: 'loading' });
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [offline, setOffline] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [menu, setMenu] = useState(false);
  const [name, setName] = useState('Tablette du restaurant');
  const idle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lock = useRef(false);

  const loadTerminal = useCallback(async () => {
    const sentAt = Date.now();
    const response = await fetch('/api/staff/terminal', { cache: 'no-store' });
    if (response.status === 401 || response.status === 403) return onSignedOut();
    const data = (await response.json()) as Terminal & { serverTime: string };
    if (!response.ok) throw new Error((data as { error?: string }).error || 'Indisponible');
    syncServerTime(data.serverTime, sentAt);
    setTerminal(data);
    setOffline(false);
    return data;
  }, [onSignedOut]);

  // Startup: the terminal must be approved and still hold its private key.
  useEffect(() => {
    void (async () => {
      try {
        const t = await loadTerminal();
        if (!t) return;
        const key = await readTerminalKey();
        if (t.status === 'active' && key) setScreen({ name: 'keypad' });
        else if (t.status === 'pending' && key) setScreen({ name: 'pending' });
        else
          setScreen({
            name: 'setup',
            reason:
              t.status === 'active' || t.status === 'pending'
                ? 'La clé de sécurité de cet appareil a été effacée. Une nouvelle autorisation du responsable est nécessaire.'
                : (t.message ?? undefined),
          });
      } catch {
        setOffline(true);
        setScreen({ name: 'keypad' });
      }
    })();
  }, [loadTerminal]);

  // Wait for the manager's approval.
  useEffect(() => {
    if (screen.name !== 'pending') return;
    const timer = setInterval(async () => {
      try {
        const t = await loadTerminal();
        if (t?.status === 'active') {
          haptic('success');
          setScreen({ name: 'keypad' });
        } else if (t && t.status !== 'pending') setScreen({ name: 'setup', reason: t.message ?? undefined });
      } catch {}
    }, 4000);
    return () => clearInterval(timer);
  }, [screen.name, loadTerminal]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    const online = () => setOffline(false);
    const goneOffline = () => setOffline(true);
    window.addEventListener('online', online);
    window.addEventListener('offline', goneOffline);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', online);
      window.removeEventListener('offline', goneOffline);
    };
  }, []);

  /** Back to the keypad: nothing about the previous person is kept on the shared device. */
  const reset = useCallback(
    (closeSession?: string, message = '') => {
      if (idle.current) clearTimeout(idle.current);
      if (closeSession) void signedPost('/api/staff/end', { session: closeSession }).catch(() => {});
      setPin('');
      setError(message);
      setScreen({ name: 'keypad' });
    },
    [],
  );

  // Inactivity on a personal screen closes it.
  const touch = useCallback(() => {
    if (idle.current) clearTimeout(idle.current);
    if (screen.name === 'person' || screen.name === 'hours') {
      const session = screen.person.session;
      idle.current = setTimeout(
        () => reset(session),
        screen.name === 'hours' ? HOURS_IDLE_MS : PERSON_IDLE_MS,
      );
    } else if (screen.name === 'done') idle.current = setTimeout(() => reset(), DONE_MS);
  }, [screen, reset]);
  useEffect(() => {
    touch();
    return () => {
      if (idle.current) clearTimeout(idle.current);
    };
  }, [touch]);

  function fail(e: unknown) {
    haptic('error');
    if (e instanceof TerminalError) {
      if (e.code === 'OFFLINE') setOffline(true);
      if (e.code === 'TERMINAL_NOT_AUTHORIZED' || e.code === 'KEY_MISSING') {
        void loadTerminal().catch(() => {});
        setScreen({ name: 'setup', reason: e.message });
        return;
      }
      if (e.code === 'SESSION_EXPIRED' || e.code === 'ACCESS_DISABLED') return reset(undefined, e.message);
      setError(e.message);
    } else setError('Une erreur est survenue. Réessayez.');
  }

  async function identify(code: string) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const data = await signedPost<Omit<Person, 'receivedAt'>>('/api/staff/identify', { pin: code });
      haptic('success');
      setScreen({ name: 'person', person: { ...data, receivedAt: Date.now() } });
    } catch (e) {
      fail(e);
    } finally {
      setPin('');
      lock.current = false;
      setBusy(false);
    }
  }
  async function act(person: Person, event: Event) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const data = await signedPost<{ label: string; at: string; employee: { firstName: string } }>(
        '/api/staff/clock',
        { session: person.session, event },
      );
      haptic('success');
      setScreen({ name: 'done', label: data.label, at: data.at, firstName: data.employee.firstName });
    } catch (e) {
      fail(e);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function showHours(person: Person) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const hours = await signedPost<Hours>('/api/staff/hours', { session: person.session });
      setScreen({ name: 'hours', person, hours });
    } catch (e) {
      fail(e);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function requestApproval() {
    setBusy(true);
    setError('');
    try {
      const key = await createTerminalKey();
      const data = await signedPost<{ pairingCode: string; pairingExpiresAt: string }>(
        '/api/staff/terminal',
        { name: name.trim(), publicKey: key.publicKey },
        key,
      );
      await loadTerminal();
      setScreen({ name: 'pending', code: data.pairingCode, expiresAt: data.pairingExpiresAt });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Demande impossible.');
    } finally {
      setBusy(false);
    }
  }
  async function signOut() {
    try {
      await authClient.signOut();
    } catch {}
    await deleteTerminalKey();
    onSignedOut();
  }

  const length = terminal?.pinLength ?? 6;
  function press(digit: string) {
    if (busy || pin.length >= 8) return;
    haptic();
    setError('');
    const next = pin + digit;
    setPin(next);
    if (next.length === length) void identify(next);
  }
  // Physical keyboard on a desktop terminal.
  useEffect(() => {
    if (screen.name !== 'keypad') return;
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1));
      else if (e.key === 'Enter' && pin.length >= 4) void identify(pin);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const display = serverNow();
  return (
    <div className="kiosk" onPointerDown={touch}>
      <header className="kiosk-header">
        <div className="kiosk-brand">
          <img src="/logo-burger-house.jpg" alt="" />
          <span>
            Burger House<small>Saint-Rambert-d’Albon</small>
          </span>
        </div>
        <div className="kiosk-clock" aria-live="off">
          <strong>{clock(display)}</strong>
          <small>{longDate(display)}</small>
        </div>
        <button className="kiosk-icon" aria-label="Terminal" onClick={() => setMenu(true)}>
          <MoreHorizontal size={20} />
        </button>
      </header>
      {offline && (
        <div className="kiosk-banner" role="status">
          <WifiOff size={17} />
          Connexion Internet interrompue. Prévenez le responsable : il régularisera les horaires.
        </div>
      )}
      <main className="kiosk-main">
        {screen.name === 'loading' && <div className="kiosk-spinner" aria-label="Chargement" />}

        {screen.name === 'setup' && (
          <section className="kiosk-card kiosk-setup">
            <ShieldCheck size={34} />
            <h1>Autoriser ce terminal</h1>
            <p>
              {screen.reason ??
                'Pour éviter tout pointage à distance, seul un appareil installé au restaurant et validé par le responsable peut enregistrer les horaires.'}
            </p>
            <label>
              Nom du terminal
              <input
                value={name}
                maxLength={40}
                onChange={(e) => setName(e.target.value)}
                placeholder="Tablette comptoir"
              />
            </label>
            {error && <p className="kiosk-error" role="alert">{error}</p>}
            <button
              className="kiosk-primary"
              disabled={busy || name.trim().length < 2}
              onClick={() => void requestApproval()}
            >
              {busy ? 'Demande…' : 'Demander l’autorisation'}
            </button>
          </section>
        )}

        {screen.name === 'pending' && (
          <section className="kiosk-card kiosk-setup">
            <h1>Validation par le responsable</h1>
            {screen.code ? (
              <>
                <p>
                  Dans l’app du responsable : <strong>Équipe → Terminaux → Valider</strong>, puis
                  saisir ce code.
                </p>
                <div className="kiosk-pairing" aria-label={`Code d’appairage ${screen.code}`}>
                  {screen.code.slice(0, 3)} {screen.code.slice(3)}
                </div>
                {screen.expiresAt && <small>Valable jusqu’à {clock(screen.expiresAt)}</small>}
              </>
            ) : (
              <p>Une demande est en attente. Affichez un nouveau code pour la valider.</p>
            )}
            <button className="kiosk-secondary" disabled={busy} onClick={() => void requestApproval()}>
              Afficher un nouveau code
            </button>
          </section>
        )}

        {screen.name === 'keypad' && (
          <section className="kiosk-pad-screen">
            <h1>Pointage</h1>
            <p className="kiosk-hint">Saisissez votre code personnel</p>
            <div className={`kiosk-dots ${error ? 'shake' : ''}`} aria-hidden>
              {Array.from({ length: Math.max(length, pin.length) }, (_, i) => (
                <span key={i} className={i < pin.length ? 'filled' : ''} />
              ))}
            </div>
            <p className="kiosk-error" role="alert">
              {busy ? 'Vérification…' : error}
            </p>
            <div className="kiosk-pad">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
                <button key={d} onClick={() => press(d)} disabled={busy || offline}>
                  {d}
                </button>
              ))}
              <button
                className="kiosk-pad-text"
                onClick={() => (pin.length >= 4 && pin.length < length ? void identify(pin) : setPin(''))}
                disabled={busy || !pin}
              >
                {pin.length >= 4 && pin.length < length ? 'Valider' : 'Effacer'}
              </button>
              <button onClick={() => press('0')} disabled={busy || offline}>
                0
              </button>
              <button
                className="kiosk-pad-text"
                aria-label="Supprimer le dernier chiffre"
                onClick={() => setPin((p) => p.slice(0, -1))}
                disabled={busy || !pin}
              >
                <Delete size={24} />
              </button>
            </div>
            <p className="kiosk-footnote">
              <ShieldCheck size={13} /> Heure du serveur · code personnel, ne le communiquez pas
            </p>
          </section>
        )}

        {screen.name === 'person' &&
          (() => {
            const p = screen.person;
            const elapsed = p.status === 'working' ? now - p.receivedAt : 0;
            return (
              <section className="kiosk-card kiosk-person">
                <div className="kiosk-person-top">
                  <div>
                    <h1>Bonjour {p.employee.firstName}</h1>
                    <p>{p.employee.role}</p>
                  </div>
                  <span className={`kiosk-status status-${p.status}`}>
                    <span className="status-dot" />
                    {STATUS_LABELS[p.status]}
                  </span>
                </div>
                {p.startedAt && (
                  <div className="kiosk-stats">
                    <div>
                      <span>Début du service</span>
                      <strong>{clock(p.startedAt)}</strong>
                    </div>
                    <div>
                      <span>Temps de travail</span>
                      <strong>{duration(p.workedMs + elapsed)}</strong>
                    </div>
                    {p.pauseStartedAt && (
                      <div>
                        <span>En pause depuis</span>
                        <strong>{clock(p.pauseStartedAt)}</strong>
                      </div>
                    )}
                  </div>
                )}
                {p.legacyPin && (
                  <p className="kiosk-note">
                    Votre code doit être renouvelé : demandez un nouveau code au responsable.
                  </p>
                )}
                {error && <p className="kiosk-error" role="alert">{error}</p>}
                <div className="kiosk-actions">
                  {p.actions.map((a) => (
                    <button
                      key={a}
                      className={a === 'out' ? 'kiosk-danger' : 'kiosk-primary'}
                      disabled={busy}
                      onClick={() => void act(p, a)}
                    >
                      {a === 'in' || a === 'resume' ? (
                        <Play size={20} />
                      ) : a === 'pause' ? (
                        <Coffee size={20} />
                      ) : (
                        <LogOut size={20} />
                      )}
                      {ACTION_LABELS[a]}
                    </button>
                  ))}
                </div>
                <div className="kiosk-links">
                  <button disabled={busy} onClick={() => void showHours(p)}>
                    <CalendarDays size={17} /> Mes heures
                  </button>
                  <button onClick={() => reset(p.session)}>
                    <X size={17} /> Ce n’est pas moi
                  </button>
                </div>
              </section>
            );
          })()}

        {screen.name === 'hours' && (
          <section className="kiosk-card kiosk-hours">
            <div className="kiosk-person-top">
              <button
                className="kiosk-icon"
                aria-label="Retour"
                onClick={() => setScreen({ name: 'person', person: screen.person })}
              >
                <ArrowLeft size={20} />
              </button>
              <h1>Mes heures</h1>
              <button className="kiosk-icon" aria-label="Fermer" onClick={() => reset(screen.person.session)}>
                <X size={20} />
              </button>
            </div>
            <div className="kiosk-stats">
              <div>
                <span>Aujourd’hui</span>
                <strong>{duration(screen.hours.totals.todayMs)}</strong>
              </div>
              <div>
                <span>Cette semaine</span>
                <strong>{duration(screen.hours.totals.weekMs)}</strong>
              </div>
              <div>
                <span>Ce mois-ci</span>
                <strong>{duration(screen.hours.totals.monthMs)}</strong>
              </div>
            </div>
            <ul className="kiosk-shifts">
              {screen.hours.shifts.map((s) => (
                <li key={s.id}>
                  <span>
                    {shortDate(s.date)}
                    <small>
                      {clock(s.startedAt)} → {s.endedAt ? clock(s.endedAt) : 'en cours'}
                      {s.pauseMinutes ? ` · pause ${s.pauseMinutes} min` : ''}
                      {s.corrected ? ' · corrigé' : ''}
                    </small>
                  </span>
                  <strong>{duration(s.workedMs)}</strong>
                </li>
              ))}
              {!screen.hours.shifts.length && <li className="kiosk-empty">Aucun service sur 31 jours.</li>}
            </ul>
            <p className="kiosk-footnote">
              <Clock3 size={13} /> Une erreur ? Signalez-la au responsable, il corrigera avec un motif.
            </p>
          </section>
        )}

        {screen.name === 'done' && (
          <button className="kiosk-done" onClick={() => reset()}>
            <span className="kiosk-check">
              <Check size={44} strokeWidth={3} />
            </span>
            <h1>{screen.label}</h1>
            <strong>{clock(screen.at)}</strong>
            <p>Merci {screen.firstName}. Heure enregistrée par le serveur.</p>
          </button>
        )}
      </main>

      {menu && (
        <div className="kiosk-sheet" role="dialog" aria-modal="true" aria-label="Terminal">
          <div className="kiosk-card">
            <div className="kiosk-person-top">
              <h1>Terminal</h1>
              <button className="kiosk-icon" aria-label="Fermer" onClick={() => setMenu(false)}>
                <X size={20} />
              </button>
            </div>
            <p>
              {terminal?.name ?? 'Non autorisé'}
              {terminal?.status === 'active' && terminal.expiresAt
                ? ` · autorisé jusqu’au ${new Intl.DateTimeFormat('fr-FR', { timeZone: PARIS, day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(terminal.expiresAt))}`
                : ''}
            </p>
            <p className="kiosk-note">
              Code oublié, erreur ou oubli de pointage : le responsable régularise depuis son
              application, avec un motif conservé dans l’historique.
            </p>
            <button className="kiosk-secondary" onClick={() => void signOut()}>
              <LogOut size={17} /> Déconnecter ce terminal
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
