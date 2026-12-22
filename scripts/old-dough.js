// BFP phone alert for cooler dough that is 5+ America/Denver calendar days
// old. Age is calendar days from the shaped date or the count date, not
// rolling 24-hour periods. Existing 3-day / 4-day shelf-life banners stay
// on their own thresholds.

import {
  DIP_CONFIG,
  SKU_NAMES_ES,
  TRAY_SIZES,
  denverCalendarDate,
  isDiscontinuedPretzelSku,
} from './inventory.js';

export const OLD_DOUGH_ALERT_DAYS = 5;

function calendarDaysBetween(fromDate, toDate) {
  if (!fromDate || !toDate) return 0;
  const [fy, fm, fd] = fromDate.split('-').map(Number);
  const [ty, tm, td] = toDate.split('-').map(Number);
  const fromUtc = Date.UTC(fy, fm - 1, fd);
  const toUtc = Date.UTC(ty, tm - 1, td);
  return Math.round((toUtc - fromUtc) / 86400000);
}

export function denverCalendarAgeDays(ts, now = new Date()) {
  if (!ts) return 0;
  const from = denverCalendarDate(new Date(ts));
  const to = denverCalendarDate(now instanceof Date ? now : new Date(now));
  return Math.max(0, calendarDaysBetween(from, to));
}

export function isDipSku(sku) {
  const key = String(sku || '');
  return !!DIP_CONFIG[key] || /dip/i.test(key);
}

export function trayCountFor(sku, pretzels, traySizes = TRAY_SIZES) {
  const size = Number((traySizes && traySizes[sku]) || 0);
  const n = Math.max(0, Math.round(Number(pretzels) || 0));
  if (!(size > 0)) return 0;
  const trays = n / size;
  return Number.isInteger(trays) ? trays : Math.round(trays * 10) / 10;
}

export function oldDoughSkuName(sku, lang = 'es') {
  if (lang === 'es' && SKU_NAMES_ES[sku]) return SKU_NAMES_ES[sku];
  return sku || '';
}

function formatCountDate(dateStr, lang) {
  if (!dateStr) return '';
  const [year, month, day] = dateStr.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day, 12));
  return date.toLocaleDateString(lang === 'es' ? 'es-MX' : 'en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export function oldDoughRowText({
  sku,
  skuName,
  pretzels,
  trays,
  ageDays,
  fromCount = false,
  countDate = '',
  lang = 'es',
} = {}) {
  const name = skuName || oldDoughSkuName(sku, lang);
  const n = Math.round(Number(pretzels) || 0);
  const trayN = Number(trays) || 0;
  const days = Math.max(OLD_DOUGH_ALERT_DAYS, Math.round(Number(ageDays) || 0));
  const dateLabel = formatCountDate(countDate, lang);
  if (lang === 'en') {
    const trayWord = trayN === 1 ? 'tray' : 'trays';
    const age = days === OLD_DOUGH_ALERT_DAYS ? '5+ days' : `${days} days`;
    const since = fromCount && dateLabel ? ` (since ${dateLabel} count)` : '';
    return `${name} · ${n} pretzels · ${trayN} ${trayWord} · ${age}${since}`;
  }
  const trayWord = trayN === 1 ? 'charola' : 'charolas';
  const age = days === OLD_DOUGH_ALERT_DAYS ? '5+ días' : `${days} días`;
  const since = fromCount && dateLabel ? ` (desde el conteo del ${dateLabel})` : '';
  return `${name} · ${n} pretzels · ${trayN} ${trayWord} · ${age}${since}`;
}

export function oldDoughCardCopy(lang = 'es') {
  if (lang === 'en') {
    return {
      title: '⚠️ BAKE FIRST — OLD DOUGH',
      subtitle: 'This dough has been in the cooler too long. Bake it before anything else.',
      baked: 'Baked ✓',
      discarded: 'Gone / discarded',
      undo: 'Undo',
    };
  }
  return {
    title: '⚠️ HORNEAR PRIMERO — MASA VIEJA',
    subtitle: 'Esta masa lleva demasiado tiempo en el refri. Hornéala antes de lo demás.',
    baked: 'Horneado ✓',
    discarded: 'Ya no está / tirada',
    undo: 'Deshacer',
  };
}

function pileDate(entry) {
  const ts = (entry && entry.ts) || '';
  if (!ts) return '';
  try {
    return denverCalendarDate(new Date(ts));
  } catch (err) {
    return '';
  }
}

// One row per SKU. Piles younger than 5 Denver calendar days stay off
// the card. Oldest SKU first.
export function oldDoughAlertRows({
  doughQueue = {},
  now = new Date(),
  traySizes = TRAY_SIZES,
} = {}) {
  const bySku = {};
  Object.entries(doughQueue || {}).forEach(([sku, queue]) => {
    if (!sku || isDipSku(sku) || isDiscontinuedPretzelSku(sku)) return;
    (queue || []).forEach((entry) => {
      const pretzels = Math.max(0, Math.round(Number(entry && entry.pretzels) || 0));
      if (pretzels <= 0) return;
      const ageDays = denverCalendarAgeDays(entry && entry.ts, now);
      if (ageDays < OLD_DOUGH_ALERT_DAYS) return;
      if (!bySku[sku]) {
        bySku[sku] = {
          sku,
          pretzels: 0,
          ageDays: 0,
          oldestTs: '',
          fromCount: false,
          countDate: '',
        };
      }
      const row = bySku[sku];
      row.pretzels += pretzels;
      const ts = (entry && entry.ts) || '';
      if (!row.oldestTs || (ts && ts < row.oldestTs)) {
        row.oldestTs = ts;
        row.ageDays = ageDays;
        row.fromCount = !!(entry && entry.fromCount);
        row.countDate = pileDate(entry);
      } else if (ageDays > row.ageDays) {
        row.ageDays = ageDays;
      }
    });
  });
  return Object.values(bySku)
    .map((row) => ({
      ...row,
      trays: trayCountFor(row.sku, row.pretzels, traySizes),
    }))
    .sort((a, b) => {
      if (b.ageDays !== a.ageDays) return b.ageDays - a.ageDays;
      return String(a.oldestTs).localeCompare(String(b.oldestTs));
    });
}

function newEventId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `dough-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function doughDiscardLogRow({
  date,
  sku,
  pieces,
  trays,
  note = '',
  timeStamp,
  id,
} = {}) {
  const pretzelCount = Math.round(Number(pieces) || 0);
  const trayCount = Number(trays);
  const row = {
    action: 'dough_discard',
    date: date || denverCalendarDate(),
    timeStamp: timeStamp || new Date().toISOString(),
    id: id || newEventId(),
    sku: sku || '',
    trays: Number.isFinite(trayCount) ? trayCount : 0,
    pieces: pretzelCount,
  };
  if (note) row.note = note;
  return row;
}

export function oldDoughBakeLogRow({
  date,
  sku,
  pretzels,
  batchSize,
  workers = 1,
  timeStamp,
} = {}) {
  const bs = Number(batchSize) || 0;
  const n = Math.round(Number(pretzels) || 0);
  if (!sku || !(bs > 0) || n === 0) return null;
  return {
    action: 'bfp_done',
    date: date || denverCalendarDate(),
    completions: JSON.stringify([{
      sku,
      batches: n / bs,
      oldDough: 1,
    }]),
    workers,
    timeStamp: timeStamp || new Date().toISOString(),
  };
}

function readCompletions(row) {
  if (!row || !row.completions) return [];
  try {
    const parsed = JSON.parse(row.completions);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

// Net old-dough bakes and discards for one Denver day, keyed by SKU.
// Positive rows are the crew tap. Negative rows are Undo.
export function oldDoughActionsForDate(logs, date, aliases = {}) {
  const baked = {};
  const discarded = {};
  (Array.isArray(logs) ? logs : []).forEach((row) => {
    if (!row || row.date !== date) return;
    if (row.action === 'bfp_done') {
      readCompletions(row).forEach((entry) => {
        if (!entry || !entry.oldDough) return;
        const raw = String(entry.sku || '').trim();
        const sku = aliases[raw] || raw;
        if (!sku) return;
        baked[sku] = (baked[sku] || 0) + (Number(entry.batches) || 0);
      });
      return;
    }
    if (row.action !== 'dough_discard') return;
    const raw = String(row.sku || '').trim();
    const sku = aliases[raw] || raw;
    if (!sku) return;
    discarded[sku] = (discarded[sku] || 0) + (Number(row.pieces) || 0);
  });
  return { baked, discarded };
}
