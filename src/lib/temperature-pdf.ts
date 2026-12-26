import { jsPDF } from 'jspdf';
import autoTable, { type CellDef, type RowInput } from 'jspdf-autotable';
import { today, type Equipment, type State } from './model';
import {
  dayTemperatures,
  degreesText,
  initials,
  monthDays,
  monthEquipment,
  outOfRange,
  rangeText,
} from './temperatures';

type Color = [number, number, number];
const INK: Color = [28, 28, 30];
const MUTED: Color = [110, 110, 115];
const LINE: Color = [222, 224, 218];
const SOFT: Color = [246, 247, 244];
const BRAND: Color = [151, 215, 101];
const GREEN: Color = [57, 123, 41];
const GREEN_SOFT: Color = [234, 244, 227];
const BLUE: Color = [32, 98, 158];
const BLUE_SOFT: Color = [229, 239, 249];
const RED: Color = [190, 32, 32];
const RED_SOFT: Color = [253, 226, 224];
const MARGIN = 12;
const TOP = 34;
const BOTTOM = 15;

/** The built-in PDF fonts only hold Western characters: no typographic minus, no emoji. */
const clean = (text: string) =>
  text
    .replace(/[−‐‑]/g, '-')
    .replace(/[\u202f\u2009\u00a0]/g, ' ')
    .replace(/[^\n\x20-\x7e\u00a1-\u00ff€‚„…‘’“”•–—ŒœŠšŽžŸ]/g, '')
    .trim();
const format = (value: string, options: Intl.DateTimeFormatOptions) =>
  clean(
    new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', ...options }).format(
      new Date(value.length === 10 ? value + 'T12:00:00Z' : value),
    ),
  );
const time = (value: string) => format(value, { hour: '2-digit', minute: '2-digit' });
const shortDay = (value: string) => format(value, { day: '2-digit', month: '2-digit', year: 'numeric' });
const person = (actor: string) => clean(actor.includes('@') ? actor.split('@')[0] : actor);
const degrees = (n: number) => clean(degreesText(n));
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Everything the document says, computed apart from its layout. */
export function temperatureReport(state: State, month: string, now = today()) {
  const machines = monthEquipment(state, month);
  const first = state.temperatures.reduce((a, t) => (t.date < a ? t.date : a), '9999');
  const days = monthDays(month)
    .filter((d) => d <= now)
    .map((d) => dayTemperatures(state, d));
  const logs = days.flatMap((d) => d.logs);
  const summary = machines.map((machine) => {
    const values = days.flatMap((d) => d.values[machine.id] ?? []);
    return {
      machine,
      count: values.length,
      min: values.length ? Math.min(...values) : null,
      max: values.length ? Math.max(...values) : null,
      average: values.length
        ? Math.round((values.reduce((a, v) => a + v, 0) / values.length) * 10) / 10
        : null,
      alerts: values.filter((v) => outOfRange(machine, v)).length,
    };
  });
  const byId = new Map(machines.map((m) => [m.id, m]));
  const alerts = logs.flatMap((log) =>
    log.readings.flatMap((r) => {
      const machine = byId.get(r.equipmentId);
      return machine && outOfRange(machine, r.value) ? [{ log, machine, value: r.value }] : [];
    }),
  );
  return {
    machines,
    days: days.map((d) => ({ ...d, forgotten: !d.logs.length && d.date < now && d.date >= first })),
    summary,
    alerts,
    corrections: logs.flatMap((log) => (log.corrections ?? []).map((c) => ({ log, ...c }))),
    people: [...new Set(logs.map((l) => person(l.actor)))].sort((a, b) => a.localeCompare(b, 'fr')),
    readings: summary.reduce((a, s) => a + s.count, 0),
    daysDone: days.filter((d) => d.logs.length).length,
    /** Days to fill: from the very first reading ever made, up to today. */
    daysDue: days.filter((d) => d.date >= first).length,
  };
}

/** A4 monthly record for health inspections: the daily sheet, then the summary and the deviations. */
export function temperaturePdf(
  state: State,
  month: string,
  { logo, now = new Date() }: { logo?: string; now?: Date } = {},
) {
  const report = temperatureReport(state, month, today(now));
  const { machines } = report;
  const title = capital(format(month + '-15', { month: 'long', year: 'numeric' }));
  const doc = new jsPDF({ format: 'a4', orientation: machines.length > 9 ? 'landscape' : 'portrait' });
  doc.setProperties({ title: `Relevé des températures - ${title}`, author: 'Burger House' });
  const width = doc.internal.pageSize.getWidth();
  const height = doc.internal.pageSize.getHeight();
  const inner = width - MARGIN * 2;

  const header = () => {
    doc.setFillColor(0, 0, 0).rect(0, 0, width, 27, 'F');
    doc.setFillColor(...BRAND).rect(0, 27, width, 1.2, 'F');
    if (logo) doc.addImage(logo, 'JPEG', MARGIN, 2.5, 22, 22, 'logo', 'FAST');
    const x = logo ? MARGIN + 28 : MARGIN;
    doc.setTextColor(255, 255, 255).setFont('helvetica', 'bold').setFontSize(17);
    doc.text('Relevé des températures', x, 13);
    doc.setTextColor(200, 204, 196).setFont('helvetica', 'normal').setFontSize(9);
    doc.text('Burger House · Saint-Rambert-d’Albon', x, 19.5);
    doc.setTextColor(...BRAND).setFont('helvetica', 'bold').setFontSize(14);
    doc.text(title, width - MARGIN, 13, { align: 'right' });
  };
  const table = {
    theme: 'plain' as const,
    margin: { top: TOP, bottom: BOTTOM, left: MARGIN, right: MARGIN },
    rowPageBreak: 'avoid' as const,
    styles: {
      font: 'helvetica',
      fontSize: 8,
      textColor: INK,
      cellPadding: { top: 1.3, bottom: 1.3, left: 1.4, right: 1.4 },
      lineColor: LINE,
      lineWidth: 0.15,
      valign: 'middle' as const,
    },
    headStyles: { fillColor: SOFT, fontStyle: 'bold' as const, fontSize: 7.5 },
  };
  const endY = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;

  // Key figures.
  const tiles: [string, string, boolean?][] = [
    [`${report.daysDone} / ${report.daysDue}`, 'jours relevés', report.daysDone < report.daysDue],
    [String(report.readings), 'températures mesurées'],
    [String(report.alerts.length), 'hors norme', report.alerts.length > 0],
    [
      report.readings
        ? `${degrees(Math.floor(((report.readings - report.alerts.length) / report.readings) * 1000) / 10)} %`
        : '-',
      'de mesures conformes',
    ],
  ];
  const gap = 3;
  const tile = (inner - gap * 3) / 4;
  tiles.forEach(([value, label, alert], i) => {
    const x = MARGIN + i * (tile + gap);
    doc.setFillColor(...(alert ? RED_SOFT : SOFT)).roundedRect(x, TOP, tile, 15, 2, 2, 'F');
    doc.setTextColor(...(alert ? RED : INK)).setFont('helvetica', 'bold').setFontSize(13);
    doc.text(value, x + 4, TOP + 7);
    doc.setTextColor(...MUTED).setFont('helvetica', 'normal').setFontSize(7.5);
    doc.text(label, x + 4, TOP + 11.8);
  });

  // Daily sheet, same columns as the former Excel file.
  const count = (kind: Equipment['kind']) => machines.filter((m) => m.kind === kind).length;
  const tint = (kind: Equipment['kind']) =>
    kind === 'positive'
      ? { fillColor: GREEN_SOFT, textColor: GREEN }
      : { fillColor: BLUE_SOFT, textColor: BLUE };
  const groups: CellDef[] = (['positive', 'negative'] as const)
    .filter(count)
    .map((kind) => ({
      content: kind === 'positive' ? 'Froid positif' : 'Froid négatif',
      colSpan: count(kind),
      styles: { ...tint(kind), halign: 'center' },
    }));
  const dayWidth = 17;
  const signWidth = 16;
  const machineWidth = Math.min(17, (inner - dayWidth - signWidth - 34) / Math.max(1, machines.length));
  const noteWidth = inner - dayWidth - signWidth - machines.length * machineWidth;
  autoTable(doc, {
    ...table,
    startY: TOP + 19,
    head: [
      [
        { content: 'Jour', rowSpan: 2 },
        ...groups,
        { content: 'Observations', rowSpan: 2 },
        { content: 'Initiales', rowSpan: 2, styles: { halign: 'center' } },
      ],
      machines.map((m) => ({
        content: clean(m.name),
        styles: { ...tint(m.kind), halign: 'center' as const, fontSize: 7 },
      })),
    ],
    body: report.days.map((d): RowInput => {
      const weekend = [0, 6].includes(new Date(d.date + 'T12:00:00Z').getUTCDay());
      const base = weekend ? { fillColor: SOFT } : {};
      return [
        {
          content: `${d.date.slice(8)} ${format(d.date, { weekday: 'short' })}`,
          styles: { ...base, fontStyle: 'bold' },
        },
        ...machines.map((m): CellDef => {
          const alert = d.alerts.includes(m.id);
          return {
            content: (d.values[m.id] ?? []).map(degrees).join(' / '),
            styles: {
              ...base,
              halign: 'center',
              fontSize: 7.5,
              cellPadding: { top: 1.4, bottom: 1.4, left: 0.5, right: 0.5 },
              ...(alert ? { fillColor: RED_SOFT, textColor: RED, fontStyle: 'bold' as const } : {}),
            },
          };
        }),
        {
          content: d.forgotten
            ? 'Pas de relevé'
            : [...new Set(d.logs.map((l) => clean(l.note)).filter(Boolean))].join(' · '),
          styles: {
            ...base,
            fontSize: 7,
            ...(d.forgotten ? { textColor: MUTED, fontStyle: 'italic' as const } : {}),
          },
        },
        {
          content: [...new Set(d.logs.map((l) => initials(person(l.actor))))].join(', '),
          styles: { ...base, halign: 'center' },
        },
      ];
    }),
    columnStyles: {
      0: { cellWidth: dayWidth },
      ...Object.fromEntries(machines.map((_, i) => [i + 1, { cellWidth: machineWidth }])),
      [machines.length + 1]: { cellWidth: noteWidth },
      [machines.length + 2]: { cellWidth: signWidth },
    },
  });

  // Summary, deviations and signature.
  doc.addPage();
  let y = TOP + 4;
  const section = (text: string, detail: string) => {
    if (y > height - 45) {
      doc.addPage();
      y = TOP + 4;
    }
    doc.setTextColor(...INK).setFont('helvetica', 'bold').setFontSize(12).text(text, MARGIN, y);
    doc.setTextColor(...MUTED).setFont('helvetica', 'normal').setFontSize(8).text(detail, MARGIN, y + 4.8);
    y += 8;
  };
  const roomy = {
    ...table,
    styles: { ...table.styles, cellPadding: { top: 2, bottom: 2, left: 2, right: 2 } },
  };
  section('Synthèse par machine', 'Températures en °C, comparées à la plage réglée pour chaque machine.');
  autoTable(doc, {
    ...roomy,
    startY: y,
    head: [['Machine', 'Plage normale', 'Mesures', 'Mini', 'Maxi', 'Moyenne', 'Hors norme']],
    body: report.summary.map((s): RowInput => {
      const centered = { halign: 'center' as const };
      const value = (n: number | null): CellDef => ({
        content: n === null ? '-' : degrees(n),
        styles: centered,
      });
      return [
        { content: clean(s.machine.name), styles: { fontStyle: 'bold', textColor: tint(s.machine.kind).textColor } },
        capital(clean(rangeText(s.machine))),
        { content: String(s.count), styles: centered },
        value(s.min),
        value(s.max),
        value(s.average),
        {
          content: s.count ? String(s.alerts) : '-',
          styles: {
            ...centered,
            fontStyle: 'bold',
            ...(s.alerts
              ? { fillColor: RED_SOFT, textColor: RED }
              : s.count
                ? { fillColor: GREEN_SOFT, textColor: GREEN }
                : {}),
          },
        },
      ];
    }),
    didParseCell: (c) => {
      if (c.section === 'head' && c.column.index > 1) c.cell.styles.halign = 'center';
    },
  });
  y = endY() + 12;

  section(
    'Températures hors norme',
    report.alerts.length
      ? 'Chaque écart avec l’observation notée au moment du relevé.'
      : report.readings
        ? 'Aucun écart ce mois-ci : toutes les mesures sont dans la plage normale.'
        : 'Aucune mesure enregistrée ce mois-ci.',
  );
  if (report.alerts.length) {
    autoTable(doc, {
      ...roomy,
      startY: y,
      head: [['Date', 'Heure', 'Machine', 'Mesure', 'Observation', 'Relevé par']],
      body: report.alerts.map(({ log, machine, value }): RowInput => [
        shortDay(log.date),
        time(log.at),
        clean(machine.name),
        { content: `${degrees(value)} °C`, styles: { textColor: RED, fontStyle: 'bold' } },
        clean(log.note) || '-',
        person(log.actor),
      ]),
      columnStyles: {
        0: { cellWidth: 22 },
        1: { cellWidth: 15 },
        2: { cellWidth: 32 },
        3: { cellWidth: 20 },
        5: { cellWidth: 32 },
      },
    });
    y = endY() + 12;
  } else y += 6;

  if (report.corrections.length) {
    section('Corrections', 'Relevés modifiés après coup. Les valeurs d’origine restent dans l’application.');
    autoTable(doc, {
      ...roomy,
      startY: y,
      head: [['Relevé du', 'Corrigé le', 'Par', 'Motif']],
      body: report.corrections.map((c) => [
        `${shortDay(c.log.date)} à ${time(c.log.at)}`,
        `${shortDay(c.at)} à ${time(c.at)}`,
        person(c.actor),
        clean(c.reason),
      ]),
      columnStyles: { 0: { cellWidth: 36 }, 1: { cellWidth: 36 }, 2: { cellWidth: 32 } },
    });
    y = endY() + 12;
  }

  if (y > height - BOTTOM - 38) {
    doc.addPage();
    y = TOP + 4;
  }
  const half = (inner - 6) / 2;
  const box = (x: number, label: string) => {
    doc.setDrawColor(...LINE).setLineWidth(0.3).roundedRect(x, y, half, 32, 2, 2, 'S');
    doc.setTextColor(...INK).setFont('helvetica', 'bold').setFontSize(9).text(label, x + 4, y + 6.5);
    doc.setTextColor(...MUTED).setFont('helvetica', 'normal').setFontSize(8);
  };
  box(MARGIN, 'Relevés effectués par');
  const people = doc.splitTextToSize(
    report.people.map((p) => `${p} (${initials(p)})`).join(', ') || '-',
    half - 8,
  ) as string[];
  doc.text(people.slice(0, 5), MARGIN + 4, y + 12);
  box(MARGIN + half + 6, 'Visa du responsable');
  doc.text('Date et signature', MARGIN + half + 10, y + 12);

  // Same header and footer on every page, once their number is known.
  const pages = doc.getNumberOfPages();
  const stamp = `Édité le ${shortDay(now.toISOString())} à ${time(now.toISOString())}`;
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page);
    header();
    doc.setDrawColor(...LINE).setLineWidth(0.2).line(MARGIN, height - 11, width - MARGIN, height - 11);
    doc.setTextColor(...MUTED).setFont('helvetica', 'normal').setFontSize(7.5);
    doc.text(`${stamp} · Températures en °C, en rouge : hors norme`, MARGIN, height - 6.5);
    doc.text(`Page ${page} / ${pages}`, width - MARGIN, height - 6.5, { align: 'right' });
  }
  return doc;
}
