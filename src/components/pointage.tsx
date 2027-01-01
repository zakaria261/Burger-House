'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  CalendarDays,
  Camera,
  Check,
  Clock3,
  Coffee,
  Delete,
  Lock,
  LogOut,
  MoreHorizontal,
  Play,
  ShieldCheck,
  WifiOff,
  X,
} from 'lucide-react';
import { authClient } from '@/lib/auth/client';
import { CLOCK_PHOTO_DAYS, duration, type PhotoMode } from '@/lib/model';
import { haptic } from '@/lib/native';
import { serverNow, sinceLastContact, staffFetch, StaffError } from '@/lib/staff-client';
import { useCamera } from './camera';
import { KioskStock, KioskTemperatures } from './kiosk-tools';
import { Symbol, type SymbolName } from './symbols';

type Terminal = { name: string; pinLength: number; clockPhoto: PhotoMode };
type Event = 'in' | 'pause' | 'resume' | 'out';
type Status = {
  employee: { firstName: string; role: string };
  status: 'off' | 'working' | 'paused';
  startedAt: string | null;
  pauseStartedAt: string | null;
  workedMs: number;
  actions: Event[];
};
type Person = Status & { session: string; photoRequired: boolean; receivedAt: number };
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
type View = 'home' | 'hours' | 'stock' | 'temperatures';
type Done = { event: Event; label: string; at: string };
type Screen =
  | { name: 'loading' }
  | { name: 'revoked' }
  | { name: 'keypad' }
  | { name: 'person'; person: Person; view: View; hours?: Hours; done?: Done };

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
const TABS: { view: View; label: string; icon: SymbolName }[] = [
  { view: 'home', label: 'Pointage', icon: 'team' },
  { view: 'stock', label: 'Stock', icon: 'inventory' },
  { view: 'temperatures', label: 'Températures', icon: 'temperatures' },
];
/** Inactivity before the tablet forgets the person and returns to the keypad. */
const IDLE_MS: Record<View, number> = {
  home: 30_000,
  hours: 45_000,
  stock: 120_000,
  temperatures: 180_000,
};
const WARN_MS = 15_000;

export default function Pointage({ onSignedOut }: { onSignedOut: () => void }) {
  const [terminal, setTerminal] = useState<Terminal | null>(null);
  const [screen, setScreen] = useState<Screen>({ name: 'loading' });
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [offline, setOffline] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [menu, setMenu] = useState(false);
  /** Tab touched before typing the code: it opens right after. */
  const [wanted, setWanted] = useState<View>('home');
  const [photoTrouble, setPhotoTrouble] = useState(0);
  const lock = useRef(false);
  const lastTouch = useRef(Date.now());

  const person = screen.name === 'person' ? screen.person : null;
  const camera = useCamera(
    (screen.name === 'keypad' && terminal?.clockPhoto === 'always' && (pin.length > 0 || busy)) ||
      (screen.name === 'person' &&
        screen.view === 'home' &&
        !screen.done &&
        screen.person.photoRequired),
    !!terminal &&
      terminal.clockPhoto !== 'off' &&
      (screen.name === 'keypad' || screen.name === 'person'),
  );

  /** Back to the keypad: nothing about the previous person is kept on the shared device. */
  const reset = useCallback((closeSession?: string, message = '') => {
    if (closeSession) void staffFetch('end', { session: closeSession }).catch(() => {});
    setPin('');
    setError(message);
    setWanted('home');
    setPhotoTrouble(0);
    setScreen({ name: 'keypad' });
    window.scrollTo(0, 0);
  }, []);

  /** Shared by every page of the tablet. */
  const fail = useCallback(
    (e: unknown) => {
      if (!(e instanceof StaffError)) return setError('Une erreur est survenue. Réessayez.');
      if (e.code === 'OFFLINE') setOffline(true);
      if (e.code === 'SIGN_IN_REQUIRED' || e.code === 'STAFF_ONLY') return onSignedOut();
      if (e.code === 'TERMINAL_REVOKED') return setScreen({ name: 'revoked' });
      if (e.code === 'SESSION_EXPIRED' || e.code === 'ACCESS_DISABLED')
        return reset(undefined, e.message);
      if (e.code === 'CLOCK_IN_REQUIRED')
        setScreen((s) => (s.name === 'person' ? { ...s, view: 'home', done: undefined } : s));
      setError(e.message);
    },
    [onSignedOut, reset],
  );

  const loadTerminal = useCallback(async () => {
    try {
      const data = await staffFetch<Terminal>('terminal', undefined, { retries: 1 });
      setTerminal(data);
      setOffline(false);
      setScreen((s) => (s.name === 'loading' || s.name === 'revoked' ? { name: 'keypad' } : s));
    } catch (e) {
      setScreen((s) => (s.name === 'loading' ? { name: 'keypad' } : s));
      fail(e);
    }
  }, [fail]);
  useEffect(() => {
    void loadTerminal();
  }, [loadTerminal]);
  // The connection comes back by itself, without anybody reloading the page.
  useEffect(() => {
    if (!offline) return;
    const timer = setInterval(() => void loadTerminal(), 5000);
    return () => clearInterval(timer);
  }, [offline, loadTerminal]);
  useEffect(() => {
    if (!offline) setError((e) => (e.startsWith('Connexion interrompue') ? '' : e));
  }, [offline]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    const online = () => void loadTerminal();
    const goneOffline = () => setOffline(true);
    window.addEventListener('online', online);
    window.addEventListener('offline', goneOffline);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', online);
      window.removeEventListener('offline', goneOffline);
    };
  }, [loadTerminal]);

  // Inactivity on a personal screen closes it.
  const allowed =
    screen.name !== 'person'
      ? Infinity
      : screen.done
        ? screen.done.event === 'in' || screen.done.event === 'resume'
          ? 10_000
          : 4_000
        : IDLE_MS[screen.view];
  const remaining = allowed - (now - lastTouch.current);
  useEffect(() => {
    if (remaining <= 0 && !lock.current) reset(person?.session);
  }, [remaining, person, reset]);
  function touch() {
    lastTouch.current = Date.now();
    // Wakes the server up while the person is still reaching for the first key.
    if (screen.name === 'keypad' && sinceLastContact() > 60_000) void loadTerminal();
  }
  function show(next: Screen) {
    lastTouch.current = Date.now();
    setNow(Date.now());
    setScreen(next);
    window.scrollTo(0, 0);
  }

  async function run(work: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (e) {
      haptic('error');
      fail(e);
    } finally {
      lock.current = false;
      lastTouch.current = Date.now();
      setBusy(false);
    }
  }
  const identify = (code: string) =>
    run(async () => {
      try {
        const data = await staffFetch<Omit<Person, 'receivedAt'>>('identify', { pin: code });
        haptic('success');
        setOffline(false);
        const view = data.status === 'working' ? wanted : 'home';
        if (wanted !== 'home' && view === 'home')
          setError(
            data.status === 'paused'
              ? 'Reprenez votre service pour ouvrir cette page.'
              : 'Commencez votre service pour ouvrir cette page.',
          );
        setPhotoTrouble(0);
        show({ name: 'person', person: { ...data, receivedAt: Date.now() }, view });
      } finally {
        setPin('');
      }
    });
  const act = (p: Person, event: Event, withoutPhoto = false) =>
    run(async () => {
      let proof: { photo?: string; noPhoto?: true } = {};
      if (p.photoRequired) {
        if (withoutPhoto) proof = { noPhoto: true };
        else {
          const shot = camera.capture();
          if (!shot || shot.dark) {
            setPhotoTrouble((n) => n + 1);
            haptic('error');
            setError(
              shot
                ? 'On ne vous voit pas : dégagez la caméra ou allumez la lumière, puis réessayez.'
                : camera.status === 'blocked'
                  ? 'La caméra n’est pas autorisée sur cette tablette. Prévenez le responsable.'
                  : 'La caméra démarre. Réessayez dans un instant.',
            );
            return;
          }
          proof = { photo: shot.photo };
        }
      }
      const data = await staffFetch<Status & { label: string; at: string }>('clock', {
        session: p.session,
        event,
        ...proof,
      });
      haptic('success');
      setPhotoTrouble(0);
      show({
        name: 'person',
        person: { ...p, ...data, receivedAt: Date.now() },
        view: 'home',
        done: { event, label: data.label, at: data.at },
      });
    });
  const showHours = (p: Person) =>
    run(async () => {
      const hours = await staffFetch<Hours>('hours', { session: p.session });
      show({ name: 'person', person: p, view: 'hours', hours });
    });
  function openTab(view: View) {
    haptic();
    lastTouch.current = Date.now();
    if (screen.name === 'keypad') {
      setError('');
      return setWanted(view);
    }
    if (screen.name !== 'person' || busy) return;
    if (screen.done && (screen.done.event === 'out' || screen.done.event === 'pause'))
      return reset(screen.person.session);
    if (view !== 'home' && screen.person.status !== 'working')
      return setError(
        screen.person.status === 'paused'
          ? 'Reprenez votre service pour ouvrir cette page.'
          : 'Commencez votre service pour ouvrir cette page.',
      );
    setError('');
    show({ name: 'person', person: screen.person, view });
  }
  async function signOut() {
    try {
      await authClient.signOut();
    } catch {}
    onSignedOut();
  }

  const length = terminal?.pinLength ?? 4;
  function press(digit: string) {
    if (busy || offline || pin.length >= length) return;
    haptic();
    setError('');
    const next = pin + digit;
    setPin(next);
    if (next.length === length) void identify(next);
  }
  // Physical keyboard on a desktop terminal.
  useEffect(() => {
    if (screen.name !== 'keypad' || menu) return;
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const display = serverNow();
  const view = screen.name === 'person' ? screen.view : wanted;
  const wide = screen.name === 'person' && (view === 'stock' || view === 'temperatures');
  return (
    <div className="kiosk" onPointerDown={touch} onInput={touch}>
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
        <button className="kiosk-icon" aria-label="Réglages de la tablette" onClick={() => setMenu(true)}>
          <MoreHorizontal size={20} />
        </button>
      </header>
      {offline && (
        <div className="kiosk-banner" role="status">
          <WifiOff size={17} />
          Pas de connexion Internet. Nouvel essai automatique… Prévenez le responsable si cela dure.
        </div>
      )}
      <main className={`kiosk-main ${wide ? 'is-page' : ''}`}>
        {screen.name === 'loading' && <div className="kiosk-spinner" aria-label="Chargement" />}

        {screen.name === 'revoked' && (
          <section className="kiosk-card kiosk-setup">
            <ShieldCheck size={34} />
            <h1>Tablette déconnectée</h1>
            <p>
              Le responsable a retiré l’accès de cette tablette. Pour la remettre en service,
              reconnectez-la avec le code reçu sur l’adresse e-mail du restaurant.
            </p>
            <button className="kiosk-primary" onClick={() => void signOut()}>
              Reconnecter la tablette
            </button>
          </section>
        )}

        {screen.name === 'keypad' && (
          <section className="kiosk-pad-screen">
            <h1>{wanted === 'home' ? 'Pointage' : TABS.find((t) => t.view === wanted)!.label}</h1>
            <p className="kiosk-hint">
              {wanted === 'home'
                ? 'Tapez votre code à 4 chiffres'
                : 'Tapez votre code pour ouvrir cette page'}
            </p>
            <div className={`kiosk-dots ${error ? 'shake' : ''}`} aria-hidden>
              {Array.from({ length }, (_, i) => (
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
                onClick={() => setPin('')}
                disabled={busy || !pin}
              >
                Effacer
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
              <ShieldCheck size={13} /> Votre code est personnel, ne le donnez à personne
            </p>
          </section>
        )}

        {screen.name === 'person' &&
          screen.view === 'home' &&
          (screen.done ? (
            <section className="kiosk-done">
              <span className="kiosk-check">
                <Check size={44} strokeWidth={3} />
              </span>
              <h1>{screen.done.label}</h1>
              <strong>{clock(screen.done.at)}</strong>
              <p>
                {screen.done.event === 'out' ? 'Bonne fin de journée' : 'Merci'}{' '}
                {screen.person.employee.firstName}, c’est enregistré.
              </p>
              {screen.person.status === 'working' && (
                <div className="kiosk-next">
                  <button className="kiosk-secondary" onClick={() => openTab('temperatures')}>
                    <Symbol name="temperatures" size={22} /> Températures
                  </button>
                  <button className="kiosk-secondary" onClick={() => openTab('stock')}>
                    <Symbol name="inventory" size={22} /> Stock
                  </button>
                </div>
              )}
              <button className="kiosk-primary" onClick={() => reset(screen.person.session)}>
                Terminé
              </button>
            </section>
          ) : (
            (() => {
              const p = screen.person;
              const elapsed = p.status === 'working' ? Math.max(0, now - p.receivedAt) : 0;
              const offerNoPhoto =
                p.photoRequired && (photoTrouble >= 2 || (photoTrouble >= 1 && camera.status === 'blocked'));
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
                  {p.photoRequired && (
                    <div className="kiosk-camera">
                      <div className={`kiosk-lens is-${camera.status}`}>
                        <video ref={camera.attach} autoPlay muted playsInline />
                        {camera.status !== 'ready' && <Camera size={30} />}
                      </div>
                      <p>
                        <strong>Regardez la tablette</strong>
                        La photo est prise quand vous appuyez. Seul le responsable la voit, et elle
                        est effacée après {CLOCK_PHOTO_DAYS} jours.
                        {camera.status === 'blocked' && (
                          <button className="kiosk-retry" disabled={busy} onClick={camera.retry}>
                            Réactiver la caméra
                          </button>
                        )}
                      </p>
                    </div>
                  )}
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
                  {error && (
                    <p className="kiosk-error" role="alert">
                      {error}
                    </p>
                  )}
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
                    {offerNoPhoto &&
                      p.actions.map((a) => (
                        <button
                          key={a + '-no-photo'}
                          className="kiosk-secondary kiosk-no-photo"
                          disabled={busy}
                          onClick={() => void act(p, a, true)}
                        >
                          {ACTION_LABELS[a]} sans photo
                          <small>signalé au responsable</small>
                        </button>
                      ))}
                  </div>
                  <div className="kiosk-links">
                    <button disabled={busy} onClick={() => void showHours(p)}>
                      <CalendarDays size={17} /> Mes heures
                    </button>
                    <button onClick={() => reset(p.session)}>
                      <X size={17} /> Quitter
                    </button>
                  </div>
                </section>
              );
            })()
          ))}

        {screen.name === 'person' && screen.view === 'stock' && (
          <KioskStock session={screen.person.session} onFail={fail} />
        )}
        {screen.name === 'person' && screen.view === 'temperatures' && (
          <KioskTemperatures session={screen.person.session} onFail={fail} />
        )}

        {screen.name === 'person' && screen.view === 'hours' && screen.hours && (
          <section className="kiosk-card kiosk-hours">
            <div className="kiosk-person-top">
              <button
                className="kiosk-icon"
                aria-label="Retour"
                onClick={() => setScreen({ name: 'person', person: screen.person, view: 'home' })}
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

      </main>

      {screen.name === 'person' && !screen.done && remaining <= WARN_MS && remaining > 0 && (
        <button className="kiosk-idle" onClick={touch}>
          Fermeture dans {Math.ceil(remaining / 1000)} s · touchez pour rester
        </button>
      )}

      {(screen.name === 'keypad' || screen.name === 'person') && (
        <nav className="kiosk-tabs" aria-label="Pages de la tablette">
          {TABS.map((t) => {
            const active = view === t.view || (t.view === 'home' && view === 'hours');
            const locked = t.view !== 'home' && person?.status !== 'working';
            return (
              <button
                key={t.view}
                aria-current={active ? 'page' : undefined}
                onClick={() => openTab(t.view)}
              >
                <Symbol name={t.icon} size={24} filled={active} />
                <span>
                  {t.label}
                  {locked && <Lock size={11} aria-label="Code nécessaire" />}
                </span>
              </button>
            );
          })}
          {person && (
            <button className="kiosk-leave" onClick={() => reset(person.session)}>
              <LogOut size={22} />
              <span>{person.employee.firstName} · quitter</span>
            </button>
          )}
        </nav>
      )}

      {menu && (
        <div className="kiosk-sheet" role="dialog" aria-modal="true" aria-label="Tablette">
          <div className="kiosk-card">
            <div className="kiosk-person-top">
              <h1>{terminal?.name ?? 'Tablette'}</h1>
              <button className="kiosk-icon" aria-label="Fermer" onClick={() => setMenu(false)}>
                <X size={20} />
              </button>
            </div>
            <p>
              Code oublié ou oubli de pointage : le responsable régularise depuis son application,
              avec un motif conservé dans l’historique.
            </p>
            <p className="kiosk-note">
              Cette tablette reste connectée. Seul le responsable peut la déconnecter, depuis son
              application : Équipe, puis Tablettes de pointage.
            </p>
            {terminal && terminal.clockPhoto !== 'off' && (
              <div className="kiosk-note kiosk-camera-help">
                <strong>
                  <Camera size={16} />
                  {camera.access === 'always'
                    ? 'Caméra autorisée en permanence'
                    : 'La tablette redemande la caméra ?'}
                </strong>
                {camera.access === 'always' ? (
                  <span>Elle ne s’allume que pendant un pointage.</span>
                ) : (
                  <span>
                    Sur iPad, ouvrez <b>Réglages → Apps → Safari → Appareil photo</b> et choisissez{' '}
                    <b>Autoriser</b>, puis fermez et rouvrez l’app. Sans ce réglage, la question est
                    posée une fois à chaque ouverture et la caméra reste en veille, sans image, entre
                    deux pointages.
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
