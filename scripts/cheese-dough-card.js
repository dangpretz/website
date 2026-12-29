// Dough-team cheese dip card. scheduleDip still owns batch placement.
// This card tells the crew whole 150-cup batches to mix, cups to pack
// for deliveries, and cups to freeze. Cheese cups are treated as frozen
// (Drew 12/29): one shelf life, no fridge split.

import {
  CHEESE_BATCH_SIZE,
  CHEESE_KEY,
  bulkCheeseDipServings,
  deliveryApplies,
  denverCalendarDate,
  getSkuCountBaseline,
  isBufferName,
  isClosedDay,
  isDiscontinuedDipSku,
} from './inventory.js';
import { cheeseCoverPack } from './cheese-pack.js';

// Counted cups and logged batches stay usable this many Denver calendar
// days from the made date (count date when a counted cup has no made date).
export const CHEESE_DIP_SHELF_DAYS = 60;

function n(value) {
  return Math.max(0, Math.round(Number(value) || 0));
}

function isEs(lang) {
  return lang === 'es';
}

function addCalendarDays(iso, days) {
  const [y, m, d] = String(iso || '').split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function calendarDaysBetween(fromDate, toDate) {
  const [fy, fm, fd] = String(fromDate || '').split('-').map(Number);
  const [ty, tm, td] = String(toDate || '').split('-').map(Number);
  if (!fy || !ty) return 0;
  const from = Date.UTC(fy, (fm || 1) - 1, fd || 1);
  const to = Date.UTC(ty, (tm || 1) - 1, td || 1);
  return Math.round((to - from) / 86400000);
}

function madeDateOf(row) {
  if (row && row.date && /^\d{4}-\d{2}-\d{2}$/.test(row.date)) return row.date;
  if (row && row.timeStamp) return denverCalendarDate(new Date(row.timeStamp));
  return '';
}

function isOlderThanShelf(madeDate, today) {
  if (!madeDate || !today) return false;
  return calendarDaysBetween(madeDate, today) > CHEESE_DIP_SHELF_DAYS;
}

export function isCheeseBufferCover(cover) {
  return isBufferName(cover && cover.customer);
}

function isGoneStatus(status) {
  return ['delivered', 'picked_up', 'cancelled'].includes(status);
}

// Next open delivery day after today. Closed days are skipped, so on
// 2026-12-29 that day is 2026-12-30 (12/31 and 1/1 are closed).
export function cheeseDipNeedThroughDate(today) {
  let day = addCalendarDays(today, 1);
  let guard = 0;
  while (isClosedDay(day) && guard < 21) {
    day = addCalendarDays(day, 1);
    guard += 1;
  }
  return day;
}

export function cheeseDeliveryLineOverdue(cover, today) {
  if (!cover || isCheeseBufferCover(cover)) return false;
  if (isGoneStatus(cover.status)) return false;
  const date = String(cover.deliveryDate || '').slice(0, 10);
  return !!(date && today && date < today);
}

export function cheeseDeliveryLinePackToday(cover, today) {
  if (!cover || isCheeseBufferCover(cover) || cheeseDeliveryLineOverdue(cover, today)) {
    return false;
  }
  const date = String(cover.deliveryDate || '').slice(0, 10);
  if (!date || !today) return false;
  return date === today || date === cheeseDipNeedThroughDate(today);
}

export function cheeseLineStatusTag(cover, today, lang = 'es') {
  if (cheeseDeliveryLineOverdue(cover, today)) {
    return isEs(lang) ? 'atrasado / overdue' : 'overdue / atrasado';
  }
  if (cheeseDeliveryLinePackToday(cover, today)) {
    return isEs(lang) ? 'Empacar hoy / Pack today' : 'Pack today / Empacar hoy';
  }
  return '';
}

function parseJsonList(value) {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

function cheeseLinePack(delivery, skuAliases) {
  const items = parseJsonList(delivery && delivery.lineItems);
  if (!Array.isArray(items)) return { cups: 0, bulkBags: 0, qty: 0 };
  let cups = 0;
  let bulkBags = 0;
  let bulkServingsTotal = 0;
  items.forEach((li) => {
    let key = String((li && (li.sku || li.name)) || '').trim();
    if (!key || isBufferName(key)) return;
    if (skuAliases && skuAliases[key]) key = skuAliases[key];
    if (!key || isDiscontinuedDipSku(key)) return;
    const bulkServings = bulkCheeseDipServings(key, li.quantity);
    if (bulkServings > 0) {
      bulkBags += n(li.quantity);
      bulkServingsTotal += bulkServings;
      return;
    }
    if (key === CHEESE_KEY) cups += n(li.quantity);
  });
  return { cups, bulkBags, qty: cups + bulkServingsTotal };
}

function consumePiles(piles, qty) {
  let left = n(qty);
  piles.forEach((pile) => {
    if (left <= 0 || pile.cups <= 0) return;
    const take = Math.min(pile.cups, left);
    pile.cups -= take;
    left -= take;
  });
}

function countedCups(base) {
  if (!base) return 0;
  return n(base.onHand) + n(base.frozen) + n(base.coldFerment);
}

// usableOnHand fields (DPC Inventory):
//   count snapshot: onHand + frozen + coldFerment on the last inventory /
//     weekly_count row for "3oz cheese dip" (weekly dip counts write onHand)
//   cheese_done completions after that count, 150 cups per single batch,
//     made date = row.date
//   confirmed planner deliveries of 3oz cheese dip / bulk cheese after the
//     count, using deliveryApplies (confirm/scan time, alreadyLoadedIds,
//     countedAt, 12/21 backfill)
//   drop any remaining pile older than CHEESE_DIP_SHELF_DAYS
export function usableCheeseDipOnHand({
  productionLogs = [],
  deliveries = [],
  skuAliases = {},
  today,
} = {}) {
  const asOf = today || denverCalendarDate();
  const base = getSkuCountBaseline(productionLogs, CHEESE_KEY, skuAliases);
  const piles = [];
  const countDate = (base && base.countDate) || '';
  const startCups = countedCups(base);
  if (startCups > 0) {
    piles.push({ madeDate: countDate, cups: startCups, source: 'count' });
  }

  (productionLogs || [])
    .slice()
    .sort((a, b) => String((a && a.timeStamp) || '').localeCompare(String((b && b.timeStamp) || '')))
    .forEach((row) => {
      if (!row || row.action !== 'cheese_done') return;
      if (base && base.countTs && String(row.timeStamp || '') <= base.countTs) return;
      const comps = parseJsonList(row.completions);
      comps.forEach((c) => {
        let key = String((c && c.sku) || '').trim();
        if (skuAliases && skuAliases[key]) key = skuAliases[key];
        if (key !== CHEESE_KEY) return;
        const batches = Number(c.batches) || 0;
        const cups = Math.round(batches * CHEESE_BATCH_SIZE);
        if (cups > 0) {
          piles.push({ madeDate: madeDateOf(row), cups, source: 'batch' });
        } else if (cups < 0) {
          let left = -cups;
          for (let i = piles.length - 1; i >= 0 && left > 0; i -= 1) {
            const take = Math.min(piles[i].cups, left);
            piles[i].cups -= take;
            left -= take;
          }
        }
      });
    });

  (deliveries || []).forEach((delivery) => {
    if (!deliveryApplies(delivery, base)) return;
    const pack = cheeseLinePack(delivery, skuAliases);
    if (pack.qty > 0) consumePiles(piles, pack.qty);
  });

  // Unconfirmed customer cheese dated today or earlier is already packed
  // and leaving stock. Hold it out of usable cups until confirm. BUFFER
  // freeze stock stays in usable. These lines stay out of make-window need.
  // Dates on or before the last cheese count are already in that physical
  // count: live planner rows can stay "scheduled" for months after the
  // event, and holding them again drains usable cups to 0.
  (deliveries || []).forEach((delivery) => {
    if (!delivery || isGoneStatus(delivery.status)) return;
    if (isBufferName(delivery.customer) || isBufferName(delivery.location)) return;
    const date = String(delivery.date || '').slice(0, 10);
    if (!date || date > asOf) return;
    if (countDate && date <= countDate) return;
    if (!countDate && date !== asOf) return;
    const pack = cheeseLinePack(delivery, skuAliases);
    if (pack.qty > 0) consumePiles(piles, pack.qty);
  });

  const usable = piles.reduce((sum, pile) => {
    if (pile.cups <= 0) return sum;
    if (isOlderThanShelf(pile.madeDate, asOf)) return sum;
    return sum + pile.cups;
  }, 0);

  return {
    usable: n(usable),
    countedCups: startCups,
    countDate,
    countTs: (base && base.countTs) || '',
    countedAt: (base && base.countedAt) || '',
    fields: {
      onHand: n(base && base.onHand),
      frozen: n(base && base.frozen),
      coldFerment: n(base && base.coldFerment),
    },
  };
}

export function cheeseDipNeedLines({
  deliveries = [],
  skuAliases = {},
  today,
} = {}) {
  const through = cheeseDipNeedThroughDate(today);
  const packLines = [];
  const freezeLines = [];
  (deliveries || []).forEach((delivery) => {
    if (!delivery || ['delivered', 'picked_up', 'cancelled'].includes(delivery.status)) return;
    const date = String(delivery.date || '').slice(0, 10);
    // Upcoming deliveries after today through the next open production day.
    // Same-day routes are already packing from stock; 1/4+ stays out.
    if (!date || date <= today || date > through) return;
    if (isClosedDay(date)) return;
    const pack = cheeseLinePack(delivery, skuAliases);
    if (pack.qty <= 0) return;
    const line = {
      customer: delivery.customer || delivery.location || '?',
      cups: pack.cups,
      bulkBags: pack.bulkBags,
      qty: pack.qty,
      deliveryDate: date,
      deliveryId: delivery.deliveryId || '',
      status: delivery.status || 'scheduled',
      today,
      buffer: isBufferName(delivery.customer) || isBufferName(delivery.location),
    };
    line.overdue = cheeseDeliveryLineOverdue(line, today);
    line.packToday = cheeseDeliveryLinePackToday(line, today);
    if (line.buffer) freezeLines.push(line);
    else packLines.push(line);
  });
  const byDateThenCustomer = (a, b) => (
    a.deliveryDate.localeCompare(b.deliveryDate) || a.customer.localeCompare(b.customer)
  );
  packLines.sort(byDateThenCustomer);
  freezeLines.sort(byDateThenCustomer);
  const packCups = packLines.reduce((s, line) => s + line.qty, 0);
  const bufferCups = freezeLines.reduce((s, line) => s + line.qty, 0);
  return {
    throughDate: through,
    packLines,
    freezeLines,
    packCups,
    bufferCups,
    cupsNeeded: packCups + bufferCups,
  };
}

function planFromStockAndNeed(asOf, stock, need) {
  const shortfall = Math.max(0, need.cupsNeeded - stock.usable);
  const batches = Math.ceil(shortfall / CHEESE_BATCH_SIZE);
  const produced = batches * CHEESE_BATCH_SIZE;
  const roundingExtra = batches > 0
    ? Math.max(0, produced + stock.usable - need.cupsNeeded)
    : 0;
  const freezeCups = need.bufferCups + roundingExtra;
  return {
    today: asOf,
    batches,
    usableOnHand: stock.usable,
    cupsNeeded: need.cupsNeeded,
    packCups: need.packCups,
    bufferCups: need.bufferCups,
    roundingExtra,
    freezeCups,
    packLines: need.packLines,
    freezeLines: need.freezeLines,
    throughDate: need.throughDate,
    stock,
    nothingToMake: batches === 0,
    packOverdue: need.packLines.some((line) => line.overdue),
  };
}

function cheeseDoughCarriedPlan({
  productionLogs, deliveries, skuAliases, today, extraCups,
}) {
  const stock = usableCheeseDipOnHand({
    productionLogs, deliveries, skuAliases, today,
  });
  const carried = { ...stock, usable: n(stock.usable + extraCups) };
  const need = cheeseDipNeedLines({ deliveries, skuAliases, today });
  return planFromStockAndNeed(today, carried, need);
}

export function cheeseDoughCardPlan({
  productionLogs = [],
  deliveries = [],
  skuAliases = {},
  today,
} = {}) {
  const asOf = today || denverCalendarDate();
  const stock = usableCheeseDipOnHand({
    productionLogs, deliveries, skuAliases, today: asOf,
  });
  const need = cheeseDipNeedLines({ deliveries, skuAliases, today: asOf });
  return planFromStockAndNeed(asOf, stock, need);
}

// Dough card, Dips card, week lists, and a later-day preview share this.
// A future day counts unmade batches planned from today through the day
// before, so the same 230 cups are not scheduled again tomorrow.
export function cheeseDoughViewPlan({
  productionLogs = [],
  deliveries = [],
  skuAliases = {},
  today,
  viewDate,
} = {}) {
  const asOf = today || denverCalendarDate();
  const view = viewDate || asOf;
  if (view <= asOf) {
    return cheeseDoughCardPlan({
      productionLogs, deliveries, skuAliases, today: view,
    });
  }
  let extraCups = 0;
  let day = asOf;
  let guard = 0;
  while (day < view && guard < 21) {
    const dayPlan = day === asOf
      ? cheeseDoughCardPlan({
        productionLogs, deliveries, skuAliases, today: day,
      })
      : cheeseDoughCarriedPlan({
        productionLogs, deliveries, skuAliases, today: day, extraCups,
      });
    extraCups += n(dayPlan.batches) * CHEESE_BATCH_SIZE;
    day = addCalendarDays(day, 1);
    guard += 1;
  }
  return cheeseDoughCarriedPlan({
    productionLogs, deliveries, skuAliases, today: view, extraCups,
  });
}

function batchWord(count, lang) {
  if (isEs(lang)) return count === 1 ? 'tanda' : 'tandas';
  return count === 1 ? 'batch' : 'batches';
}

export function cheeseDoughMakeHeadline(plan, lang = 'es') {
  const batches = n(plan && plan.batches);
  if (batches <= 0) {
    return isEs(lang)
      ? 'Nada que hacer hoy / Nothing to make today'
      : 'Nothing to make today / Nada que hacer hoy';
  }
  if (isEs(lang)) {
    return `Hacer hoy: ${batches} ${batchWord(batches, 'es')} de salsa de queso / Make today: ${batches} ${batchWord(batches, 'en')} cheese dip`;
  }
  return `Make today: ${batches} ${batchWord(batches, 'en')} cheese dip / Hacer hoy: ${batches} ${batchWord(batches, 'es')} de salsa de queso`;
}

export function cheeseDoughPackHeadline(plan, lang = 'es') {
  const cups = n(plan && plan.packCups);
  if (isEs(lang)) {
    return `Empacar: ${cups} vasos para entregas / Pack: ${cups} cups for deliveries`;
  }
  return `Pack: ${cups} cups for deliveries / Empacar: ${cups} vasos para entregas`;
}

export function cheeseDoughFreezeHeadline(plan, lang = 'es') {
  const cups = n(plan && plan.freezeCups);
  if (isEs(lang)) {
    return `Congelar: ${cups} vasos / Freeze: ${cups} cups`;
  }
  return `Freeze: ${cups} cups / Congelar: ${cups} vasos`;
}

export function cheeseDoughFreezeSubLines(plan, lang = 'es') {
  const buffer = n(plan && plan.bufferCups);
  const extra = n(plan && plan.roundingExtra);
  const lines = [];
  if (buffer > 0) {
    lines.push(isEs(lang) ? `Reserva / Buffer ${buffer}` : `Buffer / Reserva ${buffer}`);
  }
  if (extra > 0) {
    lines.push(isEs(lang)
      ? `Extra de la tanda / Extra from batch ${extra}`
      : `Extra from batch / Extra de la tanda ${extra}`);
  }
  return lines;
}

function bagWords(count, lang) {
  if (isEs(lang)) return `${count} ${count === 1 ? 'bolsa' : 'bolsas'}`;
  return `${count} ${count === 1 ? 'bag' : 'bags'}`;
}

function cupWords(count, lang) {
  if (isEs(lang)) return `${count} ${count === 1 ? 'vaso' : 'vasos'}`;
  return `${count} ${count === 1 ? 'cup' : 'cups'}`;
}

export function formatCheeseDoughLine(line, lang = 'es') {
  const pack = cheeseCoverPack(line);
  const parts = [];
  if (pack.bulkBags > 0) parts.push(bagWords(pack.bulkBags, lang));
  if (pack.cups > 0) parts.push(cupWords(pack.cups, lang));
  const who = (line && line.customer) || '?';
  const date = (line && line.deliveryDate) || '';
  const body = parts.length ? parts.join(' · ') : `${n(line && line.qty)}`;
  const tag = cheeseLineStatusTag(line, line && line.today, lang);
  return tag ? `${who} ${body} · ${date} · ${tag}` : `${who} ${body} · ${date}`;
}

export function splitCheeseCovers(covers) {
  const pack = [];
  const freeze = [];
  (covers || []).forEach((cover) => {
    if (isCheeseBufferCover(cover)) freeze.push(cover);
    else pack.push(cover);
  });
  return { pack, freeze };
}

export function cheeseCoverOverdue(covers, today) {
  return (covers || []).some((cover) => cheeseDeliveryLineOverdue(cover, today));
}

export function formatCheeseFreezeLine(cover, lang = 'es') {
  const pack = cheeseCoverPack(cover);
  const cups = pack.cups + pack.bulkBags * 25;
  const who = (cover && cover.customer) || 'BUFFER';
  const date = (cover && cover.deliveryDate) || '';
  if (isEs(lang)) {
    return `Congelar / Freeze: ${who} ${cups} vasos · ${date}`;
  }
  return `Freeze / Congelar: ${who} ${cups} cups · ${date}`;
}

export function formatCheeseWeekFreezeSuffix(freezeCups, lang = 'en') {
  const cups = n(freezeCups);
  if (cups <= 0) return '';
  return isEs(lang) ? ` → congelar ${cups} vasos` : ` → freeze ${cups} cups`;
}
