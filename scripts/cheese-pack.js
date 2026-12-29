// Cheese-dip packing labels. Batch math stays in scheduleDip (1 batch =
// 150 servings). These helpers keep 3oz cups and 25-serving bulk bags
// separate so the crew can pack the right container.

const BULK_SERVINGS = 25;

function n(value) {
  return Math.max(0, Math.round(Number(value) || 0));
}

function isEs(lang) {
  return lang === 'es';
}

// Pack counts on one order. Missing cups/bulkBags fall back to cups so a
// leftover servings-only cover still names a 3oz pack instead of guessing bags.
export function cheeseCoverPack(cover) {
  const cups = n(cover && cover.cups);
  const bulkBags = n(cover && cover.bulkBags);
  if (cups > 0 || bulkBags > 0) return { cups, bulkBags };
  return { cups: n(cover && cover.qty), bulkBags: 0 };
}

export function cheesePackTotals(covers) {
  return (covers || []).reduce((sum, cover) => {
    const pack = cheeseCoverPack(cover);
    return {
      cups: sum.cups + pack.cups,
      bulkBags: sum.bulkBags + pack.bulkBags,
    };
  }, { cups: 0, bulkBags: 0 });
}

export function mergeCheeseCovers(batches) {
  const seen = new Set();
  const merged = [];
  (batches || []).forEach((batch) => {
    (batch.covers || []).forEach((cover) => {
      const key = `${cover.deliveryId || ''}|${cover.customer}|${cover.qty}|${cover.deliveryDate}`;
      if (seen.has(key)) return;
      seen.add(key);
      merged.push(cover);
    });
  });
  return merged;
}

function bulkBagWords(count, lang, { compact = false, withSize = false } = {}) {
  if (isEs(lang)) {
    if (compact) return `${count} ${count === 1 ? 'bolsa' : 'bolsas'}`;
    const noun = count === 1 ? 'bolsa grande' : 'bolsas grandes';
    return withSize ? `${count} ${noun} (25 porc.)` : `${count} ${noun}`;
  }
  if (compact) return `${count} ${count === 1 ? 'bag' : 'bags'}`;
  const noun = count === 1 ? 'bulk bag' : 'bulk bags';
  return withSize ? `${count} ${noun} (25-srv)` : `${count} ${noun}`;
}

function cupWords(count, lang, { compact = false } = {}) {
  if (isEs(lang)) {
    if (compact) return `${count} ${count === 1 ? 'vaso' : 'vasos'}`;
    return `${count} ${count === 1 ? 'vaso de 3 oz' : 'vasos de 3 oz'}`;
  }
  if (compact) return `${count} ${count === 1 ? 'cup' : 'cups'}`;
  return `${count} × 3oz ${count === 1 ? 'cup' : 'cups'}`;
}

export function cheesePackPills(pack, lang = 'en') {
  const cups = n(pack && pack.cups);
  const bulkBags = n(pack && pack.bulkBags);
  const prefix = isEs(lang) ? 'EMPACAR:' : 'PACK:';
  const bulk = bulkBags > 0 ? bulkBagWords(bulkBags, lang, { withSize: true }) : '';
  const cup = cups > 0 ? cupWords(cups, lang) : '';
  const parts = [bulk, cup].filter(Boolean);
  return {
    prefix,
    bulk,
    cups: cup,
    summary: parts.length ? `${prefix} ${parts.join(' · ')}` : '',
  };
}

export function formatCheesePackSummary(pack, lang = 'en') {
  return cheesePackPills(pack, lang).summary;
}

export function formatCheeseCustomerPackLine(cover, lang = 'en') {
  const pack = cheeseCoverPack(cover);
  const parts = [];
  if (pack.bulkBags > 0) parts.push(bulkBagWords(pack.bulkBags, lang));
  if (pack.cups > 0) parts.push(cupWords(pack.cups, lang));
  const who = (cover && cover.customer) || '?';
  return parts.length ? `${who}: ${parts.join(' · ')}` : who;
}

export function formatCheeseOrderLine(cover, lang = 'en') {
  const pack = cheeseCoverPack(cover);
  const parts = [];
  if (pack.bulkBags > 0) {
    const servings = pack.bulkBags * BULK_SERVINGS;
    const bags = bulkBagWords(pack.bulkBags, lang);
    parts.push(isEs(lang) ? `${bags} (${servings} porc.)` : `${bags} (${servings} srv)`);
  }
  if (pack.cups > 0) parts.push(cupWords(pack.cups, lang));
  const who = (cover && cover.customer) || '?';
  const when = isEs(lang) ? 'para' : 'for';
  const date = (cover && cover.deliveryDate) || '';
  const body = parts.length ? parts.join(' · ') : `${n(cover && cover.qty)}p`;
  return `${who}: ${body} ${when} ${date}`.trim();
}

export function formatCheesePackWeekSuffix(pack, lang = 'en') {
  const cups = n(pack && pack.cups);
  const bulkBags = n(pack && pack.bulkBags);
  const parts = [];
  if (bulkBags > 0) parts.push(bulkBagWords(bulkBags, lang, { compact: true }));
  if (cups > 0) parts.push(cupWords(cups, lang, { compact: true }));
  return parts.length ? ` → ${parts.join(' + ')}` : '';
}

export function cheeseDipLabel(lang = 'en') {
  return isEs(lang) ? 'salsa de queso' : 'cheese dip';
}

export function isCheeseBufferCover(cover) {
  return /^buffer\b/i.test(String((cover && cover.customer) || '').trim());
}
