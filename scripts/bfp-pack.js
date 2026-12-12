/**
 * Bake-tab pack list (display only).
 *
 * A bake card lists the deliveries it was scheduled for. Today's shipments
 * are added only when the card itself is for today. Future bake cards used
 * to call dateSet.add(today) unconditionally, so every twist card on every
 * day counted today's Twisted Sugar cases on top of its own order.
 *
 * Orders frozen stock already covers never get a bake card. On today's
 * bake tab those SKUs still need a pack list, so shipOnlyCards builds a
 * zero-work card for each one. Planning math does not read these cards.
 */

const INACTIVE_DELIVERY_STATUSES = new Set(['delivered', 'picked_up', 'cancelled']);

function canonicalSku(raw, skuAliases) {
  const key = String(raw || '').trim();
  if (key && skuAliases && skuAliases[key]) return skuAliases[key];
  return key;
}

function lineItemsOf(delivery) {
  if (!delivery) return [];
  if (Array.isArray(delivery.lineItems)) return delivery.lineItems;
  try {
    const parsed = JSON.parse(delivery.lineItems || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Calendar day before `dateStr` (YYYY-MM-DD). Date-only, so it does not
 * depend on the machine timezone.
 */
export function previousCalendarDay(dateStr) {
  const [year, month, day] = String(dateStr || '').split('-').map(Number);
  if (!year || !month || !day) return '';
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() - 1);
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  return `${date.getUTCFullYear()}-${mm}-${dd}`;
}

/**
 * Delivery dates whose cases belong on this card.
 * Returns null when the card should not render a pack list.
 * Today's date is included only when `dateStr` is today.
 */
export function packDateSet(dateStr, todayStr, deliveryDates) {
  const dates = (Array.isArray(deliveryDates) ? deliveryDates : []).filter(Boolean);
  const hasBakeDates = dates.length > 0;
  if (!hasBakeDates && dateStr !== todayStr) return null;
  const dateSet = new Set(dates);
  // Only the card for today picks up today's deliveries. A Saturday bake
  // card must not also list Tuesday's Twisted Sugar cases.
  if (dateStr === todayStr) dateSet.add(todayStr);
  return dateSet;
}

/**
 * Active, non-shape-only pack rows for one SKU on the dates in `dateSet`.
 * Case counts come only from an explicit caseSize and caseCount. Falling
 * back to ceil(qty / default case size) would show a 15-pretzel order as
 * "1×32". Without explicit cases the row keeps the pretzel count only.
 */
export function packsForSku({
  deliveries,
  dateSet,
  sku,
  skuAliases = {},
}) {
  if (!dateSet || !sku) return [];
  const packs = [];
  (deliveries || []).forEach((deliv) => {
    if (!deliv || !dateSet.has(deliv.date)) return;
    if (INACTIVE_DELIVERY_STATUSES.has(deliv.status)) return;
    // eslint-disable-next-line no-underscore-dangle -- flag set by resolveDeliveries
    if (deliv._shapeOnly) return;
    lineItemsOf(deliv).forEach((it) => {
      if (canonicalSku(it && it.sku, skuAliases) !== sku) return;
      const qty = Number(it.quantity) || 0;
      if (qty <= 0) return;
      const explicitCs = Number(it.caseSize) || 0;
      const explicitCc = Number(it.caseCount) || 0;
      const hasExplicitCases = explicitCs > 0 && explicitCc > 0;
      packs.push({
        deliveryId: deliv.deliveryId || '',
        customer: deliv.customer || deliv.location || '?',
        date: deliv.date,
        caseSize: hasExplicitCases ? explicitCs : 0,
        caseCount: hasExplicitCases ? explicitCc : 0,
        qty,
      });
    });
  });
  return packs;
}

/**
 * Zero-work cards for SKUs that ship today and have no bake card.
 * Frozen stock can cover an order completely, and then the scheduler
 * places nothing — the pack list still has to show on today's bake tab.
 * Not created for shape, for any other day, or for a SKU that already
 * has a card (that card's pack list includes today).
 */
export function shipOnlyCards({
  type,
  dateStr,
  todayStr,
  deliveries,
  existingSkus,
  skuAliases = {},
}) {
  if (type !== 'bfp' || dateStr !== todayStr) return [];
  const have = new Set(existingSkus || []);
  const bySku = new Map();
  (deliveries || []).forEach((deliv) => {
    if (!deliv || deliv.date !== todayStr) return;
    if (INACTIVE_DELIVERY_STATUSES.has(deliv.status)) return;
    // eslint-disable-next-line no-underscore-dangle -- flag set by resolveDeliveries
    if (deliv._shapeOnly) return;
    const name = deliv.customer || deliv.location || '';
    lineItemsOf(deliv).forEach((it) => {
      const sku = canonicalSku(it && it.sku, skuAliases);
      if (!sku || have.has(sku)) return;
      const qty = Number(it.quantity) || 0;
      if (qty <= 0) return;
      let card = bySku.get(sku);
      if (!card) {
        card = {
          sku,
          batches: 0,
          needBatches: 0,
          madeBatches: 0,
          deliveryDates: [todayStr],
          orders: [],
          urgent: false,
          isOverdue: false,
          overloaded: false,
          morningPriority: false,
          deferredTo: null,
          shipOnly: true,
        };
        bySku.set(sku, card);
      }
      if (name && !card.orders.includes(name)) card.orders.push(name);
    });
  });
  return [...bySku.values()];
}

/**
 * Orders the bake phone shows for a production day.
 * A delivery is included when today's bake schedule names its ship date
 * for one of its pretzels, or when it ships today and frozen stock already
 * covered it (pack only). Dips and other skipped SKUs stay off the card.
 * The card is the whole order: every remaining line, not only the slice
 * scheduled today.
 */
export function ordersOnBakeDay({
  dateStr,
  todayStr,
  scheduleItems = [],
  deliveries = [],
  skuAliases = {},
  shipOnlySkus = [],
  skipSkus = [],
}) {
  const skip = new Set((skipSkus || []).map((sku) => canonicalSku(sku, skuAliases)));
  const shipOnly = new Set((shipOnlySkus || []).map((sku) => canonicalSku(sku, skuAliases)));
  const datesBySku = new Map();
  (scheduleItems || []).forEach((item) => {
    const sku = canonicalSku(item && item.sku, skuAliases);
    if (!sku || skip.has(sku)) return;
    if (!datesBySku.has(sku)) datesBySku.set(sku, new Set());
    (item.deliveryDates || []).forEach((day) => {
      if (day) datesBySku.get(sku).add(day);
    });
  });
  const orders = [];
  (deliveries || []).forEach((deliv) => {
    if (!deliv || !deliv.deliveryId) return;
    if (INACTIVE_DELIVERY_STATUSES.has(deliv.status)) return;
    // eslint-disable-next-line no-underscore-dangle -- flag set by resolveDeliveries
    if (deliv._shapeOnly) return;
    const lines = [];
    lineItemsOf(deliv).forEach((it) => {
      const sku = canonicalSku(it && it.sku, skuAliases);
      const qty = Number(it && it.quantity) || 0;
      if (!sku || skip.has(sku) || qty <= 0) return;
      const explicitCs = Number(it.caseSize) || 0;
      const explicitCc = Number(it.caseCount) || 0;
      lines.push({
        sku,
        qty,
        caseSize: explicitCs > 0 && explicitCc > 0 ? explicitCs : 0,
        caseCount: explicitCs > 0 && explicitCc > 0 ? explicitCc : 0,
      });
    });
    if (!lines.length) return;
    const scheduled = lines.some((line) => {
      const dates = datesBySku.get(line.sku);
      return dates && dates.has(deliv.date);
    });
    const packToday = dateStr === todayStr
      && deliv.date === todayStr
      && lines.some((line) => shipOnly.has(line.sku));
    if (!scheduled && !packToday) return;
    orders.push({
      deliveryId: deliv.deliveryId,
      customer: deliv.customer || deliv.location || '?',
      date: deliv.date || '',
      lines,
    });
  });
  orders.sort((a, b) => (a.date || '').localeCompare(b.date || '')
    || a.customer.localeCompare(b.customer));
  return orders;
}

/**
 * Pretzels in a packed line. Cases times the catalog pack size.
 * The line's quantity field can disagree (a 4×32 order stored as 144).
 */
export function packoutPretzels(line, catalogSize) {
  const cases = Number(line && line.caseCount) || 0;
  const size = Number(catalogSize) > 0
    ? Number(catalogSize)
    : (Number(line && line.caseSize) || 0);
  if (cases > 0 && size > 0) return cases * size;
  return Number(line && line.qty) || 0;
}

/**
 * Pretzels still to bake. A finished bake drops off.
 *
 * `bakedPretzels` is today's bfp_done. Pretzels already explained by a
 * delivered order are not subtracted again from a different open order.
 * Work need is batches still on the schedule (not the day's full workload,
 * which includes pretzels already baked). The list shows the larger of
 * the open orders and that remaining work, after today's open bakes.
 */
export function pendingBakeQuantities({
  openOrderPretzels = {},
  bakedPretzels = {},
  deliveredPretzels = {},
  workNeedPretzels = {},
} = {}) {
  const skus = new Set([
    ...Object.keys(openOrderPretzels || {}),
    ...Object.keys(workNeedPretzels || {}),
  ]);
  const out = {};
  skus.forEach((sku) => {
    const open = Math.max(0, Number(openOrderPretzels[sku]) || 0);
    const delivered = Math.max(0, Number(deliveredPretzels[sku]) || 0);
    const baked = Math.max(0, Number(bakedPretzels[sku]) || 0);
    const bakedForOpen = Math.max(0, baked - delivered);
    const work = Math.max(0, Number(workNeedPretzels[sku]) || 0);
    // Logged bakes cover scheduled work even when that order was also
    // delivered. A delivered bake is not subtracted again from a different
    // open order.
    const workLeft = Math.max(0, work - baked);
    const orderLeft = Math.max(0, open - bakedForOpen);
    const left = Math.max(workLeft, orderLeft);
    if (left > 0) out[sku] = left;
  });
  return out;
}

/**
 * Prior-day completion cue. Only the previous calendar day counts.
 * The cue is display-only ("carried over from yesterday"); it is not
 * used when the schedule is computed. Summing every earlier log date
 * made it read as if the whole history was done yesterday.
 */
export function priorCompletions(productionState, dateStr, doneKey) {
  const priorBySku = {};
  const priorLatestDate = {};
  const yesterday = previousCalendarDay(dateStr);
  Object.entries(productionState || {}).forEach(([d, st]) => {
    if (d >= dateStr) return;
    if (!yesterday || d < yesterday) return;
    const rows = (st && st[doneKey]) || [];
    rows.forEach((c) => {
      const n = Number(c && c.batches) || 0;
      if (!n) return;
      priorBySku[c.sku] = (priorBySku[c.sku] || 0) + n;
      if (!priorLatestDate[c.sku] || d > priorLatestDate[c.sku]) {
        priorLatestDate[c.sku] = d;
      }
    });
  });
  return { priorBySku, priorLatestDate };
}
