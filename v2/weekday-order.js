/* Pickup ordering (America/Denver) uses the existing Cash App links.
   Those links stay on the open retail days (Dec 11–13 and Dec 26–27).
   The shop is closed Fri–Sun, Dec 18–20. Every other day through Dec 27
   points ORDER NOW / Order Online at catering. After Sun Dec 27 the note
   is only that wholesale orders continue. Cash App still decides whether
   the menu accepts an order. Do not add a new online-ordering link. */
import {
  CHRISTMAS_DAY,
  CHRISTMAS_EVE,
  RETAIL_LAST_DAY,
  denverDay,
  isRetailOpenDay,
} from './shop-closure-logic.js';

const CATERING = './catering.html';
const WHOLESALE = './wholesale.html';

function currentDate() {
  // Test hook: set before this script runs. Not a public page parameter.
  // eslint-disable-next-line no-underscore-dangle
  const override = typeof window !== 'undefined' ? window.__DPC_NOW : '';
  if (typeof override === 'string' && override) {
    const parsed = new Date(override);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}

const CLOSED_THIS_WEEKEND = new Set(['2026-12-18', '2026-12-19', '2026-12-20']);

function closedLabel(day) {
  if (day === CHRISTMAS_EVE) return 'Closed Christmas Eve. ';
  if (day === CHRISTMAS_DAY) return 'Closed Christmas Day. ';
  if (CLOSED_THIS_WEEKEND.has(day)) return 'Closed this weekend (Fri\u2013Sun, Dec 18\u201320). ';
  return 'Closed Mon\u2013Thu. ';
}

function cateringLink(doc) {
  const anchor = doc.createElement('a');
  anchor.setAttribute('href', CATERING);
  anchor.textContent = 'Order catering here';
  return anchor;
}

function wholesaleLink(doc) {
  const anchor = doc.createElement('a');
  anchor.setAttribute('href', WHOLESALE);
  anchor.textContent = 'Wholesale orders continue.';
  return anchor;
}

function note(doc, day, ended) {
  const paragraph = doc.createElement('p');
  paragraph.className = 'weekday-closed-note';
  if (ended) {
    paragraph.appendChild(wholesaleLink(doc));
    return paragraph;
  }
  paragraph.appendChild(doc.createTextNode(closedLabel(day)));
  paragraph.appendChild(cateringLink(doc));
  return paragraph;
}

export default function applyPickupLinks(doc, date) {
  let day = '';
  try {
    day = denverDay(date);
  } catch (error) {
    return;
  }
  if (isRetailOpenDay(date)) return;

  const retailEnded = day > RETAIL_LAST_DAY;
  // The weekend closure is already in the static hours banner. Injecting a
  // nav bar and button notes after load shifts the hero and fails the
  // performance check. Pickup links still move to catering.
  const bannerAlreadySays = CLOSED_THIS_WEEKEND.has(day);
  Array.from(doc.querySelectorAll('a')).forEach((link) => {
    const href = link.getAttribute('href') || '';
    if (!href.includes('cash.app/order/')) return;
    link.setAttribute('href', CATERING);
    const next = link.nextElementSibling;
    const alreadyNoted = next && next.classList && next.classList.contains('weekday-closed-note');
    if (!bannerAlreadySays && !link.closest('.nav-links') && !alreadyNoted) {
      link.insertAdjacentElement('afterend', note(doc, day, retailEnded));
    }
  });

  const nav = doc.querySelector('.site-nav');
  if (!bannerAlreadySays && nav && !nav.querySelector('.weekday-closed-bar')) {
    const bar = doc.createElement('p');
    bar.className = 'weekday-closed-bar';
    if (retailEnded) {
      bar.appendChild(wholesaleLink(doc));
    } else {
      bar.appendChild(doc.createTextNode(closedLabel(day)));
      bar.appendChild(cateringLink(doc));
    }
    const wrap = nav.querySelector('.nav-wrap');
    if (wrap) wrap.insertAdjacentElement('afterend', bar);
    else nav.appendChild(bar);
  }
}

if (typeof document !== 'undefined') {
  applyPickupLinks(document, currentDate());
}
