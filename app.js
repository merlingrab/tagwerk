import * as db from './db.js';
import * as L from './logic.js';
import * as push from './push.js';
import { h, icon, fmt, duration, columnChart, table } from './ui.js';

const $ = (id) => document.getElementById(id);
const DAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const CATEGORIES = ['Lehre', 'Schule', 'Privat'];
const BACKUP_EVERY = 14; // Tage
// Vorerst ausgeblendet: Trainings-Tab und Trainingsstatistik. Mit true ist beides wieder da.
// Erfasste Einheiten bleiben gespeichert und im Backup.
const SHOW_TRAINING = false;

const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

const state = { reminders: [], habits: [], todos: [], workouts: [] };
// push: { url, code }, sobald eingerichtet
const meta = { lastExport: '', hideDone: false, firstUse: '', push: null, pushError: '' };
const ui = { tab: localStorage.getItem('tagwerk-tab') || 'reminders', category: null, unit: 'weeks' };

const today = () => L.toDay(new Date());
const now = () => L.toStamp(new Date());
const newId = () => crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

/* ---------- Formatierung ---------- */

const dateFmt = (opts) => {
  const f = new Intl.DateTimeFormat('de-CH', opts);
  return (day) => f.format(L.fromDay(day));
};
const longDate = dateFmt({ weekday: 'short', day: 'numeric', month: 'short' });
const yearDate = dateFmt({ day: 'numeric', month: 'short', year: 'numeric' });
const shortDate = dateFmt({ day: 'numeric', month: 'numeric' });
const monthYear = dateFmt({ month: 'long', year: 'numeric' });
const monthName = dateFmt({ month: 'short' });

function dayLabel(day) {
  const t = today();
  if (day === t) return 'Heute';
  if (day === L.addDays(t, 1)) return 'Morgen';
  if (day === L.addDays(t, -1)) return 'Gestern';
  return day.slice(0, 4) === t.slice(0, 4) ? longDate(day) : yearDate(day);
}
const whenLabel = (stamp) => `${dayLabel(stamp.slice(0, 10))}, ${stamp.slice(11)}`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const repeatLabel = (r) => ({
  none: '',
  daily: 'täglich',
  weekly: 'wöchentlich',
  days: r.days.map((d) => DAYS[d]).join(', '),
})[r.repeat];

/* ---------- Speichern ---------- */

const failed = (err) => {
  console.error(err);
  toast('Speichern fehlgeschlagen. Bitte nochmals versuchen.');
};

async function save(store, item) {
  try {
    await db.put(store, item);
  } catch (err) {
    failed(err);
    return false;
  }
  const i = state[store].findIndex((x) => x.id === item.id);
  if (i < 0) state[store].push(item);
  else state[store][i] = item;
  if (!meta.firstUse) setMeta('firstUse', today());
  render();
  if (store === 'reminders') syncPush();
  return true;
}

async function removeItem(store, item, message) {
  try {
    await db.remove(store, item.id);
  } catch (err) {
    failed(err);
    return false;
  }
  state[store] = state[store].filter((x) => x.id !== item.id);
  render();
  if (store === 'reminders') syncPush();
  toast(message, 'Rückgängig', () => save(store, item));
  return true;
}

function setMeta(key, value) {
  meta[key] = value;
  return db.setMeta(key, value).catch(failed);
}

/* ---------- Push ---------- */

let syncing = false;
let syncAgain = false;

/** Hält den Push-Server aktuell. Scheitert es (z. B. offline), folgt der nächste Versuch beim Öffnen. */
async function syncPush() {
  if (!meta.push) return;
  if (syncing) {
    syncAgain = true;
    return;
  }
  syncing = true;
  let problem = '';
  do {
    syncAgain = false;
    try {
      await push.sync(meta.push, state.reminders);
      problem = '';
    } catch (err) {
      console.warn(err);
      problem = err.message;
    }
  } while (syncAgain && meta.push);
  syncing = false;
  if (meta.push && problem !== meta.pushError) {
    setMeta('pushError', problem);
    render();
  }
}

/* ---------- Meldungen ---------- */

let toastTimer;
function toast(message, action, run) {
  clearTimeout(toastTimer);
  const el = $('toast');
  el.replaceChildren(h('span', {}, message),
    action ? h('button', { type: 'button', onclick: () => { el.hidden = true; run(); } }, action) : '');
  el.hidden = false;
  toastTimer = setTimeout(() => { el.hidden = true; }, action ? 8000 : 4000);
}

/* ---------- Dateien weitergeben ---------- */

/** Gibt true zurück, wenn die Datei geteilt oder heruntergeladen wurde. */
async function deliver(name, type, content) {
  const file = new File([content], name, { type });
  if (isIOS && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return true;
    } catch (err) {
      if (err.name === 'AbortError') return false;
      console.warn('Teilen nicht möglich, weiche auf Download aus', err);
    }
  }
  const url = URL.createObjectURL(file);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return true;
}

// Name des Kurzbefehls auf dem iPhone, der die Termine in den Kalender «Tagwerk» schreibt.
const SHORTCUT = 'Tagwerk';
const CAL_WEEKS = 8;

/** 'on' übernommen, 'stale' veraltet, 'renew' läuft bald aus, '' noch nicht übernommen. */
function calState(r) {
  if (meta.push || !r.exported) return '';
  if (r.exported !== L.reminderSignature(r)) return 'stale';
  const soon = `${L.addDays(today(), 14)}T23:59`;
  return r.repeat !== 'none' && r.calUntil && r.calUntil < soon ? 'renew' : 'on';
}

async function toCalendar(list) {
  if (!isIOS) {
    // Am Computer gibt es keine Kurzbefehle: Kalenderdatei herunterladen.
    const name = list.length === 1 ? 'erinnerung.ics' : 'erinnerungen.ics';
    if (!(await deliver(name, 'text/calendar', L.buildIcs(list)))) return;
    for (const r of list) await save('reminders', { ...r, exported: L.reminderSignature(r), calUntil: '' });
    toast('Kalenderdatei gesichert.');
    return;
  }
  const t = now();
  let lines = [];
  const updates = [];
  for (const r of list) {
    let e = L.shortcutEntries(r, t, CAL_WEEKS);
    // Nichts Neues: die Person will den Termin nochmals eintragen.
    if (!e.lines.length && list.length === 1) e = L.shortcutEntries({ ...r, calUntil: '' }, t, CAL_WEEKS);
    if (!e.lines.length) continue;
    lines = lines.concat(e.lines);
    updates.push({ ...r, exported: L.reminderSignature(r), calUntil: e.until });
  }
  if (!lines.length) {
    toast('Keine kommenden Termine zum Übernehmen.');
    return;
  }
  location.href = L.shortcutUrl(SHORTCUT, lines);
  for (const r of updates) await save('reminders', r);
}

async function exportBackup() {
  const ok = await deliver(`tagwerk-backup-${today()}.json`, 'application/json',
    JSON.stringify(L.buildBackup(state), null, 2));
  if (!ok) return;
  await setMeta('lastExport', today());
  $('sheet').close();
  render();
  toast('Backup erstellt.');
}

const entryCount = (data) => L.STORES.reduce((a, s) => a + data[s].length, 0);

function backupDue() {
  if (!entryCount(state)) return false;
  return L.addDays(meta.lastExport || meta.firstUse || today(), BACKUP_EVERY) <= today();
}

/* ---------- Gemeinsame Teile ---------- */

const empty = (name, title, text) => h('div', { class: 'empty' }, icon(name), h('h2', {}, title), h('p', {}, text));

const group = (title, items, { side = '', alert = false } = {}) => items.length
  ? h('section', { class: alert ? 'group alert' : 'group' },
    h('h2', {}, title, side && h('span', {}, side)),
    h('div', { class: 'card' }, items))
  : null;

const checkButton = (key, on, label, toggle) =>
  h('button', { type: 'button', class: 'check', 'data-k': key, 'aria-pressed': String(on), 'aria-label': label, onclick: toggle },
    h('i', {}, icon('check')));

const mainButton = (item, sub, open) =>
  h('button', { type: 'button', class: 'main', onclick: open }, h('b', {}, item.title), sub && h('span', {}, sub));

/* ---------- Erinnerungen ---------- */

const pushNote = () => meta.push && meta.pushError
  ? h('div', { class: 'card note', role: 'status' }, h('b', {}, 'Benachrichtigungen sind nicht aktuell'),
    h('p', {}, `${meta.pushError} Deine letzten Änderungen fehlen dort noch.`),
    h('button', { type: 'button', class: 'text-btn', onclick: syncPush }, 'Nochmals versuchen'))
  : null;

function viewReminders() {
  if (!state.reminders.length) {
    return [pushNote(), empty('bell', 'Noch keine Erinnerungen', meta.push
      ? 'Lege mit dem Plus-Knopf eine an. Das iPhone benachrichtigt dich dann zur gewählten Zeit.'
      : 'Lege mit dem Plus-Knopf eine an. Tippe danach auf das Kalendersymbol, damit dich das iPhone benachrichtigt.')];
  }
  const t = now();
  const groups = { due: [], today: [], later: [], done: [] };
  for (const r of state.reminders) {
    const { due, next } = L.reminderStatus(r, t);
    const key = due ? 'due' : !next ? 'done' : next.slice(0, 10) === today() ? 'today' : 'later';
    groups[key].push({ r, at: due || next || `${r.date}T${r.time}` });
  }

  const row = ({ r, at }, done = false) => {
    const state = calState(r);
    const sync = state === 'renew' ? 'stale' : state;
    const sub = [whenLabel(at), repeatLabel(r), state === 'stale' && 'Kalender veraltet',
      state === 'renew' && 'Kalender verlängern'].filter(Boolean).join(' · ');
    const toggle = () => {
      const before = r.doneUntil;
      save('reminders', { ...r, doneUntil: done ? '' : at }).then((ok) => ok && !done
        && toast('Erledigt.', 'Rückgängig', () => save('reminders', { ...r, doneUntil: before })));
    };
    return h('div', { class: done ? 'row done' : 'row' },
      checkButton(`r${r.id}`, done, `${r.title} ${done ? 'wieder öffnen' : 'erledigen'}`, toggle),
      mainButton(r, sub, () => formReminder(r)),
      !done && !meta.push && h('button', {
        type: 'button', class: `icon-btn ${sync}`, onclick: () => toCalendar([r]),
        'aria-label': `${r.title} ${sync === 'on' ? 'nochmals ' : ''}in den Kalender übernehmen`,
      }, icon(sync === 'on' ? 'calendarDone' : 'calendar')));
  };
  const rows = (list, done) => list.sort((a, b) => a.at.localeCompare(b.at)).map((x) => row(x, done));

  return [
    pushNote(),
    group('Fällig', rows(groups.due), { alert: true }),
    group('Heute', rows(groups.today)),
    group('Demnächst', rows(groups.later)),
    group('Erledigt', rows(groups.done, true).reverse()),
  ];
}

/* ---------- Gewohnheiten ---------- */

function toggleHabit(habit, day) {
  const done = habit.done.includes(day)
    ? habit.done.filter((d) => d !== day)
    : [...habit.done, day].sort();
  save('habits', { ...habit, done });
}

const streakUnit = (x, n) => (x.kind === 'daily' ? plural(n, 'Tag', 'Tage') : plural(n, 'Woche', 'Wochen'));

function viewHabits() {
  if (!state.habits.length) {
    return [empty('habit', 'Noch keine Gewohnheiten', 'Lege mit dem Plus-Knopf eine an, zum Beispiel «Dehnen» täglich oder «Rudern» dreimal pro Woche.')];
  }
  const t = today();
  const week = Array.from({ length: 7 }, (_, i) => L.addDays(t, i - 6));
  return [h('div', {}, state.habits.map((x) => {
    const { current } = L.streaks(x, t);
    const sub = x.kind === 'daily' ? 'Täglich' : `${L.countInWeek(x, L.weekStart(t))} von ${x.target} diese Woche`;
    return h('section', { class: 'card habit' },
      h('div', { class: 'head' },
        mainButton(x, sub, () => formHabit(x)),
        h('div', { class: 'side' }, streakUnit(x, current), h('small', {}, 'in Folge'))),
      h('div', { class: 'line' }, week.map((d) => {
        const on = x.done.includes(d);
        return h('button', {
          type: 'button', class: d === t ? 'buoy today' : 'buoy', 'data-k': `h${x.id}${d}`, 'aria-pressed': String(on),
          'aria-label': `${x.title}, ${dayLabel(d)}`, onclick: () => toggleHabit(x, d),
        }, h('i', {}, icon('check')), d === t ? 'Heute' : DAYS[L.weekday(d)]);
      })));
  }))];
}

/* ---------- To-dos ---------- */

const allCategories = () => [...new Set([...CATEGORIES, ...state.todos.map((t) => t.category).filter(Boolean)])];

function viewTodos() {
  if (!state.todos.length) {
    return [empty('todo', 'Noch keine Aufgaben', 'Lege mit dem Plus-Knopf eine an. Fälligkeitsdatum und Kategorie sind freiwillig.')];
  }
  const used = allCategories().filter((c) => state.todos.some((t) => t.category === c));
  if (!used.includes(ui.category)) ui.category = null;
  const list = state.todos.filter((t) => !ui.category || t.category === ui.category);
  const t = today();
  const open = list.filter((x) => !x.done).sort((a, b) => a.due.localeCompare(b.due) || a.created.localeCompare(b.created));
  const done = list.filter((x) => x.done).sort((a, b) => b.doneAt.localeCompare(a.doneAt));

  const row = (x) => {
    const toggle = async () => {
      const ok = await save('todos', { ...x, done: !x.done, doneAt: x.done ? '' : now() });
      if (ok && !x.done) toast('Erledigt.', 'Rückgängig', () => save('todos', x));
    };
    const sub = [x.due && dayLabel(x.due), !ui.category && x.category].filter(Boolean).join(' · ');
    return h('div', { class: x.done ? 'row done' : 'row' },
      checkButton(`t${x.id}`, x.done, `${x.title} ${x.done ? 'wieder öffnen' : 'erledigen'}`, toggle),
      mainButton(x, sub, () => formTodo(x)));
  };

  const chip = (label, value) => h('button', {
    type: 'button', class: 'chip', 'data-k': `c${label}`, 'aria-pressed': String(ui.category === value),
    onclick: () => { ui.category = value; render(); },
  }, label);

  return [
    used.length ? h('div', { class: 'filters', role: 'group', 'aria-label': 'Nach Kategorie filtern' },
      chip('Alle', null), used.map((c) => chip(c, c))) : null,
    group('Überfällig', open.filter((x) => x.due && x.due < t).map(row), { alert: true }),
    group('Heute', open.filter((x) => x.due === t).map(row)),
    group('Später', open.filter((x) => x.due > t).map(row)),
    group('Ohne Datum', open.filter((x) => !x.due).map(row)),
    open.length ? null : h('p', { class: 'empty' }, 'Alles erledigt.'),
    done.length ? h('button', {
      type: 'button', class: 'text-btn', 'data-k': 'hide', 'aria-expanded': String(!meta.hideDone),
      onclick: () => { setMeta('hideDone', !meta.hideDone); render(); },
    }, meta.hideDone ? `${done.length} erledigte anzeigen` : 'Erledigte ausblenden') : null,
    meta.hideDone ? null : group('Erledigt', done.map(row)),
  ];
}

/* ---------- Training ---------- */

function viewWorkouts() {
  if (!state.workouts.length) {
    return [empty('oar', 'Noch keine Einheiten', 'Erfasse mit dem Plus-Knopf dein erstes Training auf dem Wasser, auf dem Ergometer oder im Kraftraum.')];
  }
  const months = new Map();
  for (const w of [...state.workouts].sort((a, b) => b.date.localeCompare(a.date))) {
    const key = L.monthStart(w.date);
    if (!months.has(key)) months.set(key, []);
    months.get(key).push(w);
  }
  const row = (w) => {
    const split = L.split500(w);
    const sub = [dayLabel(w.date), duration(w.seconds), w.notes.split('\n')[0]].filter(Boolean).join(' · ');
    return h('div', { class: 'row' },
      mainButton({ title: L.WORKOUT_TYPES[w.type] }, sub, () => formWorkout(w)),
      w.km > 0 && h('div', { class: 'side' }, `${fmt(w.km, 2)} km`, split && h('small', {}, `${pace(split)} / 500 m`)));
  };
  return [...months].map(([m, list]) => {
    const km = L.sumKm(list);
    return group(monthYear(m), list.map(row), { side: km ? `${fmt(km)} km` : plural(list.length, 'Einheit', 'Einheiten') });
  });
}

function pace(sec) {
  const tenths = Math.round(sec * 10);
  const m = Math.floor(tenths / 600);
  return `${m}:${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}`;
}

/* ---------- Statistik ---------- */

function viewStats() {
  const t = today();
  const weeks = ui.unit === 'weeks';
  const list = L.buckets(ui.unit, t);
  const from = list[0].start;
  const inRange = state.workouts.filter((w) => w.date >= from && w.date <= t);
  const width = Math.max(260, $('view').clientWidth - 64);

  const unit = (value, label) => h('label', {},
    h('input', {
      type: 'radio', name: 'unit', 'data-k': `u${value}`, checked: ui.unit === value,
      onchange: () => { ui.unit = value; render(); },
    }), h('span', {}, label));

  const hours = inRange.reduce((a, w) => a + w.seconds, 0) / 3600;
  const tile = (label, value, suffix) => h('div', {}, h('dt', {}, label), h('dd', {}, value, suffix && h('small', {}, ` ${suffix}`)));

  return [
    h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Zeitraum' }, unit('weeks', '12 Wochen'), unit('months', '12 Monate')),
    SHOW_TRAINING && h('dl', { class: 'card tiles' },
      tile('Distanz', fmt(L.sumKm(inRange)), 'km'), tile('Einheiten', String(inRange.length)), tile('Zeit', fmt(hours), 'h')),
    SHOW_TRAINING && kmCard(inRange, list, weeks, width),
    rateCard(from, t),
    streakCard(t),
  ];
}

function kmCard(workouts, list, weeks, width) {
  const rows = L.kmByBucket(workouts, list).map((b) => ({
    ...b,
    label: weeks ? shortDate(b.start) : monthName(b.start).replace('.', '').slice(0, 3),
    long: weeks ? `${shortDate(b.start)} bis ${shortDate(b.end)}` : monthYear(b.start),
  }));
  const series = [
    { key: 'boot', name: 'Boot', color: 'var(--boot)' },
    { key: 'ergo', name: 'Ergometer', color: 'var(--ergo)' },
  ];
  const title = weeks ? 'Kilometer pro Woche' : 'Kilometer pro Monat';
  const any = rows.some((r) => r.boot || r.ergo);
  return h('section', { class: 'card chart' }, h('h2', {}, title),
    any ? [
      h('div', { class: 'legend' }, series.map((x) => h('span', { style: `--c:${x.color}` }, x.name))),
      ...columnChart({ rows, series, width, name: title }),
      table([weeks ? 'Woche ab' : 'Monat', 'Boot', 'Ergometer', 'Total'],
        rows.map((r) => [weeks ? yearDate(r.start) : r.long, fmt(r.boot), fmt(r.ergo), fmt(r.boot + r.ergo)]).reverse()),
    ] : h('p', {}, 'In diesem Zeitraum ist noch keine Distanz erfasst.'));
}

function rateCard(from, t) {
  return h('section', { class: 'card chart' }, h('h2', {}, 'Erfüllungsquote'),
    h('p', {}, state.habits.length ? 'Anteil erreichter Ziele im gewählten Zeitraum' : 'Lege zuerst eine Gewohnheit an.'),
    state.habits.map((x) => {
      const rate = L.completionRate(x, from, t);
      const pct = rate === null ? 'noch offen' : `${Math.round(rate * 100)} %`;
      return h('div', { class: 'bar' },
        h('p', {}, h('span', {}, x.title), h('span', {}, pct)),
        h('div', { class: 'track', 'aria-hidden': 'true' }, rate ? h('i', { style: `width:${rate * 100}%` }) : ''));
    }));
}

function streakCard(t) {
  if (!state.habits.length) return null;
  const section = (kind, title) => {
    const items = state.habits.filter((x) => x.kind === kind).map((x) => ({ x, ...L.streaks(x, t) }));
    if (!items.length) return null;
    const max = Math.max(1, ...items.map((i) => i.best));
    const bar = (n, cls) => h('div', { class: `track plain ${cls}`, 'aria-hidden': 'true' }, n ? h('i', { style: `width:${(n / max) * 100}%` }) : '');
    return [h('h3', {}, title), ...items.map(({ x, current, best }) => h('div', { class: 'bar' },
      h('p', {}, h('span', {}, x.title), h('span', {}, `${current}, Rekord ${best}`)),
      bar(current, ''), bar(best, 'best')))];
  };
  return h('section', { class: 'card chart' }, h('h2', {}, 'Streaks'),
    h('div', { class: 'legend' }, h('span', { style: '--c:var(--boot)' }, 'Aktuell'), h('span', { style: '--c:var(--axis)' }, 'Rekord')),
    section('daily', 'Tage in Folge'), section('weekly', 'Wochen in Folge'));
}

/* ---------- Formulare ---------- */

function openSheet({ title, body, onsave, focus }) {
  const sheet = $('sheet');
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const close = () => sheet.close();
  let busy = false;
  const form = h('form', {
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      if (busy || !onsave) return;
      busy = true;
      const problem = await onsave(new FormData(form));
      busy = false;
      if (typeof problem === 'string') {
        error.textContent = problem;
        error.hidden = false;
        error.scrollIntoView({ block: 'nearest' });
      } else if (problem !== false) close();
    },
  },
  h('div', { class: 'sheet-top' },
    h('button', { type: 'button', class: 'text-btn', onclick: close }, onsave ? 'Abbrechen' : ''),
    h('h2', { id: 'sheet-title' }, title),
    onsave ? h('button', { type: 'submit', class: 'text-btn' }, 'Sichern')
      : h('button', { type: 'button', class: 'text-btn', onclick: close }, 'Fertig')),
  h('div', { class: 'fields' }, error, body));
  if (!onsave) form.querySelector('.sheet-top button').remove();
  if (!onsave) form.querySelector('.sheet-top').prepend(h('span'));
  sheet.setAttribute('aria-labelledby', 'sheet-title');
  sheet.replaceChildren(form);
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
  if (focus) form.elements[focus]?.focus();
}

const input = (label, name, value, props = {}, hint) =>
  h('label', { class: 'field' }, label, h('input', { name, value, autocomplete: 'off', ...props }), hint && h('small', {}, hint));

const segmented = (label, name, options, value) => h('fieldset', {}, h('legend', {}, label),
  h('div', { class: 'seg' }, options.map(([v, text]) => h('label', {},
    h('input', { type: 'radio', name, value: v, checked: v === value }), h('span', {}, text)))));

const picks = (label, name, type, options, selected, cls = '') => h('fieldset', {}, h('legend', {}, label),
  h('div', { class: `picks ${cls}` }, options.map(([v, text]) => h('label', { class: 'pick' },
    h('input', { type, name, value: v, checked: selected.includes(v) }), h('span', {}, text)))));

const deleteButton = (label, store, item, message) => h('button', {
  type: 'button', class: 'btn danger',
  onclick: async () => { if (await removeItem(store, item, message)) $('sheet').close(); },
}, label);

/** Zeigt `el` nur, solange im Formular name = einer der Werte gewählt ist. */
function showWhen(root, name, values, el) {
  const update = () => { el.hidden = !values.includes(root.querySelector(`[name="${name}"]:checked`)?.value); };
  root.addEventListener('change', update);
  update();
}

function formReminder(r) {
  const soon = new Date(Date.now() + 3600000);
  const days = picks('An diesen Tagen', 'days', 'checkbox', DAYS.map((d, i) => [String(i), d]),
    (r?.days ?? []).map(String), 'week');
  const repeat = segmented('Wiederholung', 'repeat',
    [['none', 'Nie'], ['daily', 'Täglich'], ['weekly', 'Wöchentl.'], ['days', 'Wochentage']], r?.repeat ?? 'none');
  showWhen(repeat, 'repeat', ['days'], days);
  openSheet({
    title: r ? 'Erinnerung' : 'Neue Erinnerung',
    focus: r ? null : 'title',
    body: [
      input('Titel', 'title', r?.title ?? '', { enterkeyhint: 'done', maxlength: 200 }),
      h('div', { class: 'cols' },
        input('Datum', 'date', r?.date ?? L.toDay(soon), { type: 'date' }),
        input('Uhrzeit', 'time', r?.time ?? `${L.toStamp(soon).slice(11, 13)}:00`, { type: 'time' })),
      repeat, days,
      h('p', { class: 'hint' }, meta.push
        ? 'Das iPhone benachrichtigt dich zur gewählten Zeit, auf etwa eine Minute genau.'
        : 'Übernimm die Erinnerung nach dem Sichern in den Kalender, damit dich das iPhone benachrichtigt. Wie du die Einträge dort ausblendest, steht in den Einstellungen.'),
      r && deleteButton('Erinnerung löschen', 'reminders', r, r.exported && !meta.push
        ? 'Gelöscht. Den Kalendereintrag bitte separat löschen.' : 'Erinnerung gelöscht.'),
    ],
    onsave: async (f) => {
      const item = {
        id: r?.id ?? newId(), title: f.get('title').trim(), date: f.get('date'), time: f.get('time').slice(0, 5),
        repeat: f.get('repeat'), days: f.get('repeat') === 'days' ? f.getAll('days').map(Number) : [],
        doneUntil: r?.doneUntil ?? '', exported: r?.exported ?? '', calUntil: r?.calUntil ?? '',
      };
      if (!item.title) return 'Gib einen Titel ein.';
      if (!item.date || !item.time) return 'Wähle Datum und Uhrzeit.';
      if (item.repeat === 'days' && !item.days.length) return 'Wähle mindestens einen Wochentag.';
      const schedule = (x) => [x.date, x.time, x.repeat, x.days.join()].join('|');
      // Neuer Zeitplan: bei Wiederholungen nur Termine ab jetzt, nicht rückwirkend.
      if (!r || schedule(r) !== schedule(item)) item.doneUntil = item.repeat === 'none' ? '' : now();
      const ok = await save('reminders', item);
      if (ok && !meta.push && item.exported !== L.reminderSignature(item)) {
        toast(item.exported ? 'Gesichert. Lösche den alten Termin und übernimm neu.' : 'Gesichert.', 'In Kalender', () => toCalendar([item]));
      }
      return ok;
    },
  });
}

function formHabit(x) {
  const kind = segmented('Wie oft?', 'kind', [['daily', 'Täglich'], ['weekly', 'Pro Woche']], x?.kind ?? 'daily');
  const target = picks('Ziel pro Woche', 'target', 'radio', [1, 2, 3, 4, 5, 6, 7].map((n) => [String(n), `${n}×`]),
    [String(x?.kind === 'weekly' ? x.target : 3)], 'week');
  showWhen(kind, 'kind', ['weekly'], target);
  openSheet({
    title: x ? 'Gewohnheit' : 'Neue Gewohnheit',
    focus: x ? null : 'title',
    body: [
      input('Name', 'title', x?.title ?? '', { enterkeyhint: 'done', maxlength: 100 }),
      kind, target,
      x && deleteButton('Gewohnheit löschen', 'habits', x, 'Gewohnheit gelöscht.'),
    ],
    onsave: (f) => {
      const title = f.get('title').trim();
      if (!title) return 'Gib einen Namen ein.';
      const daily = f.get('kind') === 'daily';
      return save('habits', {
        id: x?.id ?? newId(), title, kind: f.get('kind'), target: daily ? 7 : Number(f.get('target')),
        created: x?.created ?? today(), done: x?.done ?? [],
      });
    },
  });
}

function formTodo(x) {
  openSheet({
    title: x ? 'Aufgabe' : 'Neue Aufgabe',
    focus: x ? null : 'title',
    body: [
      input('Aufgabe', 'title', x?.title ?? '', { enterkeyhint: 'done', maxlength: 300 }),
      input('Fällig am (freiwillig)', 'due', x?.due ?? '', { type: 'date' }),
      picks('Kategorie', 'category', 'radio', [['', 'Keine'], ...allCategories().map((c) => [c, c])],
        [x?.category ?? ui.category ?? '']),
      input('Oder neue Kategorie', 'custom', '', { maxlength: 30, enterkeyhint: 'done' }),
      x && deleteButton('Aufgabe löschen', 'todos', x, 'Aufgabe gelöscht.'),
    ],
    onsave: (f) => {
      const title = f.get('title').trim();
      if (!title) return 'Gib eine Aufgabe ein.';
      return save('todos', {
        id: x?.id ?? newId(), title, due: f.get('due'), category: f.get('custom').trim() || f.get('category') || '',
        done: x?.done ?? false, doneAt: x?.doneAt ?? '', created: x?.created ?? new Date().toISOString(),
      });
    },
  });
}

function formWorkout(w) {
  const type = segmented('Art', 'type', Object.entries(L.WORKOUT_TYPES), w?.type ?? 'boot');
  const km = input('Distanz in km', 'km', w?.km ? String(w.km) : '', { inputmode: 'decimal', placeholder: '12.5' });
  showWhen(type, 'type', ['boot', 'ergo'], km);
  const sec = w?.seconds ?? 0;
  const part = (label, name, n) => input(label, name, n || '', { inputmode: 'numeric', placeholder: '0' });
  openSheet({
    title: w ? 'Einheit' : 'Neue Einheit',
    body: [
      type,
      input('Datum', 'date', w?.date ?? today(), { type: 'date' }),
      km,
      h('fieldset', {}, h('legend', {}, 'Dauer'), h('div', { class: 'cols three' },
        part('Stunden', 'hh', Math.floor(sec / 3600)),
        part('Minuten', 'mm', Math.floor((sec % 3600) / 60)),
        part('Sekunden', 'ss', sec % 60))),
      h('label', { class: 'field' }, 'Notizen', h('textarea', { name: 'notes', rows: 3, value: w?.notes ?? '' })),
      w && deleteButton('Einheit löschen', 'workouts', w, 'Einheit gelöscht.'),
    ],
    onsave: (f) => {
      const kind = f.get('type');
      const dist = kind === 'kraft' ? 0 : L.parseKm(f.get('km'));
      const parts = ['hh', 'mm', 'ss'].map((k) => f.get(k).trim());
      if (!f.get('date')) return 'Wähle ein Datum.';
      if (Number.isNaN(dist)) return 'Gib die Distanz als Zahl ein, zum Beispiel 12.5.';
      if (parts.some((p) => !/^\d*$/.test(p))) return 'Gib die Dauer in ganzen Zahlen ein.';
      const [hh, mm, ss] = parts.map(Number);
      const seconds = hh * 3600 + mm * 60 + ss;
      if (!dist && !seconds) return kind === 'kraft' ? 'Gib die Dauer ein.' : 'Gib Distanz oder Dauer ein.';
      return save('workouts', { id: w?.id ?? newId(), date: f.get('date'), type: kind, km: dist, seconds, notes: f.get('notes').trim() });
    },
  });
}

/* ---------- Einstellungen und Backup ---------- */

function calendarSection(open) {
  const step = (text) => h('li', {}, text);
  return h('section', { class: 'stack' }, h('h3', {}, 'Benachrichtigungen über den Kalender'),
    h('p', { class: 'hint' }, `Tippe bei einer Erinnerung auf das Kalendersymbol. Tagwerk startet dann den Kurzbefehl «${SHORTCUT}», und der iPhone-Kalender meldet sich zur gewählten Zeit, auch ohne Internet. Wiederholungen werden für ${CAL_WEEKS} Wochen eingetragen. Steht «Kalender verlängern», tippe nochmals.`),
    h('details', {}, h('summary', {}, 'Einmal einrichten'),
      h('ol', { class: 'steps' },
        step('Öffne die App «Kalender», tippe unten auf «Kalender» und füge einen Kalender mit dem Namen «Tagwerk» hinzu.'),
        step(`Erstelle in der App «Kurzbefehle» den Kurzbefehl «${SHORTCUT}». Die Schritte stehen in der Anleitung.`),
        step('Entferne in der App «Kalender» das Häkchen bei «Tagwerk». Die Einträge verschwinden, die Mitteilungen bleiben.'))),
    open.length ? [
      h('button', { type: 'button', class: 'btn', onclick: () => { $('sheet').close(); toCalendar(open); } }, 'Alle in den Kalender übernehmen'),
      h('p', { class: 'hint' }, 'Unveränderte Erinnerungen werden nur verlängert. Geänderte stehen danach doppelt im Kalender: Lösche dort den alten Termin.'),
    ] : null);
}

function pushSection() {
  const hint = (text) => h('p', { class: 'hint' }, text);
  const button = (label, onclick, cls = '') => h('button', { type: 'button', class: `btn ${cls}`, onclick }, label);
  const section = (...kids) => h('section', { class: 'stack' }, h('h3', {}, meta.push ? 'Push-Nachrichten' : 'Alternative: Push-Nachrichten'), kids);

  if (meta.push) {
    const run = (label, work) => button(label, async (e) => {
      const el = e.currentTarget;
      el.disabled = true;
      await work();
      el.disabled = false;
    });
    const result = h('p', { class: 'hint', role: 'status' }, meta.pushError || 'Eingeschaltet. Auf dem Server liegen nur die Zeitpunkte, keine Titel.');
    return section(result,
      run('Test senden', async () => {
        result.textContent = 'Wird gesendet …';
        try {
          await db.setMeta('testAt', Date.now());
          await push.test(meta.push);
          result.textContent = 'Gesendet. Die Mitteilung sollte in wenigen Sekunden erscheinen.';
        } catch (err) {
          result.textContent = err.message;
        }
      }),
      run('Ausschalten', async () => {
        const old = meta.push;
        await setMeta('push', null);
        await setMeta('pushError', '');
        $('sheet').close();
        render();
        try {
          await push.disable(old);
          toast('Benachrichtigungen ausgeschaltet.');
        } catch (err) {
          console.warn(err);
          toast('Ausgeschaltet. Der Server war nicht erreichbar und behält die Zeitpunkte vorerst.');
        }
      }));
  }
  if (isIOS && !standalone) return section(hint('Benachrichtigungen gibt es nur in der installierten App. Füge Tagwerk zuerst zum Home-Bildschirm hinzu.'));
  if (!push.supported()) return section(hint('Dieses Gerät unterstützt keine Push-Nachrichten. Auf dem iPhone braucht es mindestens iOS 16.4.'));
  return section(hint('Push gleicht Änderungen automatisch ab, braucht aber einen eigenen kleinen Server. Wie du ihn gratis anlegst, steht in der Anleitung.'),
    button('Push einrichten', formPush));
}

function formPush() {
  openSheet({
    title: 'Push einrichten',
    focus: 'url',
    body: [
      input('Adresse des Push-Servers', 'url', '', { type: 'url', inputmode: 'url', autocapitalize: 'none', placeholder: 'tagwerk-push.name.workers.dev' }),
      input('Code', 'code', '', { autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false' }, 'Der Code, den du bei Cloudflare als Secret «CODE» gespeichert hast.'),
      h('p', { class: 'hint' }, 'Nach dem Sichern fragt das iPhone, ob Tagwerk Mitteilungen senden darf.'),
    ],
    onsave: async (f) => {
      const config = { url: push.cleanUrl(f.get('url')), code: f.get('code').trim() };
      if (!config.url) return 'Prüfe die Adresse. Sie endet meist auf «.workers.dev».';
      if (!config.code) return 'Gib den Code ein.';
      try {
        await push.enable(config, state.reminders);
      } catch (err) {
        console.warn(err);
        return err.message;
      }
      await db.setMeta('lastPush', now());
      await setMeta('push', config);
      await setMeta('pushError', '');
      render();
      toast('Benachrichtigungen eingeschaltet.');
      return true;
    },
  });
}

function openSettings() {
  const theme = segmented('Darstellung', 'theme', [['auto', 'Automatisch'], ['light', 'Hell'], ['dark', 'Dunkel']],
    localStorage.getItem('tagwerk-theme') || 'auto');
  theme.addEventListener('change', (e) => {
    localStorage.setItem('tagwerk-theme', e.target.value);
    window.applyTheme();
  });

  const result = h('div', { class: 'stack' });
  const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
  file.addEventListener('change', async () => {
    const chosen = file.files[0];
    file.value = '';
    if (!chosen) return;
    try {
      const data = L.parseBackup(await chosen.text());
      result.replaceChildren(
        h('p', {}, `«${chosen.name}» enthält ${plural(entryCount(data), 'Eintrag', 'Einträge')}. Deine aktuellen ${entryCount(state)} Einträge werden dadurch ersetzt.`),
        h('button', {
          type: 'button', class: 'btn primary',
          onclick: async () => {
            try {
              await db.replaceAll(data);
            } catch (err) {
              console.error(err);
              result.replaceChildren(h('p', { class: 'error', role: 'alert' }, 'Import fehlgeschlagen. Deine bisherigen Daten sind unverändert.'));
              return;
            }
            Object.assign(state, data);
            if (!meta.firstUse) setMeta('firstUse', today());
            $('sheet').close();
            render();
            syncPush();
            toast('Backup importiert.');
          },
        }, 'Alles ersetzen'));
    } catch (err) {
      result.replaceChildren(h('p', { class: 'error', role: 'alert' }, err.message));
    }
  });

  const open = state.reminders.filter((r) => {
    const { due, next } = L.reminderStatus(r, now());
    return next || due;
  });

  openSheet({
    title: 'Einstellungen',
    body: [
      theme,
      h('section', { class: 'stack' }, h('h3', {}, 'Backup'),
        h('p', { class: 'hint' }, `Deine Daten liegen nur auf diesem Gerät. Sichere sie etwa alle zwei Wochen, am besten in iCloud Drive. Letztes Backup: ${meta.lastExport ? dayLabel(meta.lastExport) : 'noch keines'}.`),
        h('button', { type: 'button', class: 'btn primary', onclick: exportBackup }, 'Backup exportieren'),
        h('button', { type: 'button', class: 'btn', onclick: () => file.click() }, 'Backup importieren'), file, result),
      meta.push ? null : calendarSection(open),
      pushSection(),
    ],
  });
}

/* ---------- Navigation und Zeichnen ---------- */

const TABS = {
  reminders: { label: 'Erinnerungen', icon: 'bell', view: viewReminders, add: ['Neue Erinnerung', formReminder] },
  habits: { label: 'Habits', icon: 'habit', view: viewHabits, add: ['Neue Gewohnheit', formHabit] },
  todos: { label: 'To-dos', icon: 'todo', view: viewTodos, add: ['Neue Aufgabe', formTodo] },
  workouts: { label: 'Training', icon: 'oar', view: viewWorkouts, add: ['Neue Einheit', formWorkout] },
  stats: { label: 'Statistik', icon: 'stats', view: viewStats },
};
if (!SHOW_TRAINING) delete TABS.workouts;
if (!Object.hasOwn(TABS, ui.tab)) ui.tab = 'reminders';

const installNote = () => isIOS && !standalone
  ? h('div', { class: 'card note' }, h('b', {}, 'Zuerst zum Home-Bildschirm hinzufügen'),
    h('p', {}, 'Tippe in Safari auf «Teilen» und dann auf «Zum Home-Bildschirm». Erfasse deine Daten erst in der installierten App, denn Safari und App speichern getrennt.'))
  : null;

function render() {
  const tab = TABS[ui.tab];
  const focused = document.activeElement?.dataset?.k;
  $('title').textContent = tab.label;
  $('view').replaceChildren(...[installNote(), ...tab.view()].filter(Boolean));
  if (focused) document.querySelector(`[data-k="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });

  $('add').hidden = !tab.add;
  if (tab.add) $('add').setAttribute('aria-label', tab.add[0]);
  $('settings').classList.toggle('nudge', backupDue());

  const due = state.reminders.filter((r) => L.reminderStatus(r, now()).due).length;
  $('tabs').replaceChildren(...Object.entries(TABS).map(([key, x]) => h('button', {
    type: 'button', class: 'tab', 'data-k': `tab${key}`, 'aria-current': ui.tab === key ? 'page' : null,
    onclick: () => {
      ui.tab = key;
      localStorage.setItem('tagwerk-tab', key);
      render();
      scrollTo(0, 0);
    },
  }, icon(x.icon), x.label, key === 'reminders' && due ? h('span', { class: 'count', 'aria-label': `${due} fällig` }, String(due)) : null)));
  if (focused?.startsWith('tab')) document.querySelector(`[data-k="${focused}"]`)?.focus();
}

function showReminders() {
  ui.tab = 'reminders';
  render();
  scrollTo(0, 0);
}

async function start() {
  // Öffnen über eine Mitteilung
  if (location.hash === '#erinnerungen') {
    ui.tab = 'reminders';
    history.replaceState(null, '', location.pathname);
  }
  $('settings').append(icon('gear'));
  $('settings').addEventListener('click', openSettings);
  $('add').append(icon('plus'));
  $('add').addEventListener('click', () => TABS[ui.tab].add[1]());

  try {
    for (const s of L.STORES) state[s] = await db.all(s);
    for (const k of Object.keys(meta)) meta[k] = (await db.getMeta(k)) ?? meta[k];
  } catch (err) {
    console.error(err);
    $('add').hidden = true;
    $('view').replaceChildren(empty('bell', 'Daten nicht lesbar', 'Schliesse die App ganz und öffne sie neu. Im privaten Modus kann Safari nichts speichern.'));
    return;
  }
  state.habits.sort((a, b) => a.created.localeCompare(b.created) || a.title.localeCompare(b.title));
  render();
  syncPush();
  addEventListener('online', syncPush);

  // Bittet den Browser, die Daten nicht automatisch zu löschen. Das ist keine Garantie.
  navigator.storage?.persist?.().catch(() => {});

  const refresh = () => { if (!document.hidden) render(); };
  document.addEventListener('visibilitychange', () => {
    refresh();
    if (!document.hidden) syncPush();
  });
  let minute = now();
  setInterval(() => {
    if (minute === now() || ui.tab === 'stats') return;
    minute = now();
    refresh();
  }, 5000);
  let width = innerWidth;
  addEventListener('resize', () => {
    if (width === innerWidth) return;
    width = innerWidth;
    if (ui.tab === 'stats') render();
  });
}

start();

if ('serviceWorker' in navigator) {
  const hadWorker = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.register('sw.js', { type: 'module' }).catch((err) => console.warn('Offline-Modus nicht verfügbar', err));
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data === 'erinnerungen') showReminders();
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadWorker) toast('Neue Version bereit.', 'Neu laden', () => location.reload());
  });
}
