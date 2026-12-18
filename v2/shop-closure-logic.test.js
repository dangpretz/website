/* eslint-env node */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import applyPickupLinks from './weekday-order.js';
import {
  AFTER_RETAIL_LABEL,
  CHRISTMAS_DAY,
  CHRISTMAS_EVE,
  NEW_YEARS_DAY,
  NEW_YEARS_EVE,
  RETAIL_HOURS_NOTICE,
  RETAIL_LAST_DAY,
  RETAIL_OPEN_DAYS,
  applyShopClosure,
  isChristmasDay,
  isRetailOpenDay,
  isShopHoursText,
  resolveClosureDate,
  retailHoursActive,
} from './shop-closure-logic.js';

function matchesSelector(el, selector) {
  return selector.split(',').some((raw) => {
    const sel = raw.trim();
    if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
    const attr = sel.match(/^([a-z0-9]+)?\[([a-z-]+)="([^"]+)"\]$/i);
    if (attr) {
      if (attr[1] && el.tagName.toLowerCase() !== attr[1].toLowerCase()) return false;
      return el.getAttribute(attr[2]) === attr[3];
    }
    const tagClass = sel.match(/^([a-z0-9]+)\.([a-z0-9_-]+)$/i);
    if (tagClass) {
      return el.tagName.toLowerCase() === tagClass[1].toLowerCase()
        && el.classList.contains(tagClass[2]);
    }
    return el.tagName.toLowerCase() === sel.toLowerCase();
  });
}

function createDoc() {
  function make(tag) {
    const el = {
      tagName: tag.toUpperCase(),
      attributes: {},
      classNames: new Set(),
      childNodes: [],
      parentElement: null,
      ownText: '',
    };
    el.classList = {
      contains(name) { return el.classNames.has(name); },
    };
    Object.defineProperty(el, 'className', {
      get() { return Array.from(el.classNames).join(' '); },
      set(value) {
        el.classNames = new Set(String(value).split(/\s+/).filter(Boolean));
      },
    });
    Object.defineProperty(el, 'textContent', {
      get() {
        return el.ownText + el.childNodes.map((child) => child.textContent).join('');
      },
      set(value) {
        el.ownText = String(value);
        el.childNodes = [];
      },
    });
    Object.defineProperty(el, 'children', {
      get() { return el.childNodes; },
    });
    Object.defineProperty(el, 'nextElementSibling', {
      get() {
        if (!el.parentElement) return null;
        const siblings = el.parentElement.childNodes;
        return siblings[siblings.indexOf(el) + 1] || null;
      },
    });
    el.setAttribute = (name, value) => { el.attributes[name] = String(value); };
    el.getAttribute = (name) => (
      Object.prototype.hasOwnProperty.call(el.attributes, name) ? el.attributes[name] : null
    );
    el.matches = (selector) => matchesSelector(el, selector);
    el.closest = (selector) => {
      let node = el;
      while (node) {
        if (node.matches && node.matches(selector)) return node;
        node = node.parentElement;
      }
      return null;
    };
    function collect(node, selector, found) {
      node.childNodes.forEach((child) => {
        if (child.matches && child.matches(selector)) found.push(child);
        collect(child, selector, found);
      });
    }
    el.querySelectorAll = (selector) => {
      const found = [];
      collect(el, selector, found);
      return found;
    };
    el.querySelector = (selector) => el.querySelectorAll(selector)[0] || null;
    el.appendChild = (child) => {
      child.parentElement = el;
      el.childNodes.push(child);
      return child;
    };
    el.insertAdjacentElement = (position, child) => {
      if (position === 'afterbegin') {
        child.parentElement = el;
        el.childNodes.unshift(child);
        return child;
      }
      if (!el.parentElement) throw new Error('afterend requires a parent');
      const siblings = el.parentElement.childNodes;
      siblings.splice(siblings.indexOf(el) + 1, 0, child);
      child.parentElement = el.parentElement;
      return child;
    };
    el.remove = () => {
      if (!el.parentElement) return;
      const siblings = el.parentElement.childNodes;
      siblings.splice(siblings.indexOf(el), 1);
      el.parentElement = null;
    };
    return el;
  }

  const doc = { createElement: make };
  doc.createTextNode = (text) => {
    const node = make('#text');
    node.textContent = String(text);
    return node;
  };
  const root = make('html');
  const head = make('head');
  const body = make('body');
  root.appendChild(head);
  root.appendChild(body);
  doc.documentElement = root;
  doc.head = head;
  doc.body = body;
  function walk(node, visit) {
    node.childNodes.forEach((child) => {
      visit(child);
      walk(child, visit);
    });
  }
  doc.querySelectorAll = (selector) => {
    const found = [];
    walk(root, (node) => {
      if (node.matches(selector)) found.push(node);
    });
    return found;
  };
  doc.querySelector = (selector) => doc.querySelectorAll(selector)[0] || null;
  return doc;
}

function add(doc, parent, tag, text, className) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  parent.appendChild(el);
  return el;
}

function notices(doc) {
  return doc.querySelectorAll('.shop-closure-notice, .shop-closure-banner');
}

describe('retail hours dates', () => {
  it('keeps the seasonal hours through the last Sunday evening in Salt Lake City', () => {
    assert.equal(retailHoursActive(new Date('2026-12-11T18:00:00.000Z')), true);
    assert.equal(retailHoursActive(new Date('2026-12-28T06:59:00.000Z')), true);
    assert.equal(retailHoursActive(new Date('2026-12-28T07:00:00.000Z')), false);
    assert.equal(isChristmasDay(new Date('2026-12-25T18:00:00.000Z')), true);
    assert.equal(isChristmasDay(new Date('2026-12-26T18:00:00.000Z')), false);
    assert.equal(RETAIL_LAST_DAY, '2026-12-27');
    assert.equal(CHRISTMAS_DAY, '2026-12-25');
    assert.equal(CHRISTMAS_EVE, '2026-12-24');
    assert.equal(NEW_YEARS_EVE, '2026-12-31');
    assert.equal(NEW_YEARS_DAY, '2027-01-01');
  });

  it('opens pickup only on the published retail days', () => {
    const openAt = (iso) => isRetailOpenDay(new Date(iso));
    RETAIL_OPEN_DAYS.forEach((day) => {
      assert.equal(openAt(`${day}T18:00:00.000Z`), true, day);
    });
    assert.deepEqual(RETAIL_OPEN_DAYS, [
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
      '2026-12-26',
      '2026-12-27',
    ]);
    [
      '2026-12-10T18:00:00.000Z',
      '2026-12-14T18:00:00.000Z',
      '2026-12-18T18:00:00.000Z',
      '2026-12-19T18:00:00.000Z',
      '2026-12-20T18:00:00.000Z',
      '2026-12-24T18:00:00.000Z',
      '2026-12-25T18:00:00.000Z',
      '2026-12-28T18:00:00.000Z',
      '2026-12-31T18:00:00.000Z',
      '2027-01-01T18:00:00.000Z',
    ].forEach((iso) => {
      assert.equal(openAt(iso), false, iso);
    });
  });

  it('accepts an explicit clock and ignores a bad one', () => {
    const fallback = new Date('2026-12-28T18:00:00.000Z');
    assert.equal(
      retailHoursActive(resolveClosureDate('2026-12-18T18:00:00.000Z', fallback)),
      true,
    );
    assert.equal(retailHoursActive(resolveClosureDate('not-a-date', fallback)), false);
  });
});

describe('isShopHoursText', () => {
  it('matches the seasonal sentence and older posted hours', () => {
    assert.equal(isShopHoursText(RETAIL_HOURS_NOTICE), true);
    assert.equal(isShopHoursText('Fri–Sun 11am–6pm · Closed Mon–Thu'), true);
    assert.equal(isShopHoursText('Friday–Sunday: 11am–6pm'), true);
    assert.equal(isShopHoursText('Friday - Sunday 11am - 6pm'), true);
    assert.equal(isShopHoursText('Fri–Sun 11am–8pm · Closed Mon–Thu'), true);
    assert.equal(isShopHoursText('Fri & Sat 11am-7pm, Sun 11am-6pm'), true);
    assert.equal(isShopHoursText('Closed Monday–Thursday'), false);
    assert.equal(isShopHoursText(AFTER_RETAIL_LABEL), false);
  });
});

describe('applyShopClosure', () => {
  function homeDoc() {
    const doc = createDoc();
    const canonical = add(doc, doc.head, 'link');
    canonical.setAttribute('rel', 'canonical');
    canonical.setAttribute('href', 'https://www.dangerouspretzel.com/v2/index.html');
    const nav = add(doc, doc.body, 'nav', '', 'site-nav');
    add(doc, doc.body, 'p', '352 W 600 S · Fri–Sun 11am–8pm · Closed Mon–Thu', 'hero-info');
    const footer = add(doc, doc.body, 'div', '', 'site-footer');
    add(doc, footer, 'a', 'Fri–Sun 11am–8pm · Closed Mon–Thu');
    const card = add(doc, doc.body, 'div');
    const copy = add(doc, card, 'p', 'Walk-in is Friday–Sunday 11am–8pm. ');
    add(doc, copy, 'a', 'Post District shop');
    add(doc, doc.body, 'span', 'NOW OPEN', 'hero-badge');
    return { doc, nav };
  }

  it('keeps the seasonal hours on an open weekend and drops the old closure', () => {
    const { doc } = homeDoc();
    const notice = add(doc, doc.body, 'p', RETAIL_HOURS_NOTICE, 'shop-hours-notice');
    add(doc, doc.body, 'p', 'Shop closed Mon Nov 30 – Sun Dec 6. Wholesale orders are still being taken.', 'shop-closure-notice');
    const during = new Date('2026-12-12T18:00:00.000Z');
    applyShopClosure(doc, during);
    assert.equal(notices(doc).length, 0);
    assert.equal(notice.textContent, RETAIL_HOURS_NOTICE);
    assert.equal(doc.querySelector('.hero-badge').textContent, 'NOW OPEN');
    assert.equal(doc.body.textContent.includes('11am–8pm'), true);
  });

  it('hides the open badge on the closed Dec 18-20 weekend and keeps the hours sentence', () => {
    ['2026-12-18T18:00:00.000Z', '2026-12-19T18:00:00.000Z', '2026-12-20T18:00:00.000Z'].forEach((iso) => {
      const { doc } = homeDoc();
      const notice = add(doc, doc.body, 'p', RETAIL_HOURS_NOTICE, 'shop-hours-notice');
      applyShopClosure(doc, new Date(iso));
      assert.equal(doc.querySelector('.hero-badge'), null, iso);
      assert.equal(notice.textContent, RETAIL_HOURS_NOTICE, iso);
    });
  });

  it('hides the open badge on Christmas Eve and Christmas and keeps the hours sentence', () => {
    ['2026-12-24T18:00:00.000Z', '2026-12-25T18:00:00.000Z'].forEach((iso) => {
      const { doc } = homeDoc();
      const notice = add(doc, doc.body, 'p', RETAIL_HOURS_NOTICE, 'shop-hours-notice');
      applyShopClosure(doc, new Date(iso));
      assert.equal(doc.querySelector('.hero-badge'), null, iso);
      assert.equal(notice.textContent, RETAIL_HOURS_NOTICE, iso);
    });
  });

  it('switches to wholesale continue after the last retail day', () => {
    const { doc } = homeDoc();
    const notice = add(doc, doc.body, 'p', RETAIL_HOURS_NOTICE, 'shop-hours-notice');
    applyShopClosure(doc, new Date('2026-12-28T07:00:00.000Z'));
    assert.equal(notices(doc).length, 0);
    assert.equal(doc.querySelector('.hero-badge'), null);
    assert.equal(notice.textContent, AFTER_RETAIL_LABEL);
    const link = notice.children[0];
    assert.equal(link.getAttribute('href'), './wholesale.html');
    assert.equal(doc.body.textContent.includes('11am-8pm through Sun, Dec 27'), false);
    assert.equal(doc.body.textContent.includes('Fri–Sun 11am–8pm'), false);
  });
});

describe('applyPickupLinks', () => {
  function orderDoc() {
    const doc = createDoc();
    const nav = add(doc, doc.body, 'nav', '', 'site-nav');
    const wrap = add(doc, nav, 'div', '', 'nav-wrap');
    const links = add(doc, wrap, 'div', '', 'nav-links');
    const navOrder = add(doc, links, 'a', 'ORDER NOW');
    navOrder.setAttribute('href', 'https://cash.app/order/$dangerouspretzelco/pickup');
    const hero = add(doc, doc.body, 'a', 'Order Online');
    hero.setAttribute('href', 'https://cash.app/order/$dangerouspretzelco/pickup');
    return { doc, navOrder, hero };
  }

  it('leaves the Cash App pickup link on an open day', () => {
    const { doc, hero, navOrder } = orderDoc();
    applyPickupLinks(doc, new Date('2026-12-11T18:00:00.000Z'));
    const pickup = 'https://cash.app/order/$dangerouspretzelco/pickup';
    assert.equal(hero.getAttribute('href'), pickup);
    assert.equal(navOrder.getAttribute('href'), pickup);
    assert.equal(doc.querySelector('.weekday-closed-note'), null);
    assert.equal(doc.querySelector('.weekday-closed-bar'), null);
  });

  it('points order buttons at catering on the closed Dec 18-20 weekend', () => {
    ['2026-12-18T18:00:00.000Z', '2026-12-19T18:00:00.000Z', '2026-12-20T18:00:00.000Z'].forEach((iso) => {
      const page = orderDoc();
      applyPickupLinks(page.doc, new Date(iso));
      assert.equal(page.hero.getAttribute('href'), './catering.html', iso);
      assert.equal(page.navOrder.getAttribute('href'), './catering.html', iso);
      assert.equal(
        page.doc.querySelector('.weekday-closed-note').textContent,
        'Closed this weekend (Fri\u2013Sun, Dec 18\u201320). Order catering here',
        iso,
      );
      assert.equal(
        page.doc.querySelector('.weekday-closed-bar').textContent,
        'Closed this weekend (Fri\u2013Sun, Dec 18\u201320). Order catering here',
        iso,
      );
    });
  });

  it('points order buttons at catering on a closed weekday and Christmas', () => {
    const thursday = orderDoc();
    applyPickupLinks(thursday.doc, new Date('2026-12-10T18:00:00.000Z'));
    assert.equal(thursday.hero.getAttribute('href'), './catering.html');
    assert.equal(thursday.navOrder.getAttribute('href'), './catering.html');
    assert.equal(thursday.navOrder.nextElementSibling, null);
    assert.equal(
      thursday.doc.querySelector('.weekday-closed-note').textContent,
      'Closed Mon\u2013Thu. Order catering here',
    );
    assert.equal(
      thursday.doc.querySelector('.weekday-closed-bar').textContent,
      'Closed Mon\u2013Thu. Order catering here',
    );

    const eve = orderDoc();
    applyPickupLinks(eve.doc, new Date('2026-12-24T18:00:00.000Z'));
    assert.equal(eve.hero.getAttribute('href'), './catering.html');
    assert.equal(
      eve.doc.querySelector('.weekday-closed-note').textContent,
      'Closed Christmas Eve. Order catering here',
    );

    const christmas = orderDoc();
    applyPickupLinks(christmas.doc, new Date('2026-12-25T18:00:00.000Z'));
    assert.equal(christmas.hero.getAttribute('href'), './catering.html');
    assert.equal(
      christmas.doc.querySelector('.weekday-closed-note').textContent,
      'Closed Christmas Day. Order catering here',
    );
    assert.equal(christmas.doc.body.textContent.includes(AFTER_RETAIL_LABEL), false);
  });

  it('reopens pickup on Dec 26 and switches to wholesale after Dec 27', () => {
    const saturday = orderDoc();
    applyPickupLinks(saturday.doc, new Date('2026-12-26T18:00:00.000Z'));
    assert.equal(
      saturday.hero.getAttribute('href'),
      'https://cash.app/order/$dangerouspretzelco/pickup',
    );

    const ended = orderDoc();
    applyPickupLinks(ended.doc, new Date('2026-12-28T18:00:00.000Z'));
    assert.equal(ended.hero.getAttribute('href'), './catering.html');
    const note = ended.doc.querySelector('.weekday-closed-note');
    assert.equal(note.textContent, AFTER_RETAIL_LABEL);
    assert.equal(note.children[0].getAttribute('href'), './wholesale.html');
    assert.equal(ended.doc.querySelector('.weekday-closed-bar').textContent, AFTER_RETAIL_LABEL);
  });
});

describe('published pages', () => {
  function read(name) {
    return readFileSync(new URL(name, import.meta.url), 'utf8');
  }

  function storeNodes(html) {
    const blocks = html.match(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g) || [];
    const nodes = [];
    blocks.forEach((block) => {
      const json = block
        .replace(/^<script type="application\/ld\+json">/, '')
        .replace(/<\/script>$/, '');
      const data = JSON.parse(json);
      const graph = data['@graph'] || [data];
      graph.forEach((node) => {
        if (node.openingHoursSpecification) nodes.push(node);
      });
    });
    return nodes;
  }

  it('limits store hours through Dec 27 and closes Christmas Day', () => {
    ['index.html', 'location.html', 'wholesale.html'].forEach((name) => {
      const nodes = storeNodes(read(name));
      assert.equal(nodes.length, 1, name);
      const [node] = nodes;
      assert.deepEqual(node.openingHoursSpecification, [{
        '@type': 'OpeningHoursSpecification',
        dayOfWeek: ['Saturday', 'Sunday'],
        opens: '11:00',
        closes: '18:00',
        validFrom: '2026-12-26',
        validThrough: '2026-12-27',
      }]);
      assert.deepEqual(node.specialOpeningHoursSpecification, [
        '2026-12-18',
        '2026-12-19',
        '2026-12-20',
        '2026-12-24',
        '2026-12-25',
        '2026-12-31',
        '2027-01-01',
      ].map((day) => ({
        '@type': 'OpeningHoursSpecification',
        opens: '00:00',
        closes: '00:00',
        validFrom: day,
        validThrough: day,
      })));
    });
  });

  it('prints the seasonal hours on the home, location, and faq pages', () => {
    const home = read('index.html');
    const location = read('location.html');
    const faq = read('faq.html');
    const hoursLead = 'Our retail shop is closed this weekend (Fri-Sun, Dec 18-20). Next open days are Sat-Sun, Dec 26-27, 11am-6pm. '
      + 'Closed Christmas Eve (Thu, Dec 24), Christmas Day (Fri, Dec 25), '
      + 'New Year\'s Eve (Thu, Dec 31), and New Year\'s Day (Fri, Jan 1). '
      + 'Our retail shop\'s last day is Sun, Dec 27;';
    [home, location, faq].forEach((html) => {
      assert.equal(html.includes(hoursLead), true);
      assert.equal(html.includes('11am-7pm'), false);
      assert.equal(html.includes('"closes": "19:00"'), false);
      assert.equal(html.includes('Shop closed Mon Nov 30'), false);
      assert.equal(html.includes('Fri–Sun 11am–8pm · Closed Mon–Thu'), false);
    });
    assert.equal(home.includes('shop-hours-banner'), true);
    assert.equal(location.includes('shop-hours-banner'), true);
    assert.equal(faq.includes('Friday–Sunday 11am–8pm. Closed Monday–Thursday.'), false);
    assert.equal(/christkindlmarkt/i.test(home + location + faq), false);
  });

  it('loads the date check on public pages and in the hours prototype', () => {
    assert.equal(read('menu.html').includes('src="./shop-closure.js"'), true);
    assert.equal(read('menu.html').includes('type="module" src="./weekday-order.js"'), true);
    assert.equal(
      read('event-venue-pretzel-catering.html').includes('type="module" src="./weekday-order.js"'),
      true,
    );
    assert.equal(read('menu.html').includes('Shop closed Mon Nov 30'), false);
    const prototype = readFileSync(new URL('../index2.html', import.meta.url), 'utf8');
    assert.equal(prototype.includes('src="/v2/shop-closure.js"'), true);
    assert.equal(
      prototype.includes('Our retail shop is closed this weekend (Fri-Sun, Dec 18-20). Next open days are Sat-Sun, Dec 26-27, 11am-6pm'),
      true,
    );
    assert.equal(prototype.includes('11am-7pm'), false);
    assert.equal(prototype.includes('/v2/wholesale.html'), true);
    assert.equal(prototype.includes('Shop closed Mon Nov 30'), false);
  });

  it('leaves staff tools and in-store signage alone', () => {
    [
      '../scripts/inventory.js',
      '../scripts/staff-access.js',
      '../static/production/index.html',
      '../static/receiving/index.html',
      '../static/delivery-planner/index.html',
    ].forEach((rel) => {
      const text = readFileSync(new URL(rel, import.meta.url), 'utf8');
      assert.equal(text.includes('Shop closed Mon Nov 30'), false, rel);
      assert.equal(text.includes('specialOpeningHoursSpecification'), false, rel);
    });
    const signage = readFileSync(new URL('./signage/menu.html', import.meta.url), 'utf8');
    assert.equal(signage.includes('Shop closed Mon Nov 30'), false);
    assert.equal(
      signage.includes('Closed this weekend (Fri-Sun, Dec 18-20). Next open Sat-Sun, Dec 26-27, 11am-6pm. Last day Sun, Dec 27.'),
      true,
    );
    assert.equal(signage.includes('11am-7pm'), false);
    assert.equal(signage.includes('8pm'), false);
  });

  it('tells text crawlers the same retail hours and wholesale terms', () => {
    const brief = readFileSync(new URL('../llms.txt', import.meta.url), 'utf8');
    const full = readFileSync(new URL('../llms-full.txt', import.meta.url), 'utf8');
    [brief, full].forEach((text) => {
      assert.equal(text.includes(RETAIL_HOURS_NOTICE), true);
      assert.equal(text.includes('11am-7pm'), false);
      assert.equal(text.includes('19:00'), false);
      assert.equal(text.includes('Shop closed Mon Nov 30'), false);
      assert.equal(text.includes('Friday–Sunday 11am–8pm. Closed Monday–Thursday'), false);
      assert.equal(text.includes('7 oz pretzels: 32 per case (8 bags of 4)'), true);
      assert.equal(text.includes('10 oz pretzels: 12 per case'), true);
      assert.equal(text.includes('4-case minimum order'), true);
      assert.equal(text.includes('48-hour lead time'), true);
      assert.equal(text.includes('does not publish case packs'), false);
      assert.equal(/11am-8pm|11am–8pm/i.test(text), false);
    });
  });

  it('does not leave an 8pm shop close on public pages', () => {
    ['index.html', 'location.html', 'faq.html', 'wholesale.html', 'menu.html'].forEach((name) => {
      const html = read(name);
      assert.equal(/11am-8pm|11am–8pm|11am&ndash;8pm/i.test(html), false, name);
      assert.equal(html.includes('11am-7pm'), false, name);
      assert.equal(html.includes('"closes": "19:00"'), false, name);
      assert.equal(html.includes('"closes": "20:00"'), false, name);
    });
  });
});
