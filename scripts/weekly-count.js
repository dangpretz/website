// Light weekly phone count for the dough lead.
//
// Gisela does this on her first dough shift of the week. The app does not
// store each person's shifts — the dough note only says she works every
// dough shift — so the day is configurable and defaults to Tuesday.
// A blank field is not a number. Saving writes a weekly_count row, which
// is a real count. Skipping writes weekly_count_skip and does not change
// stock. The Thursday cleaning reminder is a separate list and does not
// enter counts.

import { addCalendarDays, mondayOf, weekdayOf } from './boh-tasks.js';
import { CASE_SIZES, DIP_CONFIG, parseAlreadyLoadedIds } from './inventory.js';

export { parseAlreadyLoadedIds };

// 0 Sunday … 6 Saturday. Tuesday is Gisela's default until a shift list exists.
export const WEEKLY_COUNT_DEFAULT_WEEKDAY = 2;

export const WEEKLY_COUNT_SKUS = [
  '10oz mustache',
  '21oz mammoth pretzel',
  '10oz plain',
  '10oz bbk',
  '10oz spicy bee',
  '10oz Vegan Pretzel',
  '7oz plain',
  '7oz bbk',
  '7oz spicy bee',
  '7oz pepperoni',
  '7oz hot dog plain',
  '7oz hot dog bbk',
  '7oz hot dog spicy bee',
  '4oz twist plain',
  '4oz twist bbk',
  '4oz twist spicy bee',
  '3oz cheese dip',
  'hot ranch dip',
  'sweet cream dip',
  'house mustard dip',
];

const WEEKDAY_NAMES = {
  sun: 0,
  sunday: 0,
  domingo: 0,
  mon: 1,
  monday: 1,
  lunes: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  martes: 2,
  wed: 3,
  wednesday: 3,
  miercoles: 3,
  miércoles: 3,
  thu: 4,
  thurs: 4,
  thursday: 4,
  jueves: 4,
  fri: 5,
  friday: 5,
  viernes: 5,
  sat: 6,
  saturday: 6,
  sabado: 6,
  sábado: 6,
};

export function parseCountWeekday(value) {
  if (value == null) return null;
  const text = String(value).trim().toLowerCase();
  if (!text) return null;
  if (Object.prototype.hasOwnProperty.call(WEEKDAY_NAMES, text)) return WEEKDAY_NAMES[text];
  const n = Number(text);
  if (Number.isInteger(n) && n >= 0 && n <= 6) return n;
  return null;
}

export function resolveWeeklyCountWeekday(urlValue, storedValue) {
  const fromUrl = parseCountWeekday(urlValue);
  if (fromUrl != null) return fromUrl;
  const fromStore = parseCountWeekday(storedValue);
  if (fromStore != null) return fromStore;
  return WEEKLY_COUNT_DEFAULT_WEEKDAY;
}

export function isDipCountItem(sku) {
  return !!DIP_CONFIG[sku];
}

export function caseSizeForCount(sku) {
  return CASE_SIZES[sku] || 0;
}

export function isWeeklyCountDay(dateStr, weekday = WEEKLY_COUNT_DEFAULT_WEEKDAY) {
  return weekdayOf(dateStr) === weekday;
}

// The count date in the Monday–Sunday week that contains `today`.
export function countDateThisWeek(today, weekday = WEEKLY_COUNT_DEFAULT_WEEKDAY) {
  const monday = mondayOf(today);
  if (!monday) return '';
  const offset = weekday === 0 ? 6 : weekday - 1;
  return addCalendarDays(monday, offset);
}

function pieceWord(n, lang, kind) {
  if (kind === 'dip') {
    if (lang === 'en') return n === 1 ? 'cup' : 'cups';
    return n === 1 ? 'vaso' : 'vasos';
  }
  return n === 1 ? 'pretzel' : 'pretzels';
}

// "2 cajas de 12 · 24 pretzels". Blank stays blank — callers pass a number
// only after the crew taps + or Cero.
export function spellCount({
  count, caseSize = 0, lang = 'es', kind = 'pretzel',
} = {}) {
  const n = Math.max(0, Math.round(Number(count) || 0));
  const cs = Math.round(Number(caseSize) || 0);
  const pieces = `${n} ${pieceWord(n, lang, kind)}`;
  if (!cs) return pieces;
  const rawCases = n / cs;
  const caseNum = Number.isInteger(rawCases) ? rawCases : Math.round(rawCases * 10) / 10;
  if (lang === 'en') {
    const word = caseNum === 1 ? 'case' : 'cases';
    return `${caseNum} ${word} of ${cs} · ${pieces}`;
  }
  const word = caseNum === 1 ? 'caja' : 'cajas';
  return `${caseNum} ${word} de ${cs} · ${pieces}`;
}

export function lastCountText({
  dateLabel = '', dough = 0, frozen = 0, onHand = 0, caseSize = 0, lang = 'es', kind = 'pretzel',
} = {}) {
  const when = dateLabel || (lang === 'en' ? 'unknown day' : 'día desconocido');
  if (kind === 'dip') {
    const body = spellCount({
      count: onHand, caseSize, lang, kind: 'dip',
    });
    return lang === 'en' ? `Last count ${when}: ${body}` : `Último conteo ${when}: ${body}`;
  }
  const doughText = spellCount({
    count: dough, caseSize, lang, kind: 'pretzel',
  });
  const frozenText = spellCount({
    count: frozen, caseSize, lang, kind: 'pretzel',
  });
  if (lang === 'en') return `Last count ${when}: dough ${doughText}; frozen ${frozenText}`;
  return `Último conteo ${when}: masa ${doughText}; congelado ${frozenText}`;
}

function snapshotSkus(row) {
  const names = [];
  if (row && row.sku) names.push(String(row.sku));
  let snaps = [];
  try {
    snaps = JSON.parse((row && row.snapshots) || '[]');
  } catch (err) {
    snaps = [];
  }
  if (!Array.isArray(snaps)) return names;
  snaps.forEach((sn) => {
    if (sn && sn.sku) names.push(String(sn.sku));
  });
  return names;
}

// Latest weekly_count or weekly_count_skip this week wins per item.
// A regular stock save is not this form, so it does not clear the list.
export function weeklyCountProgress(logs, weekStart, skus = WEEKLY_COUNT_SKUS) {
  const status = {};
  const rows = (Array.isArray(logs) ? logs : [])
    .filter((row) => row && String(row.date || '') >= String(weekStart || ''))
    .slice()
    .sort((a, b) => String(a.timeStamp || '').localeCompare(String(b.timeStamp || '')));
  rows.forEach((row) => {
    if (row.action === 'weekly_count_skip') {
      const sku = String(row.sku || '');
      if (skus.includes(sku)) status[sku] = 'skipped';
      return;
    }
    if (row.action === 'weekly_count') {
      snapshotSkus(row).forEach((sku) => {
        if (skus.includes(sku)) status[sku] = 'counted';
      });
    }
  });
  return {
    status,
    pending: skus.filter((sku) => !status[sku]),
    skipped: skus.filter((sku) => status[sku] === 'skipped'),
  };
}

export function weeklyCountSnapshot({
  sku, dough, frozen, onHand,
}) {
  if (isDipCountItem(sku)) {
    return {
      sku,
      coldFerment: 0,
      frozen: 0,
      onHand: Math.max(0, Math.round(Number(onHand) || 0)),
    };
  }
  return {
    sku,
    coldFerment: Math.max(0, Math.round(Number(dough) || 0)),
    frozen: Math.max(0, Math.round(Number(frozen) || 0)),
    onHand: 0,
  };
}

export function alreadyLoadedIdsFromLogs(logs, countDate) {
  let ids = [];
  (Array.isArray(logs) ? logs : [])
    .slice()
    .sort((a, b) => String((a && a.timeStamp) || '').localeCompare(String((b && b.timeStamp) || '')))
    .forEach((row) => {
      if (!row || String(row.date || '') !== String(countDate || '')) return;
      if (row.action !== 'weekly_count' && row.action !== 'weekly_count_loaded'
        && row.action !== 'inventory') return;
      if (Object.prototype.hasOwnProperty.call(row, 'alreadyLoadedIds')) {
        ids = parseAlreadyLoadedIds(row.alreadyLoadedIds);
      }
    });
  return ids;
}

export function countedAtFromLogs(logs, countDate) {
  let countedAt = '';
  (Array.isArray(logs) ? logs : []).forEach((row) => {
    if (!row || String(row.date || '') !== String(countDate || '')) return;
    if (row.action !== 'weekly_count' && row.action !== 'weekly_count_loaded'
      && row.action !== 'inventory') return;
    const ts = String(row.countedAt || '');
    if (ts && (!countedAt || ts < countedAt)) countedAt = ts;
  });
  return countedAt;
}

function calendarDaysApart(a, b) {
  const left = Date.parse(`${a}T00:00:00Z`);
  const right = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(left) || !Number.isFinite(right)) return Infinity;
  return Math.abs(Math.round((left - right) / 86400000));
}

// Open deliveries the crew can mark as already on the truck. Window is
// two calendar days on either side of the count date.
export function deliveriesNearCountDate(deliveries, countDate, windowDays = 2) {
  return (Array.isArray(deliveries) ? deliveries : [])
    .filter((delivery) => {
      // Resolved planner rows use _deleted for confirmed-then-cancelled ghosts.
      // eslint-disable-next-line no-underscore-dangle
      if (!delivery || delivery._deleted) return false;
      if (delivery.status === 'cancelled') return false;
      if (!delivery.date || !countDate) return false;
      return calendarDaysApart(delivery.date, countDate) <= windowDays;
    })
    .slice()
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))
      || String(a.customer || '').localeCompare(String(b.customer || '')));
}

export function collapsedWeeklyCountLabel(pendingCount, lang = 'es') {
  const n = Math.max(0, Math.round(Number(pendingCount) || 0));
  if (lang === 'en') return `Weekly count · ${n} left`;
  return `Conteo de la semana · faltan ${n}`;
}
