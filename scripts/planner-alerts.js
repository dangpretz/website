// One-line copy for a missed bake and for dough that is 6 days or older.
// Spanish is the crew default. One language at a time — the page toggles.

export function missedBakeBannerText({ skuName, customer, lang = 'es' } = {}) {
  const name = skuName || '';
  const who = customer || '';
  if (lang === 'en') return `Did you bake ${name} for ${who}? Tap to log it.`;
  return `¿Horneaste ${name} para ${who}? Toca para anotarlo.`;
}

export function doughAgeLine({ skuName, ageDays, lang = 'es' } = {}) {
  const name = skuName || '';
  const days = Math.max(0, Math.round(Number(ageDays) || 0));
  if (lang === 'en') {
    const word = days === 1 ? 'day' : 'days';
    return `Check dough age before baking · ${name} · ${days} ${word}`;
  }
  const word = days === 1 ? 'día' : 'días';
  return `Revisa la edad de la masa antes de hornear · ${name} · ${days} ${word}`;
}

export function managerMissedBakeText({
  customer, dateLabel, pretzels, skuName, lang = 'es',
} = {}) {
  const n = Math.round(Number(pretzels) || 0);
  const who = customer || '';
  const when = dateLabel || '';
  const name = skuName || '';
  if (lang === 'en') {
    return `${who} ${when}: ${n} ${name} shipped, bake never logged.`;
  }
  return `${who} ${when}: salieron ${n} ${name} y nadie anotó el horneado.`;
}

export function managerNoStockText({
  customer, dateLabel, pretzels, skuName, kind = 'pretzel', lang = 'es',
} = {}) {
  const n = Math.round(Number(pretzels) || 0);
  const who = customer || '';
  const when = dateLabel || '';
  const name = skuName || '';
  if (lang === 'en') {
    const noun = kind === 'dip' ? 'dip' : name;
    return `${who} ${when}: ${n} ${noun} shipped with no stock on the books.`;
  }
  return `${who} ${when}: salieron ${n} ${name} y no había inventario.`;
}

export function managerLateQuestion({ dateLabel, kind = 'pretzel', lang = 'es' } = {}) {
  const when = dateLabel || '';
  if (kind === 'dip') {
    if (lang === 'en') return `Was this dip made before or after the ${when} ship-out?`;
    return `¿Esta salsa se hizo antes o después del envío del ${when}?`;
  }
  if (lang === 'en') return `Was this dough made before or after the ${when} ship-out?`;
  return `¿Esta masa se hizo antes o después del envío del ${when}?`;
}

export function openTabLine({ skuName, pretzels, lang = 'es' } = {}) {
  const n = Math.round(Number(pretzels) || 0);
  const name = skuName || '';
  if (lang === 'en') return `${name}: ${n} already counted by a ship-out`;
  return `${name}: ${n} ya contados en un envío`;
}
