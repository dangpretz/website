// Unbaked dough covers the next orders, and the bake for that dough
// stays inside the dough's life. Customer order rows are not an input
// and are not modified. Planning items (shapeLeftP, bfp window) are.

import { lotCodeFromDate } from './barcode-parse.js';
import {
  BFP_MAX_LEAD,
  BFP_MIN_LEAD,
  DOUGH_AGE_FAIL_DAYS,
  PLANNING_LEAD_DAYS,
  SHAPE_TO_DELIVERY_LEAD,
  isBufferName,
  isChristkindlCustomer,
  isClosedDay,
  openProductionDates,
} from './inventory.js';

export function customersAreChristkindl(names) {
  const list = (Array.isArray(names) ? names : [names])
    .map((name) => String(name || '').trim())
    .filter(Boolean);
  return list.length > 0 && list.every((name) => isChristkindlCustomer(name));
}

export function denverDate(ts) {
  const when = new Date(ts);
  if (Number.isNaN(when.getTime())) return '';
  return when.toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
}

function addDays(iso, n) {
  const [year, month, day] = String(iso || '').split('-').map(Number);
  if (!year || !month || !day) return '';
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}

function canonSku(raw, aliases) {
  const key = String(raw || '').trim();
  if (!key) return '';
  return (aliases && aliases[key]) || key;
}

function readCompletions(row) {
  try {
    const parsed = JSON.parse((row && row.completions) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

// Remaining dough from the inventory queue, labeled with the shape log's
// lot. Only shape_done rows supply a lot. A weekly count or a stock save
// is not a shape, and a snapshots field on any other action is ignored.
// Extra-batch rows count: they are shape_done with extra: 1.
export function unbakedDoughLots({
  productionLogs,
  doughQueue,
  skuAliases = {},
} = {}) {
  const shapes = [];
  (productionLogs || []).forEach((row) => {
    if (!row || row.action !== 'shape_done') return;
    readCompletions(row).forEach((entry) => {
      const batches = Number(entry && entry.batches) || 0;
      if (batches <= 0) return;
      const sku = canonSku(entry.sku, skuAliases);
      if (!sku) return;
      const shapeDate = row.date || denverDate(row.timeStamp);
      shapes.push({
        sku,
        ts: row.timeStamp || '',
        lot: row.lot || lotCodeFromDate(shapeDate),
        shapeDate,
        extra: !!(entry && entry.extra),
      });
    });
  });

  const lots = [];
  Object.keys(doughQueue || {}).forEach((sku) => {
    (doughQueue[sku] || []).forEach((entry) => {
      const pretzels = Math.max(0, Math.round(Number(entry && entry.pretzels) || 0));
      if (pretzels <= 0) return;
      const ts = (entry && entry.ts) || '';
      const idx = shapes.findIndex((shape) => shape.sku === sku && shape.ts && shape.ts === ts);
      const match = idx >= 0 ? shapes.splice(idx, 1)[0] : null;
      const shapeDate = (match && match.shapeDate) || denverDate(ts);
      lots.push({
        sku,
        pretzels,
        ts,
        lot: (match && match.lot) || lotCodeFromDate(shapeDate),
        shapeDate,
        extra: !!(match && match.extra),
      });
    });
  });
  return lots;
}

function countCutoff(productionLogs, skuAliases) {
  const baselines = {};
  (productionLogs || []).forEach((row) => {
    if (!row || (row.action !== 'inventory' && row.action !== 'weekly_count')) return;
    let snaps = [];
    try {
      snaps = JSON.parse(row.snapshots || '[]');
    } catch (err) {
      snaps = [];
    }
    if (!Array.isArray(snaps)) return;
    const ts = row.timeStamp || '';
    snaps.forEach((snap) => {
      const sku = canonSku(snap && snap.sku, skuAliases);
      if (!sku) return;
      const prev = baselines[sku];
      if (!prev || ts >= prev) baselines[sku] = ts;
    });
  });
  return baselines;
}

// Shape logs after the latest count, netted per lot. Undo rows reduce that
// lot. An extra batch adds once. Bakes, ship-outs, transfers and sales are
// not applied here — the inventory queue already did.
function postCountShapeLots(productionLogs, skuAliases, getBatchSize) {
  const sizeOf = typeof getBatchSize === 'function' ? getBatchSize : (() => 0);
  const baselines = countCutoff(productionLogs, skuAliases);
  const events = (productionLogs || [])
    .filter((row) => row && row.action === 'shape_done')
    .slice()
    .sort((a, b) => String(a.timeStamp || '').localeCompare(String(b.timeStamp || '')));
  const lots = [];
  events.forEach((row) => {
    readCompletions(row).forEach((entry) => {
      const batches = Number(entry && entry.batches) || 0;
      if (!batches) return;
      const sku = canonSku(entry.sku, skuAliases);
      const bs = sizeOf(sku);
      if (!sku || !bs) return;
      const ts = row.timeStamp || '';
      const cutoff = baselines[sku];
      if (cutoff && (!ts || ts <= cutoff)) return;
      const shapeDate = row.date || denverDate(ts);
      const lot = row.lot || lotCodeFromDate(shapeDate);
      let bucket = lots.find((item) => item.sku === sku && item.lot === lot);
      if (!bucket) {
        bucket = {
          sku, lot, shapeDate, pretzels: 0, extra: false, ts,
        };
        lots.push(bucket);
      }
      bucket.pretzels += batches * bs;
      if (entry.extra && batches > 0) bucket.extra = true;
    });
  });
  return lots.filter((item) => item.pretzels > 0);
}

// Lots still on hand. Quantities come from the inventory dough queue, which
// is seeded by counts and already nets bakes, ship-outs, transfers and
// sales. Lot labels come from summing shape logs after that count.
export function netUnbakedLots({
  productionLogs,
  doughQueue,
  getBatchSize,
  skuAliases = {},
} = {}) {
  const shaped = postCountShapeLots(productionLogs, skuAliases, getBatchSize);
  const queue = doughQueue || {};
  const skus = new Set([
    ...Object.keys(queue),
    ...shaped.map((item) => item.sku),
  ]);
  const result = [];
  skus.forEach((sku) => {
    const piles = (queue[sku] || [])
      .map((entry) => ({
        ts: (entry && entry.ts) || '',
        pretzels: Math.max(0, Number(entry && entry.pretzels) || 0),
      }))
      .filter((entry) => entry.pretzels > 0);
    const onHand = piles.reduce((sum, entry) => sum + entry.pretzels, 0);
    const mine = shaped.filter((item) => item.sku === sku);
    const shapedTotal = mine.reduce((sum, item) => sum + item.pretzels, 0);
    if (onHand > shapedTotal) {
      const oldest = piles[0] || {};
      const shapeDate = denverDate(oldest.ts);
      result.push({
        sku,
        lot: lotCodeFromDate(shapeDate),
        shapeDate,
        pretzels: Math.round(onHand - shapedTotal),
        extra: false,
        ts: oldest.ts || '',
      });
      mine.forEach((item) => result.push({
        ...item,
        pretzels: Math.round(item.pretzels),
      }));
      return;
    }
    let need = onHand;
    const suffix = [];
    for (let i = mine.length - 1; i >= 0 && need > 0; i -= 1) {
      const take = Math.min(mine[i].pretzels, need);
      suffix.unshift({
        ...mine[i],
        pretzels: Math.round(take),
      });
      need -= take;
    }
    suffix.forEach((item) => result.push(item));
  });
  return result.filter((item) => item.pretzels > 0);
}

// The shape card's plan is scheduled work plus regular logs. Extra batches
// stay on the extra card, so they are not also "done" on the plan.
export function shapePlanCounts({
  scheduledNeed = 0,
  loggedBatches = 0,
  extraBatches = 0,
} = {}) {
  const extra = Math.max(0, Number(extraBatches) || 0);
  const logged = Number(loggedBatches) || 0;
  const made = Math.max(0, logged - extra);
  const need = Math.max(0, Number(scheduledNeed) || 0);
  const total = need + made;
  return {
    total,
    made,
    left: Math.max(0, total - made),
  };
}

// Bake within this many days of the shape date, including the shape day.
// Baked pretzels then wait in the freezer until the order.
export const BAKE_WITHIN_DAYS = 4;

// Open days from the shape date through shape+4, strictly before delivery.
export function bakeDaysForShape({
  shapeDate,
  deliveryDate,
  today = '',
  withinDays = BAKE_WITHIN_DAYS,
} = {}) {
  const shape = String(shapeDate || '').slice(0, 10);
  const delivery = String(deliveryDate || '').slice(0, 10);
  if (!shape || !delivery) return [];
  const beforeShip = addDays(delivery, -SHAPE_TO_DELIVERY_LEAD);
  const lifeEnd = addDays(shape, withinDays);
  const end = lifeEnd < beforeShip ? lifeEnd : beforeShip;
  let cursor = today && today > shape ? today : shape;
  if (!cursor || !end || cursor > end) return [];
  const days = [];
  while (cursor && cursor <= end) {
    if (!isClosedDay(cursor)) days.push(cursor);
    cursor = addDays(cursor, 1);
  }
  return days;
}

function bakeCandidates(args) {
  const options = args || {};
  return bakeDaysForShape({
    shapeDate: options.shapeDate,
    deliveryDate: options.deliveryDate,
    today: options.today,
    withinDays: options.doughLifeDays == null ? BAKE_WITHIN_DAYS : options.doughLifeDays,
  });
}

// Shaping can start today and run through the day before delivery. More
// than a week ahead is allowed. Closed delivery dates are not a window.
export function shapeWindowForDelivery(deliveryDate, today = '') {
  const delivery = String(deliveryDate || '').slice(0, 10);
  if (!delivery || isClosedDay(delivery)) return null;
  const days = openProductionDates(delivery, SHAPE_TO_DELIVERY_LEAD, PLANNING_LEAD_DAYS);
  if (!days.length) return null;
  const end = days[days.length - 1];
  const startToday = String(today || '').slice(0, 10);
  if (startToday && startToday > end) return { start: end, end };
  const start = !startToday || startToday < days[0] ? days[0] : startToday;
  return { start, end };
}

// How many of `batches` can be baked inside the 4-day window without
// passing the daily bake cap. Must-do work still lands, on the latest
// day, even when that day goes over the cap.
export function batchesThatFitBakeCap({
  shapeDate,
  deliveryDate,
  batches,
  bakesOnDay = null,
  dailyCap = 16,
  today = '',
  mustPlace = false,
} = {}) {
  const days = bakeDaysForShape({ shapeDate, deliveryDate, today });
  const load = {};
  Object.keys(bakesOnDay || {}).forEach((day) => {
    load[day] = Number(bakesOnDay[day]) || 0;
  });
  let need = Math.max(0, Number(batches) || 0);
  const asked = need;
  const cap = Math.max(0, Number(dailyCap) || 0);
  for (let i = days.length - 1; i >= 0 && need > 0; i -= 1) {
    const day = days[i];
    const room = cap - (load[day] || 0);
    const take = Math.min(need, Math.max(0, room));
    if (take > 0) {
      load[day] = (load[day] || 0) + take;
      need -= take;
    }
  }
  let overCapacity = false;
  if (need > 0 && mustPlace && days.length) {
    const day = days[days.length - 1];
    load[day] = (load[day] || 0) + need;
    overCapacity = load[day] > cap;
    need = 0;
  }
  return { batches: asked - need, reserve: load, overCapacity };
}

// Latest open day from the shape date through four days later, and not
// after delivery. A day already at its bake cap is skipped so the bake
// rolls to the previous open day. Closed days are never returned.
export function bakeDateForLot({
  shapeDate,
  deliveryDate,
  today = '',
  doughLifeDays = DOUGH_AGE_FAIL_DAYS,
  minLead = BFP_MIN_LEAD,
  maxLead = BFP_MAX_LEAD,
  bakesOnDay = null,
  dailyCap = 16,
  capacityForDay = null,
  batches = 0,
} = {}) {
  const candidates = bakeCandidates({
    shapeDate, deliveryDate, today, doughLifeDays, minLead, maxLead,
  });
  if (!candidates.length) return '';
  const capFor = (day) => {
    if (typeof capacityForDay === 'function') {
      const n = Number(capacityForDay(day));
      if (n > 0) return n;
    }
    return dailyCap;
  };
  const need = Math.max(0, Number(batches) || 0);
  if (bakesOnDay) {
    const fits = candidates.filter((day) => {
      const used = Number(bakesOnDay[day]) || 0;
      return used + need <= capFor(day);
    });
    if (fits.length) return fits[fits.length - 1];
  }
  return candidates[candidates.length - 1];
}

// Every legal bake day for this lot, earliest first. schedulePool uses
// the range so a full last day can roll backward instead of overfilling.
export function bakeWindowForLot(args) {
  const candidates = bakeCandidates(args || {});
  if (!candidates.length) return null;
  return { start: candidates[0], end: candidates[candidates.length - 1] };
}

// Pull pretzels already promised to an order out of the shared dough
// balance. Another order, including Christkindl, cannot bake them.
// releaseHeldDough puts them back on the day that order is baked.
export function holdCoveredDough(doughBalance, pool) {
  (pool || []).forEach((item) => {
    if (!item || item.heldPretzels) return;
    const n = (item.doughLots || []).reduce((sum, lot) => sum + (Number(lot.pretzels) || 0), 0);
    if (n <= 0) return;
    item.heldPretzels = n;
    doughBalance[item.sku] = Math.max(0, (doughBalance[item.sku] || 0) - n);
  });
  return doughBalance;
}

export function releaseHeldDough(doughBalance, item) {
  const n = Number(item && item.heldPretzels) || 0;
  if (!item || n <= 0 || item.heldReleased) return 0;
  item.heldReleased = true;
  doughBalance[item.sku] = (doughBalance[item.sku] || 0) + n;
  return n;
}

function namesOf(item) {
  const raw = item && (item.orders || item.customer);
  return (Array.isArray(raw) ? raw : [raw])
    .map((name) => String(name || '').trim())
    .filter(Boolean);
}

function itemIsBuffer(item) {
  const names = namesOf(item);
  return names.length > 0 && names.every((name) => isBufferName(name));
}

function portionBucket(customer) {
  if (isChristkindlCustomer(customer)) return 'christkindl';
  if (isBufferName(customer)) return 'buffer';
  return 'customer';
}

// Same-day Christkindl, BUFFER, and customer lines are separate items.
// Only the customer item is netted first. Portions carry each customer's
// pretzels so a merged row cannot hide the split.
export function splitChristkindlItem(item) {
  const portions = item && item.portions;
  if (!portions || !portions.length) return [item];
  const buckets = { customer: [], buffer: [], christkindl: [] };
  portions.forEach((row) => {
    buckets[portionBucket(row.customer)].push(row);
  });
  const groups = ['customer', 'buffer', 'christkindl']
    .map((name) => buckets[name])
    .filter((rows) => rows.length);
  if (groups.length < 2) return [item];
  return groups.map((rows) => ({
    ...item,
    id: `${item.deliveryDate || ''}|${item.sku || ''}|${rows.map((row) => row.customer).join('+')}`,
    orders: rows.map((row) => row.customer),
    portions: rows,
    shapeLeftP: rows.reduce((sum, row) => sum + (Number(row.shapePretzels) || 0), 0),
    bfpLeftP: rows.reduce((sum, row) => sum + (Number(row.bfpPretzels) || 0), 0),
    pretzels: rows.reduce((sum, row) => sum + (Number(row.shapePretzels) || 0), 0),
    coveredBake: false,
    doughLots: [],
  }));
}

// Pool rows that share a SKU and a date are different orders. Match the
// id copied onto the ranked row. Never guess when more than one row matches.
export function findPoolItem(pool, key) {
  if (!pool || !key) return null;
  if (key.id) {
    const hit = pool.find((item) => item.id === key.id);
    if (hit) return hit;
  }
  const matches = (pool || []).filter((item) => item.sku === key.sku
    && item.deliveryDate === key.deliveryDate);
  return matches.length === 1 ? matches[0] : null;
}

function coverItem(item, queue, today) {
  if (!item) return;
  if (customersAreChristkindl(namesOf(item))) {
    item.doughLots = [];
    item.coveredBake = false;
    return;
  }
  let left = Math.max(0, Number(item.shapeLeftP) || 0);
  const used = [];
  while (left > 0 && queue.length > 0 && queue[0].pretzels > 0) {
    const head = queue[0];
    const take = Math.min(left, head.pretzels);
    head.pretzels -= take;
    left -= take;
    used.push({
      lot: head.lot,
      shapeDate: head.shapeDate,
      pretzels: take,
      extra: head.extra,
    });
    if (head.pretzels <= 0) queue.shift();
  }
  item.shapeLeftP = left;
  item.doughLots = used;
  item.coveredBake = false;
  item.earlyBakePretzels = 0;
  item.earlyBakeWindow = null;
  const covered = used.reduce((sum, row) => sum + row.pretzels, 0);
  // Any shaped dough, including a partial cover and an extra batch, has to
  // bake within 4 days of its shape date. A full cover bakes the whole order.
  if (covered > 0 && (Number(item.bfpLeftP) || 0) > 0) {
    const shapeDate = used.map((row) => row.shapeDate).filter(Boolean).sort()[0];
    const window = bakeWindowForLot({
      shapeDate,
      deliveryDate: item.deliveryDate,
      today,
    });
    item.earlyBakePretzels = covered;
    item.earlyBakeWindow = window;
    if (left <= 0 && window) {
      item.bfpWindow = window;
      item.coveredBake = true;
    }
  }
}

// After shaping is placed, point each remaining bake at that shape day.
// A run split across shape days becomes one bake item per shape day, so a
// later portion is not baked on the first portion's deadline.
export function assignBakeWindows(bfpPool, shapePool, today = '') {
  const extra = [];
  (bfpPool || []).forEach((item) => {
    if (!item || item.coveredBake) return;
    const shape = (shapePool || []).find((row) => row
      && (row.id === item.shapeId || row.id === item.id));
    const placed = (shape && shape.placed) || [];
    if (!placed.length) return;
    let left = Math.max(0, Number(item.left) || 0);
    placed.forEach((part, index) => {
      if (left <= 0) return;
      const window = bakeWindowForLot({
        shapeDate: part.day,
        deliveryDate: item.deliveryDate,
        today,
      });
      if (!window) return;
      const take = Math.min(left, Math.max(0, Number(part.batches) || 0));
      if (!(take > 0)) return;
      left -= take;
      if (index === 0) {
        item.left = take;
        item.window = window;
        return;
      }
      extra.push({
        ...item,
        id: `${item.id}|${part.day}`,
        left: take,
        window,
        coveredBake: false,
        doughLots: null,
      });
    });
    if (left > 0) item.left += left;
  });
  extra.forEach((item) => bfpPool.push(item));
  return bfpPool;
}

// Net unbaked lots onto planner items. Customer orders first, earliest
// delivery date first, then BUFFER. Christkindl is not netted. A fully
// covered order keeps a bake window (not one pinned day) so schedulePool
// can roll off a day that is already at 16 bakes.
export function applyDoughCover(itemsBySku, lots, today) {
  const remaining = {};
  (lots || []).forEach((lot) => {
    const sku = lot && lot.sku;
    if (!sku) return;
    if (!remaining[sku]) remaining[sku] = [];
    remaining[sku].push({
      sku,
      lot: lot.lot || '',
      shapeDate: lot.shapeDate || '',
      pretzels: Math.max(0, Math.round(Number(lot.pretzels) || 0)),
      ts: lot.ts || '',
      extra: !!lot.extra,
    });
  });

  Object.keys(itemsBySku || {}).forEach((sku) => {
    const expanded = [];
    (itemsBySku[sku] || []).forEach((item) => {
      splitChristkindlItem(item).forEach((part) => expanded.push(part));
    });
    expanded.sort((a, b) => {
      const bufferOrder = (itemIsBuffer(a) ? 1 : 0) - (itemIsBuffer(b) ? 1 : 0);
      if (bufferOrder !== 0) return bufferOrder;
      return String(a.deliveryDate || '').localeCompare(String(b.deliveryDate || ''));
    });
    itemsBySku[sku] = expanded;
    const queue = remaining[sku] || [];
    expanded.forEach((item) => coverItem(item, queue, today));
  });
  return itemsBySku;
}

// schedulePool calls this after the day walk. Covered bakes were held out
// of the earliest-day pass. Each one lands on the latest open day in its
// window that is still under that day's bake cap.
export function finalizeCoveredBakes(sched, pool, {
  today = '',
  capacityForDay = null,
  dailyCap = 16,
} = {}) {
  const plan = sched || {};
  const bakesOnDay = {};
  Object.keys(plan).forEach((day) => {
    bakesOnDay[day] = (plan[day] || []).reduce((sum, item) => sum + (Number(item.batches) || 0), 0);
  });
  (pool || []).forEach((item) => {
    if (!item || !(item.left > 0) || !item.coveredBake) return;
    const shapeDate = (item.doughLots || [])
      .map((lot) => lot.shapeDate)
      .filter(Boolean)
      .sort()[0];
    const batches = item.left;
    const bakeDate = bakeDateForLot({
      shapeDate,
      deliveryDate: item.deliveryDate,
      today,
      bakesOnDay,
      dailyCap,
      capacityForDay,
      batches,
    });
    if (!bakeDate) return;
    const capFor = typeof capacityForDay === 'function'
      ? Number(capacityForDay(bakeDate)) || dailyCap
      : dailyCap;
    const overCapacity = (bakesOnDay[bakeDate] || 0) + batches > capFor;
    item.left = 0;
    if (!plan[bakeDate]) plan[bakeDate] = [];
    plan[bakeDate].push({
      sku: item.sku,
      batches,
      deliveryDates: [item.deliveryDate],
      orders: [...(item.orders || [])],
      lots: item.doughLots || null,
      overCapacity,
      overloaded: overCapacity,
    });
    bakesOnDay[bakeDate] = (bakesOnDay[bakeDate] || 0) + batches;
  });
  return plan;
}

// The name schedulePool calls. A 2-batch bake does not land on a day that
// already has 15 when the cap is 16.
export function schedulePoolPlaceCovered(sched, pool, options) {
  return finalizeCoveredBakes(sched, pool, options);
}
