/* eslint-env node */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  SHOP_CLOSURE_DAYS,
  SHOP_CLOSURE_NOTICE,
  applyShopClosure,
  isShopHoursText,
  resolveClosureDate,
  shopClosureActive,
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

describe('shop closure dates', () => {
  it('uses the Salt Lake City calendar, including the last evening', () => {
    assert.equal(shopClosureActive(new Date('2026-11-30T06:59:00.000Z')), false);
    assert.equal(shopClosureActive(new Date('2026-11-30T07:00:00.000Z')), true);
    assert.equal(shopClosureActive(new Date('2026-12-07T06:59:00.000Z')), true);
    assert.equal(shopClosureActive(new Date('2026-12-07T07:00:00.000Z')), false);
  });

  it('accepts an explicit clock and ignores a bad one', () => {
    const fallback = new Date('2026-12-07T18:00:00.000Z');
    assert.equal(
      shopClosureActive(resolveClosureDate('2026-12-04T18:00:00.000Z', fallback)),
      true,
    );
    assert.equal(shopClosureActive(resolveClosureDate('not-a-date', fallback)), false);
  });
});

describe('isShopHoursText', () => {
  it('matches posted hours and ignores the closure sentence', () => {
    assert.equal(isShopHoursText('Fri–Sun 11am–8pm · Closed Mon–Thu'), true);
    assert.equal(isShopHoursText('Friday–Sunday: 11am–8pm'), true);
    assert.equal(isShopHoursText('Friday - Sunday 11am - 8pm'), true);
    assert.equal(isShopHoursText(SHOP_CLOSURE_NOTICE), false);
    assert.equal(isShopHoursText('Closed Monday–Thursday'), false);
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

  it('places the notice beside hours and under the nav during the week', () => {
    const { doc, nav } = homeDoc();
    const during = new Date('2026-12-04T18:00:00.000Z');
    applyShopClosure(doc, during);
    applyShopClosure(doc, during);
    const banner = nav.nextElementSibling;
    assert.equal(banner.className, 'shop-closure-banner');
    assert.equal(banner.getAttribute('role'), 'status');
    assert.equal(banner.textContent, SHOP_CLOSURE_NOTICE);
    const notes = doc.querySelectorAll('.shop-closure-notice');
    assert.equal(notes.length, 3);
    assert.equal(doc.querySelector('.hero-badge'), null);
    assert.equal(doc.body.textContent.includes('Fri–Sun 11am–8pm'), true);
  });

  it('removes the notice after Dec 6 and before Nov 30', () => {
    const { doc } = homeDoc();
    add(doc, doc.body, 'p', SHOP_CLOSURE_NOTICE, 'shop-closure-notice');
    applyShopClosure(doc, new Date('2026-12-07T07:00:00.000Z'));
    assert.equal(notices(doc).length, 0);
    assert.equal(doc.querySelector('.hero-badge').textContent, 'NOW OPEN');
    applyShopClosure(doc, new Date('2026-11-30T06:59:00.000Z'));
    assert.equal(notices(doc).length, 0);
  });

  it('does not banner pages that are not home or location', () => {
    const doc = createDoc();
    add(doc, doc.body, 'p', 'Friday–Sunday 11am–8pm. Closed Monday–Thursday.');
    applyShopClosure(doc, new Date('2026-12-01T18:00:00.000Z'));
    assert.equal(doc.querySelector('.shop-closure-banner'), null);
    assert.equal(doc.querySelectorAll('.shop-closure-notice').length, 1);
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

  it('marks each closure day in store JSON-LD and keeps standing hours', () => {
    ['index.html', 'location.html', 'wholesale.html'].forEach((name) => {
      const nodes = storeNodes(read(name));
      assert.equal(nodes.length, 1, name);
      const [node] = nodes;
      assert.deepEqual(node.openingHoursSpecification, [{
        '@type': 'OpeningHoursSpecification',
        dayOfWeek: ['Friday', 'Saturday', 'Sunday'],
        opens: '11:00',
        closes: '20:00',
      }]);
      assert.deepEqual(
        node.specialOpeningHoursSpecification.map((entry) => entry.validFrom),
        SHOP_CLOSURE_DAYS,
      );
      node.specialOpeningHoursSpecification.forEach((entry, index) => {
        assert.deepEqual(entry, {
          '@type': 'OpeningHoursSpecification',
          opens: '00:00',
          closes: '00:00',
          validFrom: SHOP_CLOSURE_DAYS[index],
          validThrough: SHOP_CLOSURE_DAYS[index],
        });
      });
    });
  });

  it('prints the closure next to hours on the home, location, and faq pages', () => {
    const home = read('index.html');
    const location = read('location.html');
    const faq = read('faq.html');
    assert.equal(home.split(SHOP_CLOSURE_NOTICE).length - 1, 3);
    assert.equal(location.split(SHOP_CLOSURE_NOTICE).length - 1, 6);
    assert.equal(faq.split(SHOP_CLOSURE_NOTICE).length - 1, 2);
    assert.equal(home.includes('class="shop-closure-banner"'), true);
    assert.equal(location.includes('class="shop-closure-banner"'), true);
    assert.equal(home.includes('Fri–Sun 11am–8pm · Closed Mon–Thu'), true);
    assert.equal(location.includes('Friday–Sunday: 11am–8pm'), true);
    assert.equal(faq.includes('Friday–Sunday 11am–8pm. Closed Monday–Thursday.'), true);
    assert.equal(/christkindlmarkt/i.test(home + location + faq), false);
  });

  it('loads the date check on public pages and in the hours prototype', () => {
    assert.equal(read('menu.html').includes('src="./shop-closure.js"'), true);
    assert.equal(read('menu.html').split(SHOP_CLOSURE_NOTICE).length - 1, 1);
    const prototype = readFileSync(new URL('../index2.html', import.meta.url), 'utf8');
    assert.equal(prototype.includes('src="/v2/shop-closure.js"'), true);
    assert.equal(prototype.includes(SHOP_CLOSURE_NOTICE), true);
    assert.equal(prototype.includes('Friday–Sunday 11am–8pm'), true);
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
    assert.equal(signage.includes('11am'), true);
  });

  it('tells text crawlers about the same closure', () => {
    const brief = readFileSync(new URL('../llms.txt', import.meta.url), 'utf8');
    const full = readFileSync(new URL('../llms-full.txt', import.meta.url), 'utf8');
    assert.equal(brief.includes(SHOP_CLOSURE_NOTICE), false);
    assert.equal(full.includes(SHOP_CLOSURE_NOTICE), false);
    assert.equal(brief.includes('Friday–Sunday 11am–8pm'), true);
    assert.equal(full.includes('Friday–Sunday 11am–8pm'), true);
  });
});
