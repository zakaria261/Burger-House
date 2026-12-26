'use client';
import { useEffect, useMemo, useState, type ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import { CameraOff, ImageOff } from 'lucide-react';
import type { Action, PhotoMode, State } from '@/lib/model';
import { photoUrl } from '@/lib/photo-client';
import { Modal as Dialog, SegmentedControl } from './ui';

/** Opened above the whole app: the animated page would otherwise trap the window inside it. */
const Modal = (props: ComponentProps<typeof Dialog>) =>
  createPortal(<Dialog {...props} />, document.body);
const EVENTS: Record<string, string> = {
  in: 'Arrivée',
  pause: 'Départ en pause',
  resume: 'Retour de pause',
  out: 'Départ',
};
const KEPT_DAYS = 30;
const SHOWN = 12;
const when = (value: string) =>
  new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Europe/Paris',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
type Shot = {
  key: string;
  at: string;
  event: string;
  employeeId: string;
  name: string;
  photoId?: string;
};
function Picture({ id, alt }: { id: string; alt: string }) {
  const [broken, setBroken] = useState(false);
  return broken ? (
    <span className="shot-none">
      <ImageOff size={20} />
      Indisponible
    </span>
  ) : (
    <img src={photoUrl(id)} alt={alt} loading="lazy" decoding="async" onError={() => setBroken(true)} />
  );
}

/** The manager's visual check of the clock events recorded on the tablet. */
export function ClockPhotos({
  state,
  now,
  busy,
  unavailable,
  mutate,
}: {
  state: State;
  now: number;
  busy: boolean;
  unavailable: boolean;
  mutate: (action: Action, closeAfter?: boolean) => Promise<boolean>;
}) {
  const [openKey, setOpenKey] = useState('');
  const [all, setAll] = useState(false);
  const [compared, setCompared] = useState('');
  const shots = useMemo(() => {
    const names = new Map(state.employees.map((e) => [e.id, e.name]));
    const since = new Date(now - KEPT_DAYS * 86400000).toISOString();
    return state.shifts
      .flatMap((s) =>
        (s.log ?? [])
          .filter((l) => l.at >= since && (l.photoId || l.photoMissing))
          .map(
            (l, i): Shot => ({
              key: s.id + i + l.at,
              at: l.at,
              event: l.event,
              employeeId: s.employeeId,
              name: names.get(s.employeeId) ?? 'Salarié',
              photoId: l.photoId,
            }),
          ),
      )
      .sort((a, b) => b.at.localeCompare(a.at));
  }, [state.shifts, state.employees, now]);
  const open = shots.find((s) => s.key === openKey);
  const others = open
    ? shots
        .filter((s) => s.employeeId === open.employeeId && s.photoId && s.key !== open.key)
        .slice(0, 6)
    : [];
  useEffect(() => setCompared(''), [openKey]);

  return (
    <section className="panel shots-panel">
      <header className="panel-header">
        <div>
          <h2>Photos de pointage</h2>
          <p>
            Vérifiez d’un coup d’œil qui a pointé. Visibles par vous seul, effacées après {KEPT_DAYS}{' '}
            jours.
          </p>
        </div>
        <SegmentedControl<PhotoMode>
          label="Quand prendre une photo"
          options={[
            { value: 'always', label: 'Toujours' },
            { value: 'random', label: 'Au hasard' },
            { value: 'off', label: 'Jamais' },
          ]}
          value={state.clockPhoto}
          onChange={(mode) => {
            if (!busy && !unavailable && mode !== state.clockPhoto)
              void mutate({ type: 'clock.photo', mode }, false);
          }}
        />
      </header>
      {!shots.length ? (
        <p className="security-empty">
          {state.clockPhoto === 'off'
            ? 'Les photos sont désactivées.'
            : 'Les photos apparaîtront ici dès le prochain pointage sur la tablette.'}
        </p>
      ) : (
        <>
          <ul className="shots">
            {(all ? shots : shots.slice(0, SHOWN)).map((s) => (
              <li key={s.key}>
                <button onClick={() => setOpenKey(s.key)} className={s.photoId ? '' : 'is-missing'}>
                  {s.photoId ? (
                    <Picture id={s.photoId} alt={`${s.name}, ${EVENTS[s.event]}`} />
                  ) : (
                    <span className="shot-none">
                      <CameraOff size={20} />
                      Sans photo
                    </span>
                  )}
                  <strong>{s.name.split(' ')[0]}</strong>
                  <small>
                    {EVENTS[s.event]} · {when(s.at)}
                  </small>
                </button>
              </li>
            ))}
          </ul>
          {shots.length > SHOWN && (
            <button className="text-button shots-more" onClick={() => setAll((v) => !v)}>
              {all ? 'Réduire' : `Tout afficher (${shots.length})`}
            </button>
          )}
        </>
      )}
      {open && (
        <Modal
          title={open.name}
          subtitle={`${EVENTS[open.event]} · ${when(open.at)}`}
          onClose={() => setOpenKey('')}
        >
          <div className="shot-sheet">
            {open.photoId ? (
              <div className={compared ? 'shot-pair' : ''}>
                <Picture key={open.photoId} id={open.photoId} alt={`Photo de pointage de ${open.name}`} />
                {compared && <Picture key={compared} id={compared} alt={`Autre photo de ${open.name}`} />}
              </div>
            ) : (
              <p className="info-box">
                La caméra n’était pas disponible. Le pointage a quand même été enregistré pour ne pas
                perdre d’heures travaillées : vérifiez avec le salarié.
              </p>
            )}
            {!!others.length && (
              <>
                <h3>Autres pointages de {open.name.split(' ')[0]} : touchez pour comparer</h3>
                <ul className="shots">
                  {others.map((s) => (
                    <li key={s.key}>
                      <button
                        aria-pressed={compared === s.photoId}
                        onClick={() => setCompared(compared === s.photoId ? '' : s.photoId!)}
                      >
                        <Picture id={s.photoId!} alt={when(s.at)} />
                        <small>{when(s.at)}</small>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </Modal>
      )}
    </section>
  );
}
