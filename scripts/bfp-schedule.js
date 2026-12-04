// Pure BFP dough scheduling. schedulePool in the production page calls these
// so a partial tray still gets a bake card, and aged dough with no order
// gets a leftover card on the next day that still has room.

export const BFP_MIN_LEAD = 1;
export const BFP_MAX_LEAD = 3;

export function addIsoDays(isoDate, days) {
  const d = new Date(`${isoDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Batches to bake from the dough on hand. A full batch still wins. Under one
// batch, take whole trays only, so 36 pieces of a 72-piece batch (9 per tray)
// is a 4-tray card instead of being dropped by Math.floor.
export function bfpTakeFromDough({
  doughPretzels = 0,
  batchSize = 0,
  traySize = 0,
  demandBatches = 0,
} = {}) {
  const dough = Math.max(0, Number(doughPretzels) || 0);
  const bs = Math.max(0, Number(batchSize) || 0);
  const ts = Math.max(0, Number(traySize) || 0);
  const demand = Math.max(0, Number(demandBatches) || 0);
  if (bs <= 0 || demand <= 0 || dough <= 0) return 0;

  const fullBatches = Math.floor(dough / bs);
  if (fullBatches >= 1) return Math.min(demand, fullBatches);

  const demandP = demand * bs;
  const trayP = ts > 0 ? ts : dough;
  const availableP = ts > 0 ? Math.floor(dough / trayP) * trayP : dough;
  if (availableP <= 0) return 0;
  const useP = Math.min(availableP, demandP);
  const snapped = ts > 0 ? Math.floor(useP / trayP) * trayP : useP;
  if (snapped <= 0) return 0;
  return snapped / bs;
}

// Pretzels still in the queue after FIFO consumption, once they are at least
// warnDays old. Newest dough is what remains when demand ate the oldest first.
export function agedUnusedPretzels({
  queue = [],
  consumedPretzels = 0,
  warnDays = 5,
  now = Date.now(),
} = {}) {
  let skip = Math.max(0, Number(consumedPretzels) || 0);
  let aged = 0;
  const ordered = [...queue]
    .filter((entry) => entry && (Number(entry.pretzels) || 0) > 0)
    .sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  ordered.forEach((entry) => {
    let left = Number(entry.pretzels) || 0;
    if (skip > 0) {
      const used = Math.min(left, skip);
      left -= used;
      skip -= used;
    }
    if (left <= 0) return;
    const ageDays = Math.floor((now - new Date(entry.ts).getTime()) / 86400000);
    if (ageDays >= warnDays) aged += left;
  });
  return aged;
}

// Place leftover dough on the earliest day with room under the cap. One card
// per day. A day that already bakes this SKU for an order is skipped so the
// leftover card stays separate. Does not exceed that day's remaining batches.
export function placeLeftoverDough({
  days = [],
  sku,
  pretzels = 0,
  batchSize = 0,
  traySize = 0,
} = {}) {
  let remainingP = Math.max(0, Number(pretzels) || 0);
  const bs = Math.max(0, Number(batchSize) || 0);
  if (!sku || bs <= 0 || remainingP <= 0) return [];
  const cards = [];
  days.forEach((day) => {
    if (remainingP <= 0) return;
    const skus = day.skus || [];
    if (skus.includes(sku)) return;
    let room = (Number(day.capacity) || 0) - (Number(day.usedBatches) || 0);
    if (room <= 0) return;
    let placed = 0;
    let guard = 0;
    while (remainingP > 0 && room > 0 && guard < 8) {
      guard += 1;
      const take = bfpTakeFromDough({
        doughPretzels: remainingP,
        batchSize: bs,
        traySize,
        demandBatches: Math.min(remainingP / bs, room),
      });
      if (take <= 0) break;
      placed += take;
      remainingP -= take * bs;
      room -= take;
    }
    if (placed > 0) {
      cards.push({
        date: day.date,
        sku,
        batches: placed,
        leftover: true,
        orders: ['leftover dough'],
      });
    }
  });
  return cards;
}

// One SKU, one order, dough already on hand. Mirrors the BFP window
// (delivery minus max lead through delivery minus min lead) and the
// partial-tray take schedulePool uses.
export function schedulePartialBfp({
  today,
  deliveryDate,
  orderPretzels,
  frozenPretzels = 0,
  doughPretzels = 0,
  batchSize,
  traySize,
  dailyCap = 16,
  lookahead = 14,
  maxLead = BFP_MAX_LEAD,
  minLead = BFP_MIN_LEAD,
} = {}) {
  const demandP = Math.max(0, (Number(orderPretzels) || 0) - (Number(frozenPretzels) || 0));
  const bs = Math.max(0, Number(batchSize) || 0);
  const ts = Math.max(0, Number(traySize) || 0);
  if (demandP <= 0 || bs <= 0) return { window: null, cards: [] };
  const window = {
    start: addIsoDays(deliveryDate, -maxLead),
    end: addIsoDays(deliveryDate, -minLead),
  };
  let demandBatches = Math.ceil(demandP / bs);
  let dough = Math.max(0, Number(doughPretzels) || 0);
  const cards = [];
  const horizon = lookahead + maxLead;
  for (let i = 0; i < horizon; i += 1) {
    const day = addIsoDays(today, i);
    const inWindow = day >= window.start && day <= window.end;
    if (inWindow && demandBatches > 0 && dough > 0) {
      const take = bfpTakeFromDough({
        doughPretzels: dough,
        batchSize: bs,
        traySize: ts,
        demandBatches: Math.min(demandBatches, dailyCap),
      });
      if (take > 0) {
        const pieces = Math.round(take * bs);
        cards.push({
          date: day,
          batches: take,
          pieces,
          trays: ts > 0 ? Math.round(pieces / ts) : 0,
        });
        dough -= pieces;
        demandBatches -= take;
      }
    }
  }
  return { window, cards };
}
