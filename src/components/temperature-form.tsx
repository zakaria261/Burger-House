'use client';
import { useState } from 'react';
import { AlertTriangle, Check } from 'lucide-react';
import type { Equipment, TemperatureValues } from '@/lib/model';
import { degreesText, outOfRange, parseTemperature, rangeText } from '@/lib/temperatures';

type Field = { text: string; negative: boolean };
export const KIND_LABELS = { positive: 'Machines positives', negative: 'Machines négatives' };

/** Same order as the paper sheet: positive machines first, then the freezers. */
export function TemperatureForm({
  equipment,
  initial,
  submitLabel,
  busy,
  error,
  disabled,
  reason = false,
  onSubmit,
  onDirty,
}: {
  equipment: Equipment[];
  initial?: TemperatureValues;
  submitLabel: string;
  busy: boolean;
  error: string;
  disabled?: boolean;
  /** A correction must say why. */
  reason?: boolean;
  onSubmit: (values: TemperatureValues, reason: string) => Promise<unknown> | void;
  onDirty?: () => void;
}) {
  const [fields, setFields] = useState<Record<string, Field>>(() =>
    Object.fromEntries(
      equipment.map((e) => {
        const value = initial?.readings.find((r) => r.equipmentId === e.id)?.value;
        return [
          e.id,
          value === undefined
            ? { text: '', negative: e.kind === 'negative' }
            : { text: degreesText(Math.abs(value)), negative: value < 0 },
        ];
      }),
    ),
  );
  const [note, setNote] = useState(initial?.note ?? '');
  const [why, setWhy] = useState('');
  const [localError, setLocalError] = useState('');
  // A machine added meanwhile on another screen has no field yet.
  const field = (e: Equipment): Field =>
    fields[e.id] ?? { text: '', negative: e.kind === 'negative' };
  const value = (e: Equipment) => {
    const f = field(e);
    if (!f.text.trim()) return undefined;
    const n = parseTemperature(f.text);
    return n === null ? null : f.negative ? -Math.abs(n) || 0 : n;
  };
  const change = (e: Equipment, f: Field) => {
    setLocalError('');
    setFields((all) => ({ ...all, [e.id]: f }));
    onDirty?.();
  };
  const alerts = equipment.filter((e) => {
    const v = value(e);
    return typeof v === 'number' && outOfRange(e, v);
  });
  const filled = equipment.filter((e) => typeof value(e) === 'number').length;

  return (
    <form
      className="temp-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const wrong = equipment.find((e) => value(e) === null);
        if (wrong) return setLocalError(`${wrong.name} : température mal saisie. Exemple : 3,5.`);
        if (!filled) return setLocalError('Saisissez au moins une température.');
        if (alerts.length && note.trim().length < 3)
          return setLocalError('Une température est hors norme : écrivez ce qui a été fait.');
        if (reason && why.trim().length < 5)
          return setLocalError('Précisez le motif de la correction (5 caractères minimum).');
        void onSubmit(
          {
            readings: equipment.flatMap((e) => {
              const v = value(e);
              return typeof v === 'number' ? [{ equipmentId: e.id, value: v }] : [];
            }),
            note: note.trim(),
          },
          why.trim(),
        );
      }}
    >
      {(['positive', 'negative'] as const).map((kind) => {
        const machines = equipment.filter((e) => e.kind === kind);
        return (
          !!machines.length && (
            <fieldset key={kind}>
              <legend>{KIND_LABELS[kind]}</legend>
              {machines.map((e) => {
                const f = field(e);
                const v = value(e);
                const tone =
                  v === undefined ? '' : v === null || outOfRange(e, v) ? 'is-alert' : 'is-ok';
                return (
                  <div className={`temp-field ${tone}`} key={e.id}>
                    <label htmlFor={`temp-${e.id}`}>
                      <strong>{e.name}</strong>
                      <small>{rangeText(e)}</small>
                    </label>
                    <div className="temp-input">
                      <button
                        type="button"
                        aria-label={
                          f.negative
                            ? `${e.name} : sous zéro. Passer au-dessus de zéro`
                            : `${e.name} : au-dessus de zéro. Passer sous zéro`
                        }
                        onClick={() => change(e, { ...f, negative: !f.negative })}
                      >
                        {f.negative ? '−' : '+'}
                      </button>
                      <input
                        id={`temp-${e.id}`}
                        inputMode="decimal"
                        autoComplete="off"
                        enterKeyHint="next"
                        maxLength={5}
                        placeholder="0"
                        value={f.text}
                        onFocus={(x) => x.currentTarget.select()}
                        onChange={(x) => {
                          const t = x.target.value;
                          // A sign typed on a computer keyboard moves to the button.
                          change(
                            e,
                            /[-−–]/.test(t)
                              ? { text: t.replace(/[-−–+\s]/g, ''), negative: true }
                              : { ...f, text: t.replace(/[+\s]/g, '') },
                          );
                        }}
                      />
                      <span>°C</span>
                    </div>
                    <span className="temp-mark" aria-hidden="true">
                      {tone === 'is-ok' && <Check size={17} strokeWidth={3} />}
                      {tone === 'is-alert' && <AlertTriangle size={17} />}
                    </span>
                  </div>
                );
              })}
            </fieldset>
          )
        );
      })}
      {!!alerts.length && (
        <p className="temp-warning" role="status">
          <AlertTriangle size={17} />
          {alerts.map((e) => e.name).join(', ')} hors norme : prévenez le responsable et notez ce qui
          a été fait.
        </p>
      )}
      <label className="temp-note">
        Observations{alerts.length ? ' (obligatoire)' : ''}
        <textarea
          rows={2}
          maxLength={500}
          value={note}
          placeholder={
            alerts.length ? 'Ex. porte mal fermée, produits déplacés' : 'Facultatif'
          }
          onChange={(e) => {
            setNote(e.target.value);
            setLocalError('');
            onDirty?.();
          }}
        />
      </label>
      {reason && (
        <label className="temp-note">
          Motif de la correction
          <input
            maxLength={300}
            value={why}
            placeholder="Ex. erreur de saisie"
            onChange={(e) => {
              setWhy(e.target.value);
              setLocalError('');
            }}
          />
        </label>
      )}
      {(localError || error) && (
        <p className="form-error" role="alert">
          {localError || error}
        </p>
      )}
      <button className="button button-primary full temp-submit" disabled={busy || disabled}>
        {busy
          ? 'Enregistrement…'
          : `${submitLabel}${filled ? ` · ${filled}/${equipment.length}` : ''}`}
      </button>
    </form>
  );
}
