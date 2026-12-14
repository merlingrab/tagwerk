// Kleine Bausteine: Elemente, Symbole, Formatierung, Diagramme.
import { niceTicks } from './logic.js';

const SVG = 'http://www.w3.org/2000/svg';

function build(el, props, kids) {
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  // Text wird immer als Textknoten eingefügt, nie als HTML.
  el.append(...kids.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
export const h = (tag, props, ...kids) => build(document.createElement(tag), props, kids);
export const s = (tag, props, ...kids) => build(document.createElementNS(SVG, tag), props, kids);

const ICONS = {
  bell: ['M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z', 'M10 21.2h4'],
  habit: ['M2 12h3.2', 'M18.8 12H22', 'M5.2 12a6.8 6.8 0 1 0 13.6 0 6.8 6.8 0 1 0-13.6 0', 'M9 12.2l2.2 2.2 4-4.4'],
  todo: ['M3.5 6.5l1.5 1.5 2.5-3', 'M3.5 16.5L5 18l2.5-3', 'M11.5 6.5h9', 'M11.5 16.5h9'],
  oar: ['M4 20L14.5 9.5', 'M13 8l3 3 4.6-4.2a1.8 1.8 0 0 0 .1-2.6l-.9-.9a1.8 1.8 0 0 0-2.6.1z', 'M7 14.5l2.5 2.5'],
  stats: ['M5 20v-7', 'M12 20V4', 'M19 20v-11'],
  plus: ['M12 5v14', 'M5 12h14'],
  check: ['M4.5 12.5l5 5 10-11'],
  calendar: ['M4 6.5h16v14H4z', 'M4 10.8h16', 'M8.5 3.5v3', 'M15.5 3.5v3'],
  calendarDone: ['M4 6.5h16v14H4z', 'M4 10.8h16', 'M8.5 3.5v3', 'M15.5 3.5v3', 'M9 15.6l2.2 2.1 3.9-4.1'],
  gear: ['M4 7h9', 'M17.5 7H20', 'M4 17h2.5', 'M11 17h9', 'M13 7a2.2 2.2 0 1 0 4.5 0A2.2 2.2 0 1 0 13 7', 'M6.5 17a2.2 2.2 0 1 0 4.5 0 2.2 2.2 0 1 0-4.5 0'],
};
export const icon = (name) =>
  s('svg', { class: 'i', viewBox: '0 0 24 24', 'aria-hidden': 'true' }, ICONS[name].map((d) => s('path', { d })));

export const fmt = (n, digits = 1) => n.toLocaleString('de-CH', { maximumFractionDigits: digits });

export function duration(sec) {
  if (!sec) return '';
  const t = Math.round(sec);
  const hh = Math.floor(t / 3600);
  const mm = Math.floor((t % 3600) / 60);
  const ss = t % 60;
  return [hh && `${hh} h`, mm && `${mm} min`, ss && `${ss} s`].filter(Boolean).join(' ');
}

const round = (x, y, w, hgt, r) => {
  const q = Math.min(r, hgt, w / 2);
  return `M${x} ${y + hgt}V${y + q}Q${x} ${y} ${x + q} ${y}H${x + w - q}Q${x + w} ${y} ${x + w} ${y + q}V${y + hgt}Z`;
};

/**
 * Gestapelte Säulen mit Auswahl per Tippen, Maus oder Tastatur.
 * rows: [{label, long, boot, ergo}], series: [{key, name, color}]
 */
export function columnChart({ rows, series, width, name }) {
  const H = 190;
  const left = 34;
  const bottom = 22;
  const top = 8;
  const plotH = H - bottom - top;
  const total = (r) => series.reduce((a, x) => a + r[x.key], 0);
  const ticks = niceTicks(Math.max(...rows.map(total)));
  const y = (v) => top + plotH * (1 - v / ticks.at(-1));
  const band = (width - left) / rows.length;
  const bw = Math.min(24, band * 0.62);

  const readout = h('p', { class: 'readout', 'aria-live': 'polite' });
  const select = (i) => {
    bands.forEach((b, j) => b.classList.toggle('on', i === j));
    const r = rows[i];
    readout.replaceChildren(
      h('b', {}, `${fmt(total(r))} km`),
      ` ${r.long}`,
      h('br'),
      series.map((x) => `${x.name} ${fmt(r[x.key])} km`).join(' · '),
    );
  };

  const bands = rows.map((r, i) => {
    const x0 = left + band * i;
    const x = x0 + (band - bw) / 2;
    const shown = series.filter((q) => r[q.key] > 0);
    let sum = 0;
    const bars = shown.map((q, j) => {
      const y0 = y(sum);
      sum += r[q.key];
      const gap = j > 0 ? 2 : 0;
      const height = Math.max(1, y0 - y(sum) - gap);
      const last = j === shown.length - 1;
      return s('path', { d: round(x, y0 - gap - height, bw, height, last ? 4 : 0), style: `fill:${q.color}` });
    });
    return s('g', {
      class: 'band', tabindex: 0, role: 'img',
      'aria-label': `${r.long}: ${series.map((q) => `${q.name} ${fmt(r[q.key])} km`).join(', ')}`,
      onclick: () => select(i), onfocus: () => select(i),
      onpointerenter: (e) => e.pointerType === 'mouse' && select(i),
    },
    s('rect', { class: 'hit', x: x0, y: top, width: band, height: H - top, rx: 6 }),
    s('g', { class: 'bars' }, bars),
    // Bei 12 Säulen nur jede zweite beschriften, gezählt ab der aktuellen.
    (rows.length - 1 - i) % 2 === 0 || r.label.length < 4
      ? s('text', { x: x0 + band / 2, y: H - 5, 'text-anchor': 'middle' }, r.label) : null);
  });

  const svg = s('svg', { class: 'plot', viewBox: `0 0 ${width} ${H}`, role: 'group', 'aria-label': name },
    ticks.map((t) => [
      s('line', { class: t ? 'grid' : 'base', x1: left, x2: width, y1: y(t), y2: y(t) }),
      s('text', { x: left - 8, y: y(t) + 4, 'text-anchor': 'end' }, fmt(t, 2)),
    ]).flat(),
    bands);
  select(rows.length - 1);
  return [readout, svg];
}

export const table = (heads, rows) =>
  h('details', {}, h('summary', {}, 'Als Tabelle anzeigen'),
    h('table', {},
      h('thead', {}, h('tr', {}, heads.map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, rows.map(([first, ...rest]) =>
        h('tr', {}, h('th', { scope: 'row' }, first), rest.map((c) => h('td', {}, c)))))));
