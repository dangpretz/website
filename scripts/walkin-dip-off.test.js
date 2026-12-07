/* eslint-env node */
/* eslint-disable import/no-relative-packages */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  afterEach, beforeEach, describe, it, mock,
} from 'node:test';
import worker from '../worker/src/index.js';
import {
  CHEESE_KEY, DIP_CONFIG, WALK_IN_DIP_DEMAND_ENABLED, dipIsOrderDriven,
  hideCheeseWalkInMetrics, hideOrderDrivenDipCard, scheduleDip,
  unmappedDipSkus,
} from './inventory.js';

const emptyReport = { effective: { coldFerment: {}, frozen: {}, onHand: {} } };
const RANCH = 'hot ranch dip';
const MUSTARD = 'house mustard dip';
const SWEET = 'sweet cream dip';

function order(id, date, customer, items, status = 'scheduled') {
  return {
    deliveryId: id,
    date,
    customer,
    status,
    lineItems: JSON.stringify(items),
  };
}

function lineItem(sku, quantity) {
  return JSON.stringify([{ sku, quantity }]);
}

function plan(dipSku, deliveries, extra = {}) {
  return scheduleDip({
    dipSku,
    deliveries,
    inventoryReport: emptyReport,
    fohDailyAvg: 20,
    today: '2026-12-04',
    skuAliases: {},
    lookaheadDays: 30,
    ...extra,
  });
}

describe('walk-in dip demand is off', () => {
  it('ships with the flag false', () => {
    assert.equal(WALK_IN_DIP_DEMAND_ENABLED, false);
  });

  it('adds 0 walk-in demand and no batches for every dip, however high the Square average', () => {
    Object.keys(DIP_CONFIG).forEach((sku) => {
      const sched = plan(sku, [], { fohDailyAvg: 50 });
      assert.deepEqual(sched.batches, [], sku);
      assert.ok(sched.demandByDate.every((d) => d.foh === 0 && d.total === 0), sku);
    });
  });

  it('keeps the walk-in code path so it can be turned back on', () => {
    const sched = plan(MUSTARD, [], { fohDailyAvg: 20, walkInEnabled: true });
    assert.ok(sched.batches.length > 0);
    assert.ok(sched.demandByDate.every((d) => d.foh === 20));
  });
});

describe('cheese stocked card hides the inflated Square average', () => {
  it('hides FOH/DAY and RUNWAY for cheese while walk-in demand is off', () => {
    assert.equal(hideCheeseWalkInMetrics(CHEESE_KEY), true);
    [RANCH, MUSTARD, SWEET].forEach((sku) => {
      assert.equal(hideCheeseWalkInMetrics(sku), false, sku);
    });
  });

  it('the stocked card omits those figures unless the helper says to show them', () => {
    const html = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');
    assert.match(html, /hideCheeseWalkInMetrics/);
    assert.match(html, /if \(!hideCheeseWalkInMetrics\(dipSku\)\) \{[\s\S]*FOH \/ DAY[\s\S]*RUNWAY/);
  });
});

describe('hot ranch, house mustard and sweet cream are order-driven', () => {
  it('stay in DIP_CONFIG and are flagged order-driven', () => {
    [RANCH, MUSTARD, SWEET].forEach((sku) => {
      assert.ok(DIP_CONFIG[sku], sku);
      assert.equal(dipIsOrderDriven(sku), true, sku);
    });
    assert.equal(dipIsOrderDriven(CHEESE_KEY), false);
  });

  it('make a batch only for a real order, the day before it ships', () => {
    const orders = [
      order('m1', '2026-12-11', 'Cafe Wholesale', [{ sku: MUSTARD, quantity: 40 }]),
      order('r1', '2026-12-18', 'Bar Wholesale', [{ sku: RANCH, quantity: 10 }]),
    ];
    const mustard = plan(MUSTARD, orders);
    assert.deepEqual(mustard.batches.map((b) => b.date), ['2026-12-10']);
    assert.equal(mustard.batches[0].covers[0].customer, 'Cafe Wholesale');
    const ranch = plan(RANCH, orders);
    assert.deepEqual(ranch.batches.map((b) => b.date), ['2026-12-17']);
    assert.deepEqual(plan(SWEET, orders).batches, []);
  });

  it('hides the card only when nothing is on hand', () => {
    [RANCH, MUSTARD, SWEET].forEach((sku) => {
      assert.equal(hideOrderDrivenDipCard(sku, 0), true, sku);
      assert.equal(hideOrderDrivenDipCard(sku, 0.5), false, sku);
      assert.equal(hideOrderDrivenDipCard(sku, 8), false, sku);
    });
    assert.equal(hideOrderDrivenDipCard(CHEESE_KEY, 0), false);
  });

  it('keeps a stocked card for leftover cups and drops it when the count is zero', () => {
    const html = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');
    assert.match(html, /hideOrderDrivenDipCard\(dipSku, onHand\) && !sched\.batches\.length && !planSched\.batches\.length/);
    assert.match(html, /data-onhand-edit/);
  });

  it('cancelled and delivered orders do not make a batch', () => {
    const orders = [
      order('c1', '2026-12-11', 'Cafe', [{ sku: MUSTARD, quantity: 40 }], 'cancelled'),
      order('d1', '2026-12-11', 'Cafe', [{ sku: MUSTARD, quantity: 40 }], 'delivered'),
    ];
    assert.deepEqual(plan(MUSTARD, orders).batches, []);
  });
});

describe('dips missing from DIP_CONFIG are not dropped silently', () => {
  it('lists the SKU for the Dips banner and warns in the console', () => {
    const orders = [order('g1', '2026-12-08', 'Cafe', [{ sku: 'ghost pepper dip', quantity: 5 }])];
    assert.deepEqual(unmappedDipSkus(orders, {}, '2026-12-04'), ['ghost pepper dip']);
    const warn = mock.method(console, 'warn', () => {});
    try {
      plan(CHEESE_KEY, orders);
      assert.ok(warn.mock.calls.some((c) => String(c.arguments[0]).includes('ghost pepper dip')));
    } finally {
      warn.mock.restore();
    }
  });

  it('does not flag configured, bulk cheese or discontinued dips as unmapped', () => {
    const orders = [order('k1', '2026-12-08', 'Cafe', [
      { sku: MUSTARD, quantity: 1 },
      { sku: RANCH, quantity: 1 },
      { sku: 'bulk dangerous dip (25 srv)', quantity: 1 },
      { sku: 'honey mustard dip', quantity: 1 },
    ])];
    assert.deepEqual(unmappedDipSkus(orders, {}, '2026-12-04'), []);
  });

  it('the page still renders the warning banner in the dips section', () => {
    const html = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');
    assert.match(html, /const unknown = unmappedDipSkus\(allDeliveries/);
    assert.match(html, /\$\{dipAuditNotes\(dateStr\)\}\s*\n\s*\$\{dipsHtml\}/);
  });
});

describe('history stays readable', () => {
  it('keeps the Square match patterns that /dip-consumption reads', () => {
    Object.entries(DIP_CONFIG).forEach(([sku, cfg]) => {
      assert.ok(cfg.squareNames.length > 0, sku);
      assert.ok(cfg.squareModifiers.length > 0, sku);
    });
  });

  it('the page still fetches /dip-consumption for the FOH / DAY and runway metrics', () => {
    const html = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');
    assert.match(html, /DIP_CONSUMPTION_URL = '[^']*\/dip-consumption\?days=28'/);
    assert.match(html, /dipDailyAvgs = next/);
  });
});

describe('cheese dip still comes from real orders in whole batches', () => {
  const orders = [
    order('ckm-fri', '2026-12-04', 'CKM', [{ sku: '3oz cheese dip', quantity: 200 }]),
    order('ckm-sat', '2026-12-05', 'CKM', [{ sku: '3oz cheese dip', quantity: 100 }]),
    order('alta', '2026-12-09', "Alta - Gold Miner's Daughter", [{ sku: 'bulk dangerous dip (25 srv)', quantity: 12 }]),
  ];

  it('rounds each make up to whole 150 batches and ignores walk-in', () => {
    const sched = plan(CHEESE_KEY, orders, { fohDailyAvg: 40 });
    assert.ok(sched.batches.length >= 1);
    sched.batches.forEach((b) => assert.equal(b.units % 150, 0));
    const made = sched.batches.reduce((s, b) => s + b.units, 0);
    assert.ok(made >= 200 + 100 + 300);
    assert.ok(sched.demandByDate.every((d) => d.foh === 0));
    const covered = new Set(sched.batches.flatMap((b) => b.covers.map((c) => c.customer)));
    assert.ok(covered.has('CKM'));
    assert.ok(covered.has("Alta - Gold Miner's Daughter"));
  });

  it('counts the Alta bulk line as 12 x 25 = 300 servings', () => {
    const alta = [orders[2]];
    const sched = plan(CHEESE_KEY, alta, { fohDailyAvg: 40 });
    assert.equal(sched.batches.reduce((s, b) => s + b.units, 0), 300);
    assert.equal(sched.batches.length, 2);
    assert.ok(sched.batches.every((b) => b.date <= '2026-12-07'));
  });
});

describe('/foh-cal.ics feed', () => {
  const realFetch = global.fetch;
  let squareCalls;

  function unfold(ics) {
    return ics.replace(/\r\n[ \t]/g, '');
  }
  function liveSummaries(ics) {
    return unfold(ics).split('BEGIN:VEVENT').slice(1)
      .filter((ev) => !/STATUS:CANCELLED/.test(ev))
      .map((ev) => (ev.match(/SUMMARY:(.*)\r?\n/) || [])[1]);
  }

  async function feed(deliveries) {
    squareCalls = 0;
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('squareup.com')) {
        squareCalls += 1;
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

  it('lists no dip make for today when there are no orders, and never calls Square', async () => {
    const ics = await feed([]);
    assert.deepEqual(liveSummaries(ics), []);
    assert.equal(squareCalls, 0);
    assert.doesNotMatch(unfold(ics), /honey/i);
  });

  it('drops honey mustard and lists only dips that real orders need', async () => {
    const ics = await feed([
      {
        deliveryId: 'honey', customer: 'Cafe', date: '2026-12-05', lineItems: lineItem('honey mustard dip', 40),
      },
      {
        deliveryId: 'mus', customer: 'Bar', date: '2026-12-11', lineItems: lineItem(MUSTARD, 40),
      },
      {
        deliveryId: 'ckm', customer: 'CKM', date: '2026-12-06', lineItems: lineItem('3oz cheese dip', 100),
      },
    ]);
    const live = liveSummaries(ics);
    assert.ok(live.some((s) => /house mustard batch/.test(s) && !/honey/i.test(s)));
    assert.ok(live.some((s) => /cheese dip/.test(s)));
    assert.ok(!live.some((s) => /ranch|sweet cream|honey/i.test(s)));
    assert.equal(squareCalls, 0);
    const mustardDates = unfold(ics).match(/house-mustard-batch-(\d{4}-\d{2}-\d{2})@/g) || [];
    assert.ok(mustardDates.every((m) => !m.includes('2026-12-04')));
  });
});
