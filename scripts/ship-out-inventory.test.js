/* eslint-disable no-underscore-dangle */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BATCH_SIZES, getInventoryReport } from './inventory.js';

const MUSTACHE = '10oz mustache';
const PLAIN = '7oz plain';
const TEN = '10oz plain';
const MAMMOTH = '21oz mammoth pretzel';
const BEE = '7oz spicy bee';
const BBK = '7oz bbk';
const TWIST = '4oz twist plain';
const CHEESE = '3oz cheese dip';

function batchSize(sku) {
  if (sku === TWIST) return 40;
  return BATCH_SIZES[sku] || 0;
}

function report(logs, deliveries) {
  return getInventoryReport({
    productionLogs: logs,
    productionState: {},
    allDeliveries: deliveries,
    skuAliases: {},
    latestInventoryTs: null,
    getBatchSize: batchSize,
  });
}

function count(date, ts, snaps) {
  return {
    action: 'inventory',
    date,
    timeStamp: ts,
    snapshots: JSON.stringify(snaps),
  };
}

function snap(sku, coldFerment, frozen, onHand = 0) {
  return {
    sku, coldFerment, frozen, onHand,
  };
}

function ship({
  id, customer, date, ts, lines, status = 'delivered', shapeOnly = false,
}) {
  return {
    deliveryId: id,
    customer,
    date,
    status,
    _confirmedAt: ts,
    _shapeOnly: shapeOnly,
    lineItems: JSON.stringify(lines),
  };
}

function line(sku, quantity) {
  return { sku, quantity };
}

function bake(ts, sku, batches) {
  return {
    action: 'bfp_done',
    date: String(ts).slice(0, 10),
    timeStamp: ts,
    completions: JSON.stringify([{ sku, batches }]),
  };
}

function shape(ts, sku, batches) {
  return {
    action: 'shape_done',
    date: String(ts).slice(0, 10),
    timeStamp: ts,
    completions: JSON.stringify([{ sku, batches }]),
  };
}

function buckets(result, sku) {
  return {
    dough: result.effective.coldFerment[sku] || 0,
    frozen: result.effective.frozen[sku] || 0,
    onHand: result.effective.onHand[sku] || 0,
    tab: result.shipOutTabs[sku] || 0,
  };
}

// Old ship rule: bakes move dough to frozen, then a ship takes frozen only
// (dough only for catering / FOH Placeholder). Used to prove other SKUs
// do not move when their ship was already covered by frozen.
function legacyFold(startTs, logs, deliveries) {
  const cf = {};
  const fr = {};
  const oh = {};
  const events = [];
  logs.forEach((row) => {
    if (row.action === 'inventory') {
      JSON.parse(row.snapshots).forEach((sn) => {
        if ((row.timeStamp || '') > startTs && (cf[sn.sku] != null)) return;
        if ((row.timeStamp || '') !== startTs && startTs) {
          if ((row.timeStamp || '') > startTs) return;
        }
        cf[sn.sku] = sn.coldFerment;
        fr[sn.sku] = sn.frozen;
        oh[sn.sku] = sn.onHand || 0;
      });
    } else if ((row.timeStamp || '') > startTs) events.push(row);
  });
  deliveries.forEach((delivery) => {
    if (!['delivered', 'picked_up'].includes(delivery.status)) return;
    if ((delivery._confirmedAt || '') <= startTs) return;
    events.push({ action: '__delivery', timeStamp: delivery._confirmedAt, delivery });
  });
  events.sort((a, b) => String(a.timeStamp).localeCompare(String(b.timeStamp))
    || (a.action === '__delivery') - (b.action === '__delivery'));
  events.forEach((row) => {
    if (row.action === 'bfp_done') {
      JSON.parse(row.completions).forEach((c) => {
        const p = (Number(c.batches) || 0) * batchSize(c.sku);
        cf[c.sku] = Math.max(0, (cf[c.sku] || 0) - p);
        fr[c.sku] = (fr[c.sku] || 0) + p;
      });
    } else if (row.action === 'shape_done') {
      JSON.parse(row.completions).forEach((c) => {
        const p = (Number(c.batches) || 0) * batchSize(c.sku);
        cf[c.sku] = (cf[c.sku] || 0) + p;
      });
    } else if (row.action === '__delivery') {
      const items = JSON.parse(row.delivery.lineItems);
      items.forEach((item) => {
        let left = Number(item.quantity) || 0;
        const key = item.sku;
        const fromOh = Math.min(oh[key] || 0, left);
        oh[key] = (oh[key] || 0) - fromOh;
        left -= fromOh;
        if (row.delivery._shapeOnly) {
          const fromCf = Math.min(Math.max(0, cf[key] || 0), left);
          cf[key] = (cf[key] || 0) - fromCf;
          left -= fromCf;
        }
        const fromFr = Math.min(Math.max(0, fr[key] || 0), left);
        fr[key] = (fr[key] || 0) - fromFr;
      });
    }
  });
  return { cf, fr, oh };
}

function cover(eff, orders) {
  const shapeLeft = {};
  const bfp = {};
  orders.forEach((order) => {
    shapeLeft[order.sku] = (shapeLeft[order.sku] || 0) + order.qty;
    bfp[order.sku] = (bfp[order.sku] || 0) + order.qty;
  });
  Object.keys(shapeLeft).forEach((sku) => {
    const frozen = Math.min(eff.fr[sku] || 0, bfp[sku]);
    bfp[sku] -= frozen;
    shapeLeft[sku] = Math.max(0, shapeLeft[sku] - frozen);
    shapeLeft[sku] = Math.max(0, shapeLeft[sku] - (eff.cf[sku] || 0));
  });
  return { shape: shapeLeft, bfp };
}

function bakeFromStock(cf, bfpLeft, sku) {
  const bs = batchSize(sku);
  if (!bs) return 0;
  const have = Math.floor((cf || 0) / bs);
  const need = Math.ceil((bfpLeft || 0) / bs);
  return Math.min(have, need);
}

describe('ship-outs take frozen, then dough', () => {
  const base = count('2026-12-03', '2026-12-03T18:00:00.000Z', [
    snap(MUSTACHE, 96, 0),
  ]);

  it('uses a later bake against the ship-out tab and does not double count', () => {
    const result = report(
      [base, bake('2026-12-05T15:00:00.000Z', MUSTACHE, 2)],
      [ship({
        id: 'hb',
        customer: 'HandleBar',
        date: '2026-12-04',
        ts: '2026-12-04T16:00:00.000Z',
        lines: [line(MUSTACHE, 96)],
      })],
    );
    assert.deepEqual(buckets(result, MUSTACHE), {
      dough: 0, frozen: 0, onHand: 0, tab: 0,
    });
    assert.equal(result.alerts.unloggedBakes.length, 0);
    assert.equal(result.alerts.noStockShipments.length, 0);
  });

  it('takes frozen when the bake was logged before the ship-out', () => {
    const result = report(
      [base, bake('2026-12-04T09:00:00.000Z', MUSTACHE, 2)],
      [ship({
        id: 'hb',
        customer: 'HandleBar',
        date: '2026-12-04',
        ts: '2026-12-04T16:00:00.000Z',
        lines: [line(MUSTACHE, 96)],
      })],
    );
    assert.deepEqual(buckets(result, MUSTACHE), {
      dough: 0, frozen: 0, onHand: 0, tab: 0,
    });
    assert.equal(result.alerts.unloggedBakes.length, 0);
  });

  it('splits a ship-out across frozen and dough, then a larger late bake', () => {
    const start = count('2026-12-03', '2026-12-03T18:00:00.000Z', [
      snap(MUSTACHE, 96, 24),
    ]);
    const beforeBake = report(
      [start],
      [ship({
        id: 'hb',
        customer: 'HandleBar',
        date: '2026-12-04',
        ts: '2026-12-04T16:00:00.000Z',
        lines: [line(MUSTACHE, 96)],
      })],
    );
    assert.equal(beforeBake.shipOutTabs[MUSTACHE], 72);
    assert.equal(beforeBake.effective.coldFerment[MUSTACHE], 24);
    assert.equal(beforeBake.effective.frozen[MUSTACHE], 0);
    const after = report(
      [start, bake('2026-12-05T15:00:00.000Z', MUSTACHE, 2)],
      [ship({
        id: 'hb',
        customer: 'HandleBar',
        date: '2026-12-04',
        ts: '2026-12-04T16:00:00.000Z',
        lines: [line(MUSTACHE, 96)],
      })],
    );
    assert.deepEqual(buckets(after, MUSTACHE), {
      dough: 0, frozen: 24, onHand: 0, tab: 0,
    });
  });

  it('flags a ship-out when frozen and dough are both zero and stays at zero', () => {
    const empty = count('2026-12-03', '2026-12-03T18:00:00.000Z', [
      snap(MUSTACHE, 0, 0),
    ]);
    const result = report(
      [empty, bake('2026-12-05T15:00:00.000Z', MUSTACHE, 2)],
      [ship({
        id: 'hb',
        customer: 'HandleBar',
        date: '2026-12-04',
        ts: '2026-12-04T16:00:00.000Z',
        lines: [line(MUSTACHE, 96)],
      })],
    );
    assert.deepEqual(buckets(result, MUSTACHE), {
      dough: 0, frozen: 96, onHand: 0, tab: 0,
    });
    assert.equal(result.alerts.noStockShipments.length, 1);
    assert.equal(result.alerts.noStockShipments[0].shortage, 96);
    assert.equal(result.alerts.noStockShipments[0].kind, 'pretzel');
    assert.equal(result.alerts.noStockShipments[0].customer, 'HandleBar');
  });

  it('covers a partial ship-out from dough and clears that tab when the bake is logged', () => {
    const result = report(
      [base],
      [ship({
        id: 'hb',
        customer: 'HandleBar',
        date: '2026-12-04',
        ts: '2026-12-04T16:00:00.000Z',
        lines: [line(MUSTACHE, 48)],
      })],
    );
    assert.deepEqual(buckets(result, MUSTACHE), {
      dough: 48, frozen: 0, onHand: 0, tab: 48,
    });
    assert.equal(result.alerts.unloggedBakes[0].pretzels, 48);
    const logged = report(
      [base, bake('2026-12-05T15:00:00.000Z', MUSTACHE, 1)],
      [ship({
        id: 'hb',
        customer: 'HandleBar',
        date: '2026-12-04',
        ts: '2026-12-04T16:00:00.000Z',
        lines: [line(MUSTACHE, 48)],
      })],
    );
    assert.deepEqual(buckets(logged, MUSTACHE), {
      dough: 48, frozen: 0, onHand: 0, tab: 0,
    });
    assert.equal(logged.alerts.unloggedBakes.length, 0);
  });

  it('reverses a cancelled or undone delivery and clears its tab', () => {
    const order = ship({
      id: 'hb',
      customer: 'HandleBar',
      date: '2026-12-04',
      ts: '2026-12-04T16:00:00.000Z',
      lines: [line(MUSTACHE, 96)],
      status: 'cancelled',
    });
    const result = report([base], [order]);
    assert.deepEqual(buckets(result, MUSTACHE), {
      dough: 96, frozen: 0, onHand: 0, tab: 0,
    });
    assert.equal(result.alerts.unloggedBakes.length, 0);
  });

  it('lets a count replace the tab', () => {
    const result = report(
      [
        base,
        count('2026-12-10', '2026-12-10T20:51:00.000Z', [snap(MUSTACHE, 0, 0)]),
      ],
      [ship({
        id: 'hb',
        customer: 'HandleBar',
        date: '2026-12-04',
        ts: '2026-12-04T16:00:00.000Z',
        lines: [line(MUSTACHE, 96)],
      })],
    );
    assert.deepEqual(buckets(result, MUSTACHE), {
      dough: 0, frozen: 0, onHand: 0, tab: 0,
    });
    assert.equal(result.alerts.unloggedBakes.length, 0);
    assert.equal(result.alerts.noStockShipments.length, 0);
  });

  it('hides the alert when a manager marks it checked and still absorbs a late bake', () => {
    const checked = report(
      [
        base,
        {
          action: 'missed_log_checked',
          kind: 'unlogged_bake',
          deliveryId: 'hb',
          sku: MUSTACHE,
          timeStamp: '2026-12-04T18:00:00.000Z',
        },
      ],
      [ship({
        id: 'hb',
        customer: 'HandleBar',
        date: '2026-12-04',
        ts: '2026-12-04T16:00:00.000Z',
        lines: [line(MUSTACHE, 96)],
      })],
    );
    assert.equal(checked.alerts.unloggedBakes.length, 0);
    assert.equal(checked.shipOutTabs[MUSTACHE], 96);
    const later = report(
      [
        base,
        {
          action: 'missed_log_checked',
          kind: 'unlogged_bake',
          deliveryId: 'hb',
          sku: MUSTACHE,
          timeStamp: '2026-12-04T18:00:00.000Z',
        },
        bake('2026-12-05T15:00:00.000Z', MUSTACHE, 2),
      ],
      [ship({
        id: 'hb',
        customer: 'HandleBar',
        date: '2026-12-04',
        ts: '2026-12-04T16:00:00.000Z',
        lines: [line(MUSTACHE, 96)],
      })],
    );
    assert.deepEqual(buckets(later, MUSTACHE), {
      dough: 0, frozen: 0, onHand: 0, tab: 0,
    });
  });

  it('treats dough logged after the ship-out as new dough', () => {
    const result = report(
      [base, shape('2026-12-05T14:00:00.000Z', MUSTACHE, 1), bake('2026-12-05T15:00:00.000Z', MUSTACHE, 2)],
      [ship({
        id: 'hb',
        customer: 'HandleBar',
        date: '2026-12-04',
        ts: '2026-12-04T16:00:00.000Z',
        lines: [line(MUSTACHE, 96)],
      })],
    );
    assert.equal(result.effective.coldFerment[MUSTACHE], 48);
    assert.equal(result.effective.frozen[MUSTACHE], 0);
    assert.equal(result.shipOutTabs[MUSTACHE] || 0, 0);
  });

  it('undoes a bake that was absorbed by the tab', () => {
    const result = report(
      [
        base,
        bake('2026-12-05T15:00:00.000Z', MUSTACHE, 2),
        bake('2026-12-05T16:00:00.000Z', MUSTACHE, -2),
      ],
      [ship({
        id: 'hb',
        customer: 'HandleBar',
        date: '2026-12-04',
        ts: '2026-12-04T16:00:00.000Z',
        lines: [line(MUSTACHE, 96)],
      })],
    );
    assert.deepEqual(buckets(result, MUSTACHE), {
      dough: 0, frozen: 0, onHand: 0, tab: 96,
    });
    assert.equal(result.alerts.unloggedBakes.length, 1);
  });

  it('does not put catering or FOH placeholder pulls on the tab', () => {
    const start = count('2026-12-03', '2026-12-03T18:00:00.000Z', [
      snap(PLAIN, 30, 10),
    ]);
    const result = report(
      [start],
      [ship({
        id: 'foh',
        customer: 'FOH Placeholder',
        date: '2026-12-04',
        ts: '2026-12-04T16:00:00.000Z',
        lines: [line(PLAIN, 20)],
        shapeOnly: true,
      })],
    );
    assert.equal(result.effective.coldFerment[PLAIN], 10);
    assert.equal(result.effective.frozen[PLAIN], 10);
    assert.equal(result.shipOutTabs[PLAIN] || 0, 0);
    assert.equal(result.alerts.unloggedBakes.length, 0);
  });
});

describe('dip ship-outs', () => {
  it('takes the 12/5 and 12/9 cups from on hand', () => {
    const result = report(
      [count('2026-12-03', '2026-12-03T18:00:00.000Z', [snap(CHEESE, 0, 0, 200)])],
      [
        ship({
          id: 'd1',
          customer: 'Cafe',
          date: '2026-12-05',
          ts: '2026-12-05T16:00:00.000Z',
          lines: [line(CHEESE, 45)],
        }),
        ship({
          id: 'd2',
          customer: 'Bar',
          date: '2026-12-09',
          ts: '2026-12-09T16:00:00.000Z',
          lines: [line(CHEESE, 91)],
        }),
      ],
    );
    assert.equal(result.effective.onHand[CHEESE], 64);
    assert.equal(result.effective.coldFerment[CHEESE] || 0, 0);
    assert.equal(result.alerts.noStockShipments.length, 0);
  });

  it('takes made dip after on hand runs out', () => {
    const result = report(
      [
        count('2026-12-03', '2026-12-03T18:00:00.000Z', [snap(CHEESE, 0, 0, 30)]),
        {
          action: 'cheese_done',
          date: '2026-12-04',
          timeStamp: '2026-12-04T15:00:00.000Z',
          completions: JSON.stringify([{ sku: CHEESE, batches: 1, size: 'single' }]),
        },
      ],
      [ship({
        id: 'd1',
        customer: 'Cafe',
        date: '2026-12-05',
        ts: '2026-12-05T16:00:00.000Z',
        lines: [line(CHEESE, 45)],
      })],
    );
    assert.equal(result.effective.onHand[CHEESE], 0);
    assert.equal(result.effective.coldFerment[CHEESE], 135);
    assert.equal(result.alerts.noStockShipments.length, 0);
  });

  it('keeps the no-stock flag when dip is logged after the ship-out', () => {
    const result = report(
      [
        count('2026-12-03', '2026-12-03T18:00:00.000Z', [snap(CHEESE, 0, 0, 0)]),
        {
          action: 'cheese_done',
          date: '2026-12-06',
          timeStamp: '2026-12-06T15:00:00.000Z',
          completions: JSON.stringify([{ sku: CHEESE, batches: 1, size: 'single' }]),
        },
      ],
      [ship({
        id: 'd1',
        customer: 'Cafe',
        date: '2026-12-05',
        ts: '2026-12-05T16:00:00.000Z',
        lines: [line(CHEESE, 45)],
      })],
    );
    assert.equal(result.effective.coldFerment[CHEESE], 150);
    assert.equal(result.effective.onHand[CHEESE], 0);
    assert.equal(result.alerts.noStockShipments.length, 1);
    assert.equal(result.alerts.noStockShipments[0].kind, 'dip');
    assert.equal(result.alerts.noStockShipments[0].shortage, 45);
  });
});

describe('dough age', () => {
  it('keeps the age when a count saves the same dough number', () => {
    const oldTs = new Date(Date.now() - (8 * 86400000)).toISOString();
    const newTs = new Date(Date.now() - (1 * 86400000)).toISOString();
    const result = report([
      count('2026-12-03', oldTs, [snap(MUSTACHE, 96, 0), snap(PLAIN, 922, 0)]),
      count('2026-12-10', newTs, [snap(MUSTACHE, 96, 0), snap(PLAIN, 922, 0)]),
    ], []);
    assert.equal(result.doughQueue[MUSTACHE][0].ts, oldTs);
    assert.equal(result.doughQueue[PLAIN][0].ts, oldTs);
    const mustacheOld = result.alerts.agingDough
      .some((row) => row.sku === MUSTACHE && row.critical);
    assert.equal(mustacheOld, true);
    assert.equal(result.effective.coldFerment[MUSTACHE], 96);
  });

  it('dates dough from the count that changed the number', () => {
    const oldTs = new Date(Date.now() - (8 * 86400000)).toISOString();
    const newTs = new Date(Date.now() - (1 * 86400000)).toISOString();
    const result = report([
      count('2026-12-03', oldTs, [snap(MUSTACHE, 96, 0), snap(PLAIN, 922, 0)]),
      count('2026-12-10', newTs, [snap(MUSTACHE, 0, 0), snap(PLAIN, 922, 0)]),
    ], []);
    assert.equal(result.doughQueue[PLAIN][0].ts, oldTs);
    assert.equal((result.doughQueue[MUSTACHE] || []).length, 0);
    assert.equal(result.alerts.agingDough.some((row) => row.sku === PLAIN && row.critical), true);
    assert.equal(result.alerts.agingDough.some((row) => row.sku === MUSTACHE), false);
  });
});

describe('12/3 to 12/10 replay', () => {
  const startTs = '2026-12-03T18:00:00.000Z';
  const logs = [
    count('2026-12-03', startTs, [
      snap(MUSTACHE, 96, 0),
      snap(PLAIN, 922, 288),
      snap(TEN, 44, 48),
      snap(MAMMOTH, 16, 0),
      snap(BEE, 72, 0),
      snap(BBK, 40, 32),
      snap(TWIST, 40, 40),
      snap(CHEESE, 0, 0, 200),
    ]),
    bake('2026-12-04T08:00:00.000Z', PLAIN, 1),
    shape('2026-12-06T15:00:00.000Z', BEE, 1),
  ];
  const delivered = [
    ship({
      id: 'hb',
      customer: 'HandleBar',
      date: '2026-12-04',
      ts: '2026-12-04T16:00:00.000Z',
      lines: [line(MUSTACHE, 96)],
    }),
    ship({
      id: 'p',
      customer: 'Shop',
      date: '2026-12-04',
      ts: '2026-12-04T17:00:00.000Z',
      lines: [line(PLAIN, 64)],
    }),
    ship({
      id: 't',
      customer: 'Cafe',
      date: '2026-12-05',
      ts: '2026-12-05T16:00:00.000Z',
      lines: [line(TEN, 48)],
    }),
    ship({
      id: 'b',
      customer: 'Diner',
      date: '2026-12-06',
      ts: '2026-12-06T16:00:00.000Z',
      lines: [line(BBK, 32)],
    }),
    ship({
      id: 'w',
      customer: 'Bar',
      date: '2026-12-07',
      ts: '2026-12-07T16:00:00.000Z',
      lines: [line(TWIST, 40)],
    }),
    ship({
      id: 'c1',
      customer: 'Cafe',
      date: '2026-12-05',
      ts: '2026-12-05T18:00:00.000Z',
      lines: [line(CHEESE, 45)],
    }),
    ship({
      id: 'c2',
      customer: 'Bar',
      date: '2026-12-09',
      ts: '2026-12-09T18:00:00.000Z',
      lines: [line(CHEESE, 91)],
    }),
  ];
  const upcoming = [
    { sku: MUSTACHE, qty: 96 },
    { sku: PLAIN, qty: 144 },
    { sku: TEN, qty: 48 },
    { sku: MAMMOTH, qty: 24 },
    { sku: BEE, qty: 72 },
    { sku: BBK, qty: 72 },
    { sku: TWIST, qty: 40 },
  ];

  it('does not show a mustache bake with no dough, and leaves other SKUs put', () => {
    const next = report(logs, delivered);
    const old = legacyFold(startTs, logs, delivered);
    assert.equal(next.effective.coldFerment[MUSTACHE], 0);
    assert.equal(next.effective.frozen[MUSTACHE], 0);
    assert.equal(next.shipOutTabs[MUSTACHE], 96);
    assert.equal(next.alerts.unloggedBakes[0].customer, 'HandleBar');
    assert.equal(old.cf[MUSTACHE], 96);

    const watched = [PLAIN, TEN, MAMMOTH, BEE, BBK, TWIST];
    watched.forEach((sku) => {
      assert.equal(next.effective.coldFerment[sku] || 0, old.cf[sku] || 0, `${sku} dough`);
      assert.equal(next.effective.frozen[sku] || 0, old.fr[sku] || 0, `${sku} frozen`);
    });
    assert.equal(next.effective.onHand[CHEESE], 64);
    assert.equal(old.oh[CHEESE], 64);

    const nextCover = cover(
      { cf: next.effective.coldFerment, fr: next.effective.frozen },
      upcoming,
    );
    const oldCover = cover({ cf: old.cf, fr: old.fr }, upcoming);
    assert.equal(nextCover.shape[MUSTACHE], 96);
    assert.equal(oldCover.shape[MUSTACHE], 0);
    const mustacheBake = bakeFromStock(
      next.effective.coldFerment[MUSTACHE],
      nextCover.bfp[MUSTACHE],
      MUSTACHE,
    );
    assert.equal(mustacheBake, 0);
    assert.equal(bakeFromStock(old.cf[MUSTACHE], oldCover.bfp[MUSTACHE], MUSTACHE) > 0, true);
    watched.forEach((sku) => {
      assert.equal(nextCover.shape[sku], oldCover.shape[sku], `${sku} shape card`);
      assert.equal(nextCover.bfp[sku], oldCover.bfp[sku], `${sku} bake card`);
      assert.equal(
        bakeFromStock(next.effective.coldFerment[sku], nextCover.bfp[sku], sku),
        bakeFromStock(old.cf[sku], oldCover.bfp[sku], sku),
        `${sku} bake from stock`,
      );
    });
  });
});

describe('foh speed rack', () => {
  it('still takes dough first, then frozen', () => {
    const result = report([
      count('2026-12-03', '2026-12-03T18:00:00.000Z', [snap(PLAIN, 10, 100)]),
      {
        action: 'foh_transfer',
        date: '2026-12-04',
        timeStamp: '2026-12-04T15:00:00.000Z',
        transfers: JSON.stringify([{ sku: PLAIN, sheets: 2 }]),
      },
    ], []);
    assert.equal(result.effective.coldFerment[PLAIN], 0);
    assert.equal(result.effective.frozen[PLAIN], 92);
  });
});

describe('a one-item count does not wipe other dough', () => {
  it('keeps plain dough shaped before a mustache-only weekly count', () => {
    const result = report([
      count('2026-12-03', '2026-12-03T18:00:00.000Z', [
        snap(MUSTACHE, 96, 0),
        snap(PLAIN, 100, 0),
      ]),
      shape('2026-12-04T15:00:00.000Z', PLAIN, 1),
      {
        action: 'weekly_count',
        date: '2026-12-08',
        sku: MUSTACHE,
        timeStamp: '2026-12-08T16:00:00.000Z',
        snapshots: JSON.stringify([snap(MUSTACHE, 0, 0)]),
      },
    ], []);
    assert.equal(result.effective.coldFerment[PLAIN], 172);
    assert.equal(result.effective.coldFerment[MUSTACHE], 0);
  });
});
