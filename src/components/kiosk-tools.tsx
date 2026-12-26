'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Camera, Check, Search, X } from 'lucide-react';
import type { Equipment, TemperatureValues } from '@/lib/model';
import { qty, unitLabel } from '@/lib/inventory';
import { formatTemperature, outOfRange } from '@/lib/temperatures';
import { photoUrl } from '@/lib/photo-client';
import { haptic } from '@/lib/native';
import { staffFetch } from '@/lib/staff-client';
import { PhotoPicker, StockVisual } from './stock-visual';
import { TemperatureForm } from './temperature-form';

const REFRESH_MS = 15_000;
const PARIS = 'Europe/Paris';
const time = (value: string) =>
  new Intl.DateTimeFormat('fr-FR', { timeZone: PARIS, hour: '2-digit', minute: '2-digit' }).format(
    new Date(value),
  );
const dayName = (value: string) =>
  new Intl.DateTimeFormat('fr-FR', { timeZone: PARIS, weekday: 'long', day: 'numeric', month: 'long' }).format(
    new Date(value + 'T12:00:00Z'),
  );

/** Loads one page for the identified person and keeps it up to date with the manager's app. */
function useStaffData<T>(action: string, session: string, onFail: (e: unknown) => void) {
  const [data, setData] = useState<T | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await staffFetch<T>(action, { session }));
    } catch (e) {
      onFail(e);
    }
  }, [action, session, onFail]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);
  return { data, setData, load };
}

type Item = {
  id: string;
  name: string;
  category: string;
  zone: string;
  unit: string;
  quantity: number;
  level: 'out' | 'low' | 'ok' | 'untracked';
  expiresAt: string | null;
  photoId: string | null;
};
const LEVELS = { out: 'Rupture', low: 'Bientôt fini', ok: '', untracked: '' };

export function KioskStock({
  session,
  onFail,
}: {
  session: string;
  onFail: (e: unknown) => void;
}) {
  const { data, setData } = useStaffData<{ items: Item[] }>('stock', session, onFail);
  const [query, setQuery] = useState('');
  const [zone, setZone] = useState('');
  const [openId, setOpenId] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const items = useMemo(() => data?.items ?? [], [data]);
  const zones = useMemo(() => [...new Set(items.map((i) => i.zone))].sort(), [items]);
  const missing = items.filter((i) => !i.photoId).length;
  const shown = items.filter(
    (i) =>
      (!zone || (zone === '*' ? !i.photoId : i.zone === zone)) &&
      (!query || i.name.toLocaleLowerCase('fr').includes(query.trim().toLocaleLowerCase('fr'))),
  );
  const open = items.find((i) => i.id === openId);

  async function send(photo: string) {
    if (!open) return;
    setSending(true);
    setError('');
    try {
      const saved = await staffFetch<{ photoId: string }>('stock-photo', {
        session,
        itemId: open.id,
        photo,
      });
      haptic('success');
      setData((d) =>
        d
          ? {
              items: d.items.map((i) => (i.id === open.id ? { ...i, photoId: saved.photoId } : i)),
            }
          : d,
      );
    } catch (e) {
      haptic('error');
      setError(e instanceof Error ? e.message : 'Photo non envoyée.');
      onFail(e);
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="kiosk-page">
      <header className="kiosk-page-head">
        <h1>Stock</h1>
        <label className="kiosk-search">
          <Search size={18} />
          <input
            aria-label="Rechercher un produit"
            placeholder="Rechercher"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </header>
      {!!items.length && (
        <div className="kiosk-chips" role="group" aria-label="Filtrer">
          {[
            ['', 'Tout'],
            ...zones.map((z) => [z, z]),
            ...(missing ? [['*', `Sans photo (${missing})`]] : []),
          ].map(([value, label]) => (
            <button key={value} aria-pressed={zone === value} onClick={() => setZone(value)}>
              {label}
            </button>
          ))}
        </div>
      )}
      {!data ? (
        <div className="kiosk-spinner" aria-label="Chargement" />
      ) : !shown.length ? (
        <p className="kiosk-none">
          {items.length ? 'Aucun produit trouvé.' : 'Le stock n’a pas encore été créé par le responsable.'}
        </p>
      ) : (
        <ul className="kiosk-stock">
          {shown.map((i) => (
            <li key={i.id}>
              <button
                onClick={() => {
                  setError('');
                  setOpenId(i.id);
                }}
              >
                <StockVisual category={i.category} photoId={i.photoId} size={34} />
                <strong>{i.name}</strong>
                <span>
                  {qty(Math.max(0, i.quantity))} {unitLabel(i.unit, i.quantity)}
                </span>
                {LEVELS[i.level] && <em className={`level-${i.level}`}>{LEVELS[i.level]}</em>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && (
        <div
          className="kiosk-sheet"
          role="dialog"
          aria-modal="true"
          aria-label={open.name}
          onClick={(e) => e.target === e.currentTarget && setOpenId('')}
        >
          <div className="kiosk-card kiosk-item">
            <div className="kiosk-person-top">
              <h1>{open.name}</h1>
              <button className="kiosk-icon" aria-label="Fermer" onClick={() => setOpenId('')}>
                <X size={20} />
              </button>
            </div>
            {open.photoId ? (
              <img className="kiosk-item-photo" src={photoUrl(open.photoId)} alt={open.name} />
            ) : (
              <div className="kiosk-item-photo is-empty">
                <Camera size={36} />
                Pas encore de photo
              </div>
            )}
            <div className="kiosk-stats">
              <div>
                <span>En stock</span>
                <strong>
                  {qty(Math.max(0, open.quantity))} {unitLabel(open.unit, open.quantity)}
                </strong>
              </div>
              <div>
                <span>Emplacement</span>
                <strong>{open.zone}</strong>
              </div>
              {open.expiresAt && (
                <div>
                  <span>DLC</span>
                  <strong>{open.expiresAt.split('-').reverse().join('/')}</strong>
                </div>
              )}
            </div>
            {error && (
              <p className="kiosk-error" role="alert">
                {error}
              </p>
            )}
            <PhotoPicker camera className="kiosk-primary" disabled={sending} onPhoto={send} onError={setError}>
              <Camera size={20} />
              {sending ? 'Envoi…' : open.photoId ? 'Changer la photo' : 'Prendre une photo'}
            </PhotoPicker>
          </div>
        </div>
      )}
    </section>
  );
}

type Log = TemperatureValues & { id: string; date: string; at: string; actor: string };
type Temperatures = { today: string; equipment: Equipment[]; logs: Log[] };

export function KioskTemperatures({
  session,
  onFail,
}: {
  session: string;
  onFail: (e: unknown) => void;
}) {
  const { data, setData } = useStaffData<Temperatures>('temperatures', session, onFail);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(0);
  const names = new Map(data?.equipment.map((e) => [e.id, e]));
  const todays = data?.logs.filter((l) => l.date === data.today) ?? [];

  async function save(values: TemperatureValues) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      setData(await staffFetch<Temperatures>('temperature-save', { session, ...values }));
      haptic('success');
      setSaved((n) => n + 1);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) {
      haptic('error');
      setError(e instanceof Error ? e.message : 'Relevé non enregistré.');
      onFail(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="kiosk-page kiosk-temps">
      <header className="kiosk-page-head">
        <h1>Températures</h1>
        {data && (
          <span className={`kiosk-status ${todays.length ? 'status-working' : 'status-paused'}`}>
            {todays.length ? <Check size={16} /> : <AlertTriangle size={16} />}
            {todays.length ? `Relevé à ${time(todays[0].at)}` : 'À faire aujourd’hui'}
          </span>
        )}
      </header>
      {!data ? (
        <div className="kiosk-spinner" aria-label="Chargement" />
      ) : (
        <>
          {saved > 0 && (
            <p className="kiosk-saved" role="status">
              <Check size={18} strokeWidth={3} /> Relevé enregistré. Le responsable le voit déjà.
            </p>
          )}
          {data.equipment.length ? (
            <TemperatureForm
              key={saved}
              equipment={data.equipment}
              submitLabel="Enregistrer le relevé"
              busy={busy}
              error={error}
              onDirty={() => setError('')}
              onSubmit={save}
            />
          ) : (
            <p className="kiosk-none">Aucune machine. Le responsable peut les ajouter.</p>
          )}
          {!!data.logs.length && (
            <div className="kiosk-history">
              <h2>Derniers relevés</h2>
              {data.logs.slice(0, 10).map((l) => (
                <article key={l.id}>
                  <header>
                    <strong>{l.date === data.today ? 'Aujourd’hui' : dayName(l.date)}</strong>
                    <span>
                      {time(l.at)} · {l.actor.includes('@') ? 'Responsable' : l.actor}
                    </span>
                  </header>
                  <ul>
                    {l.readings.map((r) => {
                      const e = names.get(r.equipmentId);
                      return (
                        <li key={r.equipmentId} className={e && outOfRange(e, r.value) ? 'is-alert' : ''}>
                          {e?.name ?? 'Machine retirée'} <b>{formatTemperature(r.value)}</b>
                        </li>
                      );
                    })}
                  </ul>
                  {l.note && <p>{l.note}</p>}
                </article>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
