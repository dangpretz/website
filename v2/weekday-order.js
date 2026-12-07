/* Mon–Thu (America/Denver) the shop counter is closed and the Square
   pickup menu stays off. Point ORDER NOW / Order Online at catering.
   Open Fri–Sun through Dec 27 leave those links alone, except Christmas
   Day (Fri Dec 25), which is closed. After Sun Dec 27 retail is closed
   and the note is only that wholesale orders continue. Do not add an
   online-ordering link. */
(function weekdayOrder() {
  const CATERING = './catering.html';
  const WHOLESALE = './wholesale.html';
  const RETAIL_LAST_DAY = '2026-12-27';
  const CHRISTMAS_DAY = '2026-12-25';
  const CLOSED = {
    Mon: true,
    Tue: true,
    Wed: true,
    Thu: true,
  };

  function denverNow() {
    // Test hook: set before this script runs. Not a public page parameter.
    // eslint-disable-next-line no-underscore-dangle
    const override = window.__DPC_NOW;
    if (typeof override === 'string' && override) {
      const parsed = new Date(override);
      if (!Number.isNaN(parsed.getTime())) return parsed;
    }
    return new Date();
  }

  function denverDay(date) {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Denver',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  }

  function cateringLink() {
    const anchor = document.createElement('a');
    anchor.href = CATERING;
    anchor.textContent = 'Order catering here';
    return anchor;
  }

  function wholesaleLink() {
    const anchor = document.createElement('a');
    anchor.href = WHOLESALE;
    anchor.textContent = 'Wholesale orders continue.';
    return anchor;
  }

  function note(ended) {
    const paragraph = document.createElement('p');
    paragraph.className = 'weekday-closed-note';
    if (ended) {
      paragraph.appendChild(wholesaleLink());
      return paragraph;
    }
    paragraph.appendChild(document.createTextNode('Closed Mon\u2013Thu. '));
    paragraph.appendChild(cateringLink());
    return paragraph;
  }

  const now = denverNow();
  let weekday = '';
  let day = '';
  try {
    weekday = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Denver',
      weekday: 'short',
    }).format(now);
    day = denverDay(now);
  } catch (error) {
    return;
  }
  const retailEnded = day > RETAIL_LAST_DAY || day === CHRISTMAS_DAY;
  if (!retailEnded && !CLOSED[weekday]) return;

  document.querySelectorAll('a[href*="cash.app/order/"]').forEach((link) => {
    link.href = CATERING;
    const next = link.nextElementSibling;
    const alreadyNoted = next && next.classList.contains('weekday-closed-note');
    if (!link.closest('.nav-links') && !alreadyNoted) {
      link.insertAdjacentElement('afterend', note(retailEnded));
    }
  });

  const nav = document.querySelector('.site-nav');
  if (nav && !nav.querySelector('.weekday-closed-bar')) {
    const bar = document.createElement('p');
    bar.className = 'weekday-closed-bar';
    if (retailEnded) {
      bar.appendChild(wholesaleLink());
    } else {
      bar.appendChild(document.createTextNode('Closed Mon\u2013Thu. '));
      bar.appendChild(cateringLink());
    }
    const wrap = nav.querySelector('.nav-wrap');
    if (wrap) wrap.insertAdjacentElement('afterend', bar);
    else nav.appendChild(bar);
  }
}());
