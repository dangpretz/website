/* Temporary retail closure for the Post District shop.
   Standing Fri–Sun hours stay listed. The visible notice is shown on the
   Salt Lake City calendar from 2026-11-30 through 2026-12-06 and removed
   after that day. Wholesale is still open during the closure. */

export const SHOP_CLOSURE_NOTICE = 'Shop closed Mon Nov 30 \u2013 Sun Dec 6. '
  + 'Wholesale orders are still being taken.';

export const SHOP_CLOSURE_DAYS = [
  '2026-11-30',
  '2026-12-01',
  '2026-12-02',
  '2026-12-03',
  '2026-12-04',
  '2026-12-05',
  '2026-12-06',
];

const HOURS_TIME = /11\s*am\s*[–—-]\s*8\s*pm/i;
const HOURS_DAY = /fri|mon|sun/i;

export function denverDay(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Denver',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function shopClosureActive(date) {
  const day = denverDay(date);
  const first = SHOP_CLOSURE_DAYS[0];
  const last = SHOP_CLOSURE_DAYS[SHOP_CLOSURE_DAYS.length - 1];
  return day >= first && day <= last;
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
  return HOURS_TIME.test(value) && HOURS_DAY.test(value);
}

function noticeElement(doc) {
  const note = doc.createElement('p');
  note.className = 'shop-closure-notice';
  note.textContent = SHOP_CLOSURE_NOTICE;
  return note;
}

function pageKind(doc) {
  const canonical = doc.querySelector('link[rel="canonical"]');
  const href = canonical ? canonical.getAttribute('href') || '' : '';
  if (href.endsWith('/v2/index.html')) return 'home';
  if (href.endsWith('/v2/location.html')) return 'location';
  return '';
}

function ensureBanner(doc) {
  if (doc.querySelector('.shop-closure-banner')) return;
  const kind = pageKind(doc);
  if (kind !== 'home' && kind !== 'location') return;
  const banner = doc.createElement('p');
  banner.className = 'shop-closure-banner';
  banner.setAttribute('role', 'status');
  banner.textContent = SHOP_CLOSURE_NOTICE;
  const nav = doc.querySelector('nav.site-nav');
  if (nav) nav.insertAdjacentElement('afterend', banner);
  else if (doc.body) doc.body.insertAdjacentElement('afterbegin', banner);
}

function ensureHoursNotices(doc) {
  const nodes = Array.from(doc.querySelectorAll('p, a, h2, h3, li, span, div'));
  nodes.forEach((el) => {
    if (el.closest('.shop-closure-notice, .shop-closure-banner, script, style')) return;
    if (!isShopHoursText(el.textContent || '')) return;
    const childHit = Array.from(el.children).some((child) => isShopHoursText(child.textContent || ''));
    if (childHit) return;
    const next = el.nextElementSibling;
    if (next && next.classList.contains('shop-closure-notice')) return;
    el.insertAdjacentElement('afterend', noticeElement(doc));
  });
}

function hideOpenBadges(doc) {
  doc.querySelectorAll('.hero-badge').forEach((badge) => {
    if (/now open/i.test(badge.textContent || '')) badge.remove();
  });
}

export function applyShopClosure(doc, date) {
  let active = false;
  try {
    active = shopClosureActive(date);
  } catch (error) {
    // Leave any static notice in place if the clock cannot be read.
    return;
  }
  if (!active) {
    Array.from(doc.querySelectorAll('.shop-closure-notice, .shop-closure-banner')).forEach((node) => {
      node.remove();
    });
    return;
  }
  ensureBanner(doc);
  ensureHoursNotices(doc);
  hideOpenBadges(doc);
}
