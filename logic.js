// Reine Logik ohne DOM und ohne Datenbank. Wird von tests/logic.test.mjs geprüft.
// Tage sind Strings 'JJJJ-MM-TT', Zeitpunkte 'JJJJ-MM-TTTHH:MM', immer Ortszeit.

const pad = (n) => String(n).padStart(2, '0');

/* ---------- Datum ---------- */

export const toDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const toStamp = (d) => `${toDay(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

// Mittag, damit die Zeitumstellung nie den Tag verschiebt.
export const fromDay = (day) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
};

export const addDays = (day, n) => {
  const d = fromDay(day);
  d.setDate(d.getDate() + n);
  return toDay(d);
};

// 0 = Montag … 6 = Sonntag
export const weekday = (day) => (fromDay(day).getDay() + 6) % 7;
export const weekStart = (day) => addDays(day, -weekday(day));
export const monthStart = (day) => `${day.slice(0, 7)}-01`;

/* ---------- Erinnerungen ---------- */
// repeat: 'none' | 'daily' | 'weekly' | 'days' (dann days: [0..6], 0 = Montag)

const fallsOn = (r, day) => {
  if (day < r.date) return false;
  if (r.repeat === 'daily') return true;
  if (r.repeat === 'weekly') return weekday(day) === weekday(r.date);
  if (r.repeat === 'days') return r.days.includes(weekday(day));
  return day === r.date;
};

/** Erster Termin nach `after` (exklusiv), oder null. */
export function nextOccurrence(r, after) {
  let day = after.slice(0, 10);
  if (day < r.date) day = r.date;
  for (let i = 0; i <= 7; i++, day = addDays(day, 1)) {
    const at = `${day}T${r.time}`;
    if (fallsOn(r, day) && at > after) return at;
  }
  return null;
}

/** Letzter Termin bis und mit `now`, oder null. */
export function lastOccurrence(r, now) {
  if (r.repeat === 'none') {
    const at = `${r.date}T${r.time}`;
    return at <= now ? at : null;
  }
  let day = now.slice(0, 10);
  for (let i = 0; i <= 7; i++, day = addDays(day, -1)) {
    const at = `${day}T${r.time}`;
    if (fallsOn(r, day) && at <= now) return at;
  }
  return null;
}

/** due = fällig und noch nicht abgehakt, next = nächster Termin danach. */
export function reminderStatus(r, now) {
  const doneUntil = r.doneUntil || '';
  const last = lastOccurrence(r, now);
  return {
    due: last && last > doneUntil ? last : null,
    next: nextOccurrence(r, doneUntil > now ? doneUntil : now),
  };
}

const stampToMinutes = (stamp) => {
  const d = fromDay(stamp.slice(0, 10));
  d.setHours(Number(stamp.slice(11, 13)), Number(stamp.slice(14, 16)));
  return Math.floor(d.getTime() / 60000);
};

/**
 * Alle Termine der nächsten `days` Tage für den Push-Server, als Minuten seit 1970 (UTC).
 * Die letzten 5 Minuten sind dabei, sonst ginge ein Termin verloren, wenn die App genau
 * zwischen Fälligkeit und Versand abgleicht. Der Server verschickt nichts doppelt.
 */
export function upcomingTimes(reminders, now, days = 180, max = 5000) {
  const from = toStamp(new Date(now.getTime() - 5 * 60000));
  const until = `${addDays(toDay(now), days)}T23:59`;
  const out = new Set();
  for (const r of reminders) {
    let at = nextOccurrence(r, (r.doneUntil || '') > from ? r.doneUntil : from);
    while (at && at <= until) {
      out.add(stampToMinutes(at));
      at = nextOccurrence(r, at);
    }
  }
  return [...out].sort((a, b) => a - b).slice(0, max);
}

/**
 * Mitteilungen für ein Push-Signal: alles, was seit dem letzten Signal fällig wurde.
 * Gibt immer mindestens eine zurück, weil iOS unsichtbare Signale bestraft.
 */
export function pushMessages(reminders, lastPush, now) {
  const due = reminders
    .map((r) => ({ r, at: now && reminderStatus(r, now).due }))
    .filter((x) => x.at)
    .sort((a, b) => a.at.localeCompare(b.at));
  const fresh = due.filter((x) => x.at > lastPush);
  const show = fresh.length ? fresh : due.slice(-1);
  if (!show.length) return [{ title: 'Tagwerk', body: 'Schau kurz in deine Erinnerungen.', tag: 'tagwerk' }];
  return show.map(({ r, at }) => ({
    title: r.title,
    body: at.slice(0, 10) === now.slice(0, 10) ? `Heute, ${at.slice(11)}` : `Fällig seit ${at.slice(8, 10)}.${at.slice(5, 7)}., ${at.slice(11)}`,
    tag: r.id,
  }));
}

/** Ändert sich, sobald ein Kalendereintrag veraltet wäre. */
export const reminderSignature = (r) =>
  [r.title, r.date, r.time, r.repeat, r.repeat === 'days' ? r.days.join('') : ''].join('|');

/* ---------- Kurzbefehl ---------- */

const lineText = (s) => s.replace(/\s*[|\r\n]+\s*/g, ' ').trim();
const lineTime = (stamp) => stamp.replace('T', ' ');
const plusMinutes = (stamp, n) => {
  const d = fromDay(stamp.slice(0, 10));
  d.setHours(Number(stamp.slice(11, 13)), Number(stamp.slice(14, 16)) + n);
  return toStamp(d);
};

/**
 * Termine einer Erinnerung als Zeilen «Titel|Beginn|Ende» für den Kurzbefehl.
 * Wiederholungen nur für `weeks` Wochen. Ist die Erinnerung unverändert schon übernommen,
 * kommen nur Termine nach `calUntil` dazu, damit nichts doppelt im Kalender steht.
 * `until` ist der letzte übernommene Termin.
 */
export function shortcutEntries(r, now, weeks = 8, max = 60) {
  const same = r.exported === reminderSignature(r) && (r.calUntil || '') > now;
  const limit = `${addDays(now.slice(0, 10), weeks * 7)}T23:59`;
  const lines = [];
  let last = same ? r.calUntil : '';
  let at = nextOccurrence(r, same ? r.calUntil : now);
  while (at && at <= limit && lines.length < max) {
    lines.push(`${lineText(r.title)}|${lineTime(at)}|${lineTime(plusMinutes(at, 15))}`);
    last = at;
    at = nextOccurrence(r, at);
  }
  return { lines, until: last };
}

/** Link, der den Kurzbefehl `name` mit den Zeilen als Text startet. */
export const shortcutUrl = (name, lines) =>
  `shortcuts://run-shortcut?name=${encodeURIComponent(name)}&input=text&text=${encodeURIComponent(lines.join('\n'))}`;

/* ---------- Kalenderdatei (.ics) ---------- */

const icsText = (s) =>
  s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

// Zeilen dürfen höchstens 75 Bytes lang sein.
function fold(line) {
  const enc = new TextEncoder();
  const out = [];
  let cur = '';
  let size = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (size + n > 74) {
      out.push(cur);
      cur = ' ';
      size = 1;
    }
    cur += ch;
    size += n;
  }
  out.push(cur);
  return out.join('\r\n');
}

const icsTime = (d) => `${toStamp(d).replace(/[-:]/g, '')}00`;
const ICS_DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

export function buildIcs(reminders, now = new Date()) {
  const utc = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Tagwerk//DE', 'CALSCALE:GREGORIAN'];
  for (const r of reminders) {
    const first = nextOccurrence(r, `${addDays(r.date, -1)}T99:99`);
    if (!first) continue;
    const [h, m] = r.time.split(':').map(Number);
    const start = fromDay(first.slice(0, 10));
    start.setHours(h, m);
    const end = new Date(start.getTime() + 15 * 60000);
    lines.push(
      'BEGIN:VEVENT',
      `UID:${r.id}@tagwerk`,
      `DTSTAMP:${utc}`,
      `DTSTART:${icsTime(start)}`,
      `DTEND:${icsTime(end)}`,
      `SUMMARY:${icsText(r.title)}`,
      'TRANSP:TRANSPARENT',
    );
    if (r.repeat === 'daily') lines.push('RRULE:FREQ=DAILY');
    if (r.repeat === 'weekly') lines.push('RRULE:FREQ=WEEKLY');
    if (r.repeat === 'days') {
      lines.push(`RRULE:FREQ=WEEKLY;BYDAY=${r.days.map((d) => ICS_DAYS[d]).join(',')}`);
    }
    lines.push(
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${icsText(r.title)}`,
      'TRIGGER:PT0S',
      'END:VALARM',
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

/* ---------- Gewohnheiten ---------- */
// kind: 'daily' | 'weekly' (dann target: x-mal pro Woche), done: ['JJJJ-MM-TT', …]

export const countInWeek = (h, monday) => {
  const end = addDays(monday, 6);
  return h.done.filter((d) => d >= monday && d <= end).length;
};

const reachedWeeks = (h) =>
  [...new Set(h.done.map(weekStart))].filter((w) => countInWeek(h, w) >= h.target);

/** Aktueller und längster Streak, in Tagen (täglich) oder Wochen (x-mal pro Woche). */
export function streaks(h, today) {
  const daily = h.kind === 'daily';
  const step = daily ? 1 : 7;
  const hits = new Set(daily ? h.done : reachedWeeks(h));

  // Der laufende Tag bzw. die laufende Woche bricht den Streak noch nicht.
  let cursor = daily ? today : weekStart(today);
  if (!hits.has(cursor)) cursor = addDays(cursor, -step);
  let current = 0;
  while (hits.has(cursor)) {
    current++;
    cursor = addDays(cursor, -step);
  }

  let best = 0;
  let run = 0;
  let prev = null;
  for (const d of [...hits].sort()) {
    run = prev && addDays(prev, step) === d ? run + 1 : 1;
    best = Math.max(best, run);
    prev = d;
  }
  return { current, best };
}

/**
 * Erfüllungsquote 0..1 seit `from`, oder null, wenn es noch nichts zu werten gibt.
 * Der laufende Tag bzw. die laufende Woche zählt erst, wenn das Ziel erreicht ist.
 */
export function completionRate(h, from, today) {
  const start = [h.created, ...h.done].reduce((a, b) => (a < b ? a : b));
  const begin = from > start ? from : start;
  let got = 0;
  let want = 0;

  if (h.kind === 'daily') {
    const done = new Set(h.done);
    for (let d = begin; d <= today; d = addDays(d, 1)) {
      if (done.has(d)) got++;
      else if (d === today) continue;
      want++;
    }
  } else {
    for (let w = weekStart(begin); w <= today; w = addDays(w, 7)) {
      const n = Math.min(countInWeek(h, w), h.target);
      const partial = w < start || addDays(w, 6) >= today;
      if (partial && n < h.target) continue;
      got += n;
      want += h.target;
    }
  }
  return want ? got / want : null;
}

/* ---------- Training ---------- */

/** Die letzten 12 Wochen oder Monate als [{start, end}], älteste zuerst. */
export function buckets(unit, today, n = 12) {
  const out = [];
  if (unit === 'weeks') {
    const last = weekStart(today);
    for (let i = n - 1; i >= 0; i--) {
      const start = addDays(last, -7 * i);
      out.push({ start, end: addDays(start, 6) });
    }
  } else {
    const [y, m] = today.split('-').map(Number);
    for (let i = n - 1; i >= 0; i--) {
      out.push({
        start: toDay(new Date(y, m - 1 - i, 1, 12)),
        end: toDay(new Date(y, m - i, 0, 12)),
      });
    }
  }
  return out;
}

export const sumKm = (list) => Math.round(list.reduce((a, w) => a + (w.km || 0), 0) * 100) / 100;

export const kmByBucket = (workouts, list) =>
  list.map((b) => {
    const inside = workouts.filter((w) => w.date >= b.start && w.date <= b.end);
    return {
      ...b,
      boot: sumKm(inside.filter((w) => w.type === 'boot')),
      ergo: sumKm(inside.filter((w) => w.type === 'ergo')),
    };
  });

/** Sekunden pro 500 m, oder null. */
export const split500 = (w) => (w.km > 0 && w.seconds > 0 ? w.seconds / (w.km * 2) : null);

/** «7,5» und «7.5» → 7.5; leer → 0; ungültig → NaN */
export const parseKm = (s) => {
  const t = s.trim().replace(',', '.');
  if (!t) return 0;
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
};

/** Runde Achsenwerte von 0 bis mindestens max. */
export function niceTicks(max, count = 4) {
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((s) => s >= raw);
  const out = [];
  for (let i = 0; i === 0 || out[i - 1] < max; i++) out.push(Math.round(i * step * 1000) / 1000);
  return out;
}

/* ---------- Backup ---------- */

export const STORES = ['reminders', 'habits', 'todos', 'workouts'];
export const WORKOUT_TYPES = { boot: 'Boot', ergo: 'Ergometer', kraft: 'Kraft' };

const isDay = (s) =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && toDay(fromDay(s)) === s;
const isTime = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const text = (s) => (typeof s === 'string' ? s : '');
const num = (n) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0);

const CHECK = {
  reminders: (r) => {
    const days = Array.isArray(r.days) ? r.days.filter((d) => d >= 0 && d <= 6).sort() : [];
    const ok = text(r.title) && isDay(r.date) && isTime(r.time)
      && ['none', 'daily', 'weekly', 'days'].includes(r.repeat)
      && (r.repeat !== 'days' || days.length);
    return ok && {
      id: r.id, title: r.title, date: r.date, time: r.time, repeat: r.repeat, days,
      doneUntil: text(r.doneUntil), exported: text(r.exported),
      ...(text(r.calUntil) && { calUntil: r.calUntil }),
    };
  },
  habits: (h) => {
    const ok = text(h.title) && isDay(h.created) && ['daily', 'weekly'].includes(h.kind)
      && Array.isArray(h.done) && h.done.every(isDay)
      && (h.kind === 'daily' || (Number.isInteger(h.target) && h.target >= 1 && h.target <= 7));
    return ok && {
      id: h.id, title: h.title, kind: h.kind, target: h.kind === 'daily' ? 7 : h.target,
      created: h.created, done: [...new Set(h.done)].sort(),
    };
  },
  todos: (t) => text(t.title) && (!t.due || isDay(t.due)) && {
    id: t.id, title: t.title, due: text(t.due), category: text(t.category),
    done: Boolean(t.done), doneAt: text(t.doneAt), created: text(t.created),
  },
  workouts: (w) => Object.hasOwn(WORKOUT_TYPES, w.type) && isDay(w.date) && {
    id: w.id, date: w.date, type: w.type, km: num(w.km), seconds: num(w.seconds), notes: text(w.notes),
  },
};

export const buildBackup = (state, now = new Date()) => ({
  app: 'tagwerk',
  version: 1,
  exportedAt: now.toISOString(),
  ...Object.fromEntries(STORES.map((s) => [s, state[s]])),
});

/** Prüft eine Backup-Datei vollständig, bevor irgendetwas überschrieben wird. */
export function parseBackup(json) {
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error('Die Datei ist kein gültiges JSON.');
  }
  if (data?.app !== 'tagwerk') throw new Error('Das ist kein Backup dieser App.');
  if (data.version !== 1) throw new Error('Das Backup stammt aus einer neueren Version der App.');
  const out = {};
  for (const store of STORES) {
    if (!Array.isArray(data[store])) throw new Error('Das Backup ist unvollständig.');
    const ids = new Set();
    out[store] = data[store].map((item) => {
      const clean = item && text(item.id) && !ids.has(item.id) && CHECK[store](item);
      if (!clean) throw new Error('Das Backup enthält einen beschädigten Eintrag.');
      ids.add(item.id);
      return clean;
    });
  }
  return out;
}
