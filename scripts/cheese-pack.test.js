/* eslint-env node */
/* eslint-disable import/no-relative-packages */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  afterEach, beforeEach, describe, it, mock,
} from 'node:test';
import worker from '../worker/src/index.js';
import { CHEESE_KEY, scheduleDip } from './inventory.js';
import {
  cheeseDipLabel,
  cheesePackTotals,
  formatCheeseCustomerPackLine,
  formatCheeseOrderLine,
  formatCheesePackSummary,
  formatCheesePackWeekSuffix,
  mergeCheeseCovers,
} from './cheese-pack.js';

const emptyReport = { effective: { coldFerment: {}, frozen: {}, onHand: {} } };

function order(id, date, customer, items, status = 'scheduled') {
  return {
    deliveryId: id,
    date,
    customer,
    status,
    lineItems: JSON.stringify(items),
  };
}

function plan(deliveries, extra = {}) {
  return scheduleDip({
    dipSku: CHEESE_KEY,
    deliveries,
    inventoryReport: emptyReport,
    fohDailyAvg: 0,
    today: '2026-12-04',
    skuAliases: {},
    lookaheadDays: 14,
    ...extra,
  });
}

function coversOn(sched, date) {
  return mergeCheeseCovers(sched.batches.filter((b) => b.date === date));
}

describe('scheduleDip keeps cups and bulk bags beside servings qty', () => {
  it('records 3oz cups on the cover and leaves qty as servings', () => {
    const sched = plan([
      order('cups', '2026-12-06', 'CKM', [{ sku: '3oz cheese dip', quantity: 40 }]),
    ]);
    const cover = sched.batches[0].covers[0];
    assert.equal(cover.qty, 40);
    assert.equal(cover.cups, 40);
    assert.equal(cover.bulkBags, 0);
    sched.batches.forEach((b) => assert.equal(b.units % 150, 0));
  });

  it('records bulk bags separately from the 25-serving qty total', () => {
    const sched = plan([
      order('alta', '2026-12-09', "Gold Miner's Daughter", [
        { sku: 'bulk dangerous dip (25 srv)', quantity: 24 },
      ]),
    ]);
    const cover = sched.batches.flatMap((b) => b.covers)[0];
    assert.equal(cover.qty, 600);
    assert.equal(cover.cups, 0);
    assert.equal(cover.bulkBags, 24);
    assert.equal(sched.batches.reduce((s, b) => s + b.units, 0), 600);
    assert.equal(sched.batches.length, 4);
  });

  it('keeps both SKUs on one order as cups and bulk bags', () => {
    const sched = plan([
      order('both', '2026-12-06', 'Cafe', [
        { sku: '3oz cheese dip', quantity: 40 },
        { sku: 'bulk dangerous dip (25 srv)', quantity: 3 },
      ]),
    ]);
    const cover = sched.batches[0].covers[0];
    assert.equal(cover.qty, 115);
    assert.equal(cover.cups, 40);
    assert.equal(cover.bulkBags, 3);
  });

  it('does not rewrite pack fields when leftover cups are on hand', () => {
    const sched = plan([
      order('alta', '2026-12-09', "Gold Miner's Daughter", [
        { sku: 'bulk dangerous dip (25 srv)', quantity: 24 },
      ]),
      order('ckm', '2026-12-06', 'CKM', [{ sku: '3oz cheese dip', quantity: 40 }]),
    ], {
      inventoryReport: {
        effective: { coldFerment: {}, frozen: {}, onHand: { [CHEESE_KEY]: 40 } },
      },
    });
    const covers = sched.batches.flatMap((b) => b.covers);
    const alta = covers.find((c) => c.deliveryId === 'alta');
    const ckm = covers.find((c) => c.deliveryId === 'ckm');
    assert.equal(alta.bulkBags, 24);
    assert.equal(alta.cups, 0);
    assert.equal(alta.qty, 600);
    if (ckm) {
      assert.equal(ckm.cups, 40);
      assert.equal(ckm.bulkBags, 0);
    }
    sched.demandByDate.forEach((day) => {
      (day.covers || []).forEach((c) => {
        assert.equal(typeof c.cups, 'number');
        assert.equal(typeof c.bulkBags, 'number');
      });
    });
  });
});

describe('mixed-day and shared-batch pack aggregation', () => {
  it('adds cups and bulk bags across customers on the same make day', () => {
    const sched = plan([
      order('alta', '2026-12-06', "Gold Miner's Daughter", [
        { sku: 'bulk dangerous dip (25 srv)', quantity: 24 },
      ]),
      order('ckm', '2026-12-06', 'CKM', [{ sku: '3oz cheese dip', quantity: 40 }]),
    ]);
    const makeDate = sched.batches[0].date;
    const covers = coversOn(sched, makeDate);
    assert.deepEqual(cheesePackTotals(covers), { cups: 40, bulkBags: 24 });
    assert.equal(covers.length, 2);
  });

  it('shares one 150-serving batch across 3 bulk bags and 75 cups', () => {
    const sched = plan([
      order('bags', '2026-12-06', 'Alta', [
        { sku: 'bulk dangerous dip (25 srv)', quantity: 3 },
      ]),
      order('cups', '2026-12-06', 'CKM', [{ sku: '3oz cheese dip', quantity: 75 }]),
    ]);
    assert.equal(sched.batches.length, 1);
    assert.equal(sched.batches[0].units, 150);
    assert.deepEqual(cheesePackTotals(sched.batches[0].covers), { cups: 75, bulkBags: 3 });
  });
});

describe('EN and ES cheese pack labels', () => {
  const bulk = {
    customer: "Gold Miner's Daughter",
    qty: 600,
    cups: 0,
    bulkBags: 24,
    deliveryDate: '2026-12-09',
  };
  const cups = {
    customer: 'CKM',
    qty: 40,
    cups: 40,
    bulkBags: 0,
    deliveryDate: '2026-12-06',
  };
  const mixed = {
    customer: 'Cafe',
    qty: 115,
    cups: 40,
    bulkBags: 3,
    deliveryDate: '2026-12-06',
  };

  it('formats the PACK / EMPACAR summary for mixed, bags-only, and cups-only days', () => {
    assert.equal(
      formatCheesePackSummary({ cups: 40, bulkBags: 24 }, 'en'),
      'PACK: 24 bulk bags (25-srv) · 40 × 3oz cups',
    );
    assert.equal(
      formatCheesePackSummary({ cups: 40, bulkBags: 24 }, 'es'),
      'EMPACAR: 24 bolsas grandes (25 porc.) · 40 vasos de 3 oz',
    );
    assert.equal(
      formatCheesePackSummary({ cups: 0, bulkBags: 24 }, 'en'),
      'PACK: 24 bulk bags (25-srv)',
    );
    assert.equal(
      formatCheesePackSummary({ cups: 40, bulkBags: 0 }, 'es'),
      'EMPACAR: 40 vasos de 3 oz',
    );
  });

  it('formats customer pack sub-lines and order rows in EN and ES', () => {
    assert.equal(formatCheeseCustomerPackLine(bulk, 'en'), "Gold Miner's Daughter: 24 bulk bags");
    assert.equal(formatCheeseCustomerPackLine(bulk, 'es'), "Gold Miner's Daughter: 24 bolsas grandes");
    assert.equal(
      formatCheeseOrderLine(bulk, 'en'),
      "Gold Miner's Daughter: 24 bulk bags (600 srv) for 2026-12-09",
    );
    assert.equal(
      formatCheeseOrderLine(bulk, 'es'),
      "Gold Miner's Daughter: 24 bolsas grandes (600 porc.) para 2026-12-09",
    );
    assert.equal(formatCheeseOrderLine(cups, 'en'), 'CKM: 40 × 3oz cups for 2026-12-06');
    assert.equal(formatCheeseOrderLine(cups, 'es'), 'CKM: 40 vasos de 3 oz para 2026-12-06');
    assert.equal(
      formatCheeseOrderLine(mixed, 'en'),
      'Cafe: 3 bulk bags (75 srv) · 40 × 3oz cups for 2026-12-06',
    );
    assert.equal(
      formatCheeseOrderLine(mixed, 'es'),
      'Cafe: 3 bolsas grandes (75 porc.) · 40 vasos de 3 oz para 2026-12-06',
    );
  });

  it('formats compact week-list pack totals and the Spanish cheese headline label', () => {
    assert.equal(formatCheesePackWeekSuffix({ cups: 40, bulkBags: 24 }, 'en'), ' → 24 bags + 40 cups');
    assert.equal(formatCheesePackWeekSuffix({ cups: 40, bulkBags: 24 }, 'es'), ' → 24 bolsas + 40 vasos');
    assert.equal(cheeseDipLabel('es'), 'salsa de queso');
    assert.equal(cheeseDipLabel('en'), 'cheese dip');
  });

  it('wires PACK / EMPACAR into the production page and localizes the cheese headline', () => {
    const html = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');
    assert.match(html, /from '\.\.\/\.\.\/scripts\/cheese-pack\.js/);
    assert.match(html, /renderCheesePackBar/);
    assert.match(html, /PACK:|cheesePackPills/);
    assert.match(html, /cheeseDipLabel\(appLang\)/);
    assert.match(html, /formatCheeseOrderLine\(c, appLang\)/);
    assert.match(html, /formatCheesePackWeekSuffix/);
    assert.match(html, /class="pack-pill pack-pill-bulk"/);
    assert.match(html, /class="pack-pill pack-pill-cups"/);
  });
});

describe('calendar feed uses explicit cheese pack wording', () => {
  const realFetch = global.fetch;

  function unfold(ics) {
    return ics.replace(/\r\n[ \t]/g, '');
  }

  async function feed(deliveries) {
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('squareup.com')) {
        return new Response(JSON.stringify({ orders: [] }), { status: 200 });
      }
      const rows = u.includes('/dangpretz/delivery-planner')
        ? deliveries.map((d) => ({ action: 'update', type: 'delivery', ...d })) : [];
      return new Response(JSON.stringify(rows), { status: 200 });
    };
    const res = await worker.fetch(new Request('https://x.test/foh-cal.ics'), {
      SQUARE_ACCESS_TOKEN: 'test-token-not-real',
    });
    assert.equal(res.status, 200);
    return res.text();
  }

  beforeEach(() => {
    mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-04T19:00:00Z') });
  });
  afterEach(() => {
    mock.timers.reset();
    global.fetch = realFetch;
  });

  it('names bulk bags and 3oz cups in the cheese event description', async () => {
    const ics = unfold(await feed([
      {
        deliveryId: 'alta',
        customer: "Gold Miner's Daughter",
        date: '2026-12-09',
        lineItems: JSON.stringify([{ sku: 'bulk dangerous dip (25 srv)', quantity: 24 }]),
      },
      {
        deliveryId: 'ckm',
        customer: 'CKM',
        date: '2026-12-06',
        lineItems: JSON.stringify([{ sku: '3oz cheese dip', quantity: 40 }]),
      },
    ]));
    assert.match(ics, /Gold Miner's Daughter: 24 bulk bags \(600 srv\) for 2026-12-09/);
    assert.match(ics, /CKM: 40 × 3oz cups for 2026-12-06/);
    assert.doesNotMatch(ics, /\(600 for /);
    assert.doesNotMatch(ics, /\(40 for /);
  });
});
