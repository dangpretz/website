/* Retail counter hours through Sun Dec 27, 2026 (America/Denver).
   Closed this weekend, Fri–Sun Dec 18–20.
   Next open days are Sat–Sun Dec 26–27, 11am–6pm (last day Sun Dec 27).
   Also closed Christmas Eve, Christmas Day, New Year's Eve, and New Year's Day.
   After Dec 27 the seasonal hours notice becomes “Wholesale orders continue.”
   with a link to wholesale. Do not invent later retail hours. */

export const RETAIL_LAST_DAY = '2026-12-27';
export const CHRISTMAS_EVE = '2026-12-24';
export const CHRISTMAS_DAY = '2026-12-25';
export const NEW_YEARS_EVE = '2026-12-31';
export const NEW_YEARS_DAY = '2027-01-01';

export const RETAIL_OPEN_DAYS = [
  '2026-12-11',
  '2026-12-12',
  '2026-12-13',
  '2026-12-26',
  '2026-12-27',
];

export const RETAIL_HOURS_NOTICE = 'Our retail shop is closed this weekend (Fri-Sun, Dec 18-20). Next open days are Sat-Sun, Dec 26-27, 11am-6pm. '
  + 'Closed Christmas Eve (Thu, Dec 24), Christmas Day (Fri, Dec 25), '
  + 'New Year\'s Eve (Thu, Dec 31), and New Year\'s Day (Fri, Jan 1). '
  + 'Our retail shop\'s last day is Sun, Dec 27; wholesale orders continue.';

export const AFTER_RETAIL_LABEL = 'Wholesale orders continue.';

const LEGACY_CLOSURE = /Shop closed Mon Nov 30/;
const RETAIL_SENTENCE = /Our retail shop is closed this weekend \(Fri-Sun, Dec 18-20\)/;
const OPEN_DAY = new Set(RETAIL_OPEN_DAYS);
const HOURS_TIME = /11\s*am\s*[–—-]\s*[678]\s*pm/i;
const HOURS_DAY = /fri|sunday/i;

export function denverDay(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Denver',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function retailHoursActive(date) {
  return denverDay(date) <= RETAIL_LAST_DAY;
}

export function isChristmasDay(date) {
  return denverDay(date) === CHRISTMAS_DAY;
}

export function isRetailOpenDay(date) {
  return OPEN_DAY.has(denverDay(date));
}

export function resolveClosureDate(override, now = new Date()) {
  if (typeof override === 'string' && override) {
    const parsed = new Date(override);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return now;
}

export function isShopHoursText(text) {
  const value = String(text || '').replace(/\s+/g, ' ');
  if (LEGACY_CLOSURE.test(value)) return false;
  if (RETAIL_SENTENCE.test(value)) return true;
  return HOURS_TIME.test(value) && HOURS_DAY.test(value);
}

function wholesaleHref(doc) {
  const canonical = doc.querySelector('link[rel="canonical"]');
  const href = canonical ? canonical.getAttribute('href') || '' : '';
  if (href.includes('/v2/')) return './wholesale.html';
  return '/v2/wholesale.html';
}

function fillWholesaleContinue(doc, node) {
  node.textContent = '';
  const link = doc.createElement('a');
  link.setAttribute('href', wholesaleHref(doc));
  link.textContent = AFTER_RETAIL_LABEL;
  node.appendChild(link);
}

function hideOpenBadges(doc) {
  doc.querySelectorAll('.hero-badge').forEach((badge) => {
    if (/now open/i.test(badge.textContent || '')) badge.remove();
  });
}

function removeLegacyNotices(doc) {
  Array.from(doc.querySelectorAll('.shop-closure-notice, .shop-closure-banner')).forEach((node) => {
    node.remove();
  });
}

function replaceSeasonalHours(doc) {
  Array.from(doc.querySelectorAll('.shop-hours-notice')).forEach((node) => {
    fillWholesaleContinue(doc, node);
  });
  const nodes = Array.from(doc.querySelectorAll('p, a, h2, h3, li, span, div'));
  nodes.forEach((el) => {
    if (el.closest('.shop-hours-notice, script, style')) return;
    if (!isShopHoursText(el.textContent || '')) return;
    const childHit = Array.from(el.children).some((child) => isShopHoursText(child.textContent || ''));
    if (childHit) return;
    fillWholesaleContinue(doc, el);
  });
}

export function applyShopClosure(doc, date) {
  let day = '';
  try {
    day = denverDay(date);
  } catch (error) {
    return;
  }
  removeLegacyNotices(doc);
  if (day > RETAIL_LAST_DAY) {
    replaceSeasonalHours(doc);
    hideOpenBadges(doc);
    return;
  }
  if (!OPEN_DAY.has(day)) hideOpenBadges(doc);
}
