/* eslint-env node */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  applyDoughCover,
  bakeDateForLot,
  holdCoveredDough,
  releaseHeldDough,
  unbakedDoughLots,
} from './dough-cover.js';
import {
  BATCH_SIZES,
  attributeDeliveryCoverage,
  getInventoryReport,
  isClosedDay,
} from './inventory.js';

const MUSTACHE = '10oz mustache';
const PLAIN = '7oz plain';
const TODAY = '2026-12-11';
const SHAPE = '2026-12-11';
const DELIVERY = '2026-12-18';

function batchSize(sku) {
  return BATCH_SIZES[sku] || 0;
}

function shapeLog({
  ts, batches, extra = false, snapshots = '',
}) {
  const row = {
    action: 'shape_done',
    date: SHAPE,
    lot: '261211',
    timeStamp: ts,
    completions: JSON.stringify([{
      sku: MUSTACHE,
      batches,
      ...(extra ? { extra: 1 } : {}),
    }]),
  };
  if (snapshots) row.snapshots = snapshots;
  return row;
}

function order(id, customer, date, quantity, status, confirmedAt) {
  return {
    deliveryId: id,
    customer,
    date,
    status,
    _confirmedAt: confirmedAt || '',
    lineItems: JSON.stringify([{
      sku: MUSTACHE,
      quantity,
      caseSize: 12,
      caseCount: quantity / 12,
    }]),
  };
}

describe('lot 261211 covers HandleBar 12/18', () => {
  const handlebar = order('hb-1218', 'HandleBar', DELIVERY, 96, 'scheduled');
  const christkindl = order('ck-1214', 'Christkindlmarkt', '2026-12-14', 96, 'scheduled');
  const delivered = order(
    'hb-1211',
    'HandleBar',
    TODAY,
    96,
    'delivered',
    '2026-12-11T17:47:00.000Z',
  );
  const before = {
    handlebar: handlebar.lineItems,
    christkindl: christkindl.lineItems,
    delivered: delivered.lineItems,
  };
  const logs = [
    {
      action: 'inventory',
      date: '2026-12-10',
      timeStamp: '2026-12-10T18:00:00.000Z',
      snapshots: JSON.stringify([
        {
          sku: MUSTACHE, coldFerment: 0, frozen: 0, onHand: 0,
        },
        {
          sku: PLAIN, coldFerment: 72, frozen: 0, onHand: 0,
        },
      ]),
    },
    {
      action: 'bfp_done',
      date: TODAY,
      timeStamp: '2026-12-11T16:56:00.000Z',
      completions: JSON.stringify([{ sku: MUSTACHE, batches: 2 }]),
    },
    // A snapshots blob on a shape row is not a stock count.
    shapeLog({
      ts: '2026-12-11T20:19:00.000Z',
      batches: 1,
      snapshots: JSON.stringify([{
        sku: MUSTACHE, coldFerment: 0, frozen: 0, onHand: 0,
      }]),
    }),
    shapeLog({
      ts: '2026-12-11T20:20:00.000Z',
      batches: 1,
      extra: true,
    }),
    {
      action: 'weekly_count',
      date: TODAY,
      sku: PLAIN,
      timeStamp: '2026-12-11T21:00:00.000Z',
      snapshots: JSON.stringify([{
        sku: PLAIN, coldFerment: 10, frozen: 0, onHand: 0,
      }]),
    },
  ];
  const report = getInventoryReport({
    productionLogs: logs,
    productionState: {},
    allDeliveries: [delivered, christkindl, handlebar],
    skuAliases: {},
    latestInventoryTs: null,
    getBatchSize: batchSize,
  });
  const lots = unbakedDoughLots({
    productionLogs: logs,
    doughQueue: report.doughQueue,
  });
  const items = {
    [MUSTACHE]: [
      {
        sku: MUSTACHE,
        deliveryDate: '2026-12-14',
        orders: ['Christkindlmarkt'],
        shapeLeftP: 96,
        bfpLeftP: 96,
        bfpWindow: { start: '2026-12-11', end: '2026-12-13' },
      },
      {
        sku: MUSTACHE,
        deliveryDate: DELIVERY,
        orders: ['HandleBar'],
        shapeLeftP: 96,
        bfpLeftP: 96,
        bfpWindow: { start: '2026-12-15', end: '2026-12-17' },
      },
    ],
  };
  applyDoughCover(items, lots, TODAY);
  const ck = items[MUSTACHE][0];
  const hb = items[MUSTACHE][1];

  it('keeps the afternoon dough after the morning bake and the signed delivery', () => {
    const mustacheLots = lots.filter((lot) => lot.sku === MUSTACHE);
    const plainLots = lots.filter((lot) => lot.sku === PLAIN);
    assert.equal(report.effective.coldFerment[MUSTACHE], 96);
    assert.equal(report.effective.frozen[MUSTACHE] || 0, 0);
    assert.equal(report.effective.coldFerment[PLAIN], 10);
    assert.equal(mustacheLots.reduce((sum, lot) => sum + lot.pretzels, 0), 96);
    assert.equal(plainLots.reduce((sum, lot) => sum + lot.pretzels, 0), 10);
    assert.equal(mustacheLots.some((lot) => lot.extra), true);
    assert.equal(mustacheLots.some((lot) => !lot.extra), true);
    assert.ok(mustacheLots.every((lot) => lot.lot === '261211'));
  });

  it('nets the regular batch and the extra batch onto HandleBar and leaves Christkindl alone', () => {
    assert.equal(ck.shapeLeftP, 96);
    assert.deepEqual(ck.doughLots, []);
    assert.equal(hb.shapeLeftP, 0);
    assert.equal(Math.ceil(hb.shapeLeftP / BATCH_SIZES[MUSTACHE]), 0);
    assert.equal(hb.doughLots.reduce((sum, lot) => sum + lot.pretzels, 0), 96);
    assert.ok(hb.doughLots.every((lot) => lot.lot === '261211'));
    assert.equal(handlebar.lineItems, before.handlebar);
    assert.equal(christkindl.lineItems, before.christkindl);
    assert.equal(delivered.lineItems, before.delivered);
    assert.equal(handlebar.date, DELIVERY);
    assert.equal(JSON.parse(handlebar.lineItems)[0].quantity, 96);
  });

  it('bakes that dough on 12/16 or 12/17, before delivery and within 6 days', () => {
    assert.ok(hb.bfpWindow);
    assert.equal(hb.bfpWindow.start, hb.bfpWindow.end);
    assert.ok(['2026-12-16', '2026-12-17'].includes(hb.bfpWindow.start));
    assert.ok(hb.bfpWindow.start < DELIVERY);
    assert.ok(hb.bfpWindow.start <= '2026-12-17');
    assert.ok(hb.bfpWindow.start >= SHAPE);
    assert.equal(isClosedDay(hb.bfpWindow.start), false);
    assert.equal(bakeDateForLot({
      shapeDate: SHAPE,
      deliveryDate: DELIVERY,
      today: TODAY,
      bakesOnDay: { '2026-12-17': 16 },
    }), '2026-12-16');
  });

  it('does not put the dough on the Christkindl coverage line', () => {
    const coverage = attributeDeliveryCoverage({
      activeDeliveries: [christkindl, handlebar],
      inventoryReport: report,
      skuAliases: {},
      getBatchSize: batchSize,
    });
    const ckLine = coverage.get('ck-1214').lines[MUSTACHE];
    const hbLine = coverage.get('hb-1218').lines[MUSTACHE];
    assert.equal(ckLine.doughP, 0);
    assert.equal(ckLine.needShapeP, 96);
    assert.equal(ckLine.status, 'unstarted');
    assert.equal(hbLine.doughP, 96);
    assert.equal(hbLine.needShapeP, 0);
    assert.equal(hbLine.status, 'baking');
    assert.equal(christkindl.lineItems, before.christkindl);
  });
});

describe('leftover dough and buffer orders', () => {
  it('carries pretzels the first order does not use onto the next order', () => {
    const items = {
      [MUSTACHE]: [
        {
          sku: MUSTACHE,
          deliveryDate: '2026-12-16',
          orders: ['School'],
          shapeLeftP: 96,
          bfpLeftP: 96,
        },
        {
          sku: MUSTACHE,
          deliveryDate: DELIVERY,
          orders: ['HandleBar'],
          shapeLeftP: 96,
          bfpLeftP: 96,
          bfpWindow: { start: '2026-12-15', end: '2026-12-17' },
        },
      ],
    };
    const orderRow = { customer: 'HandleBar', date: DELIVERY, quantity: 96 };
    applyDoughCover(items, [
      {
        sku: MUSTACHE, lot: '261211', shapeDate: SHAPE, pretzels: 48, extra: false,
      },
      {
        sku: MUSTACHE, lot: '261211', shapeDate: SHAPE, pretzels: 96, extra: true,
      },
    ], TODAY);
    assert.equal(items[MUSTACHE][0].shapeLeftP, 0);
    assert.equal(items[MUSTACHE][0].doughLots.reduce((sum, lot) => sum + lot.pretzels, 0), 96);
    assert.equal(items[MUSTACHE][1].shapeLeftP, 48);
    assert.equal(Math.ceil(items[MUSTACHE][1].shapeLeftP / 48), 1);
    assert.equal(items[MUSTACHE][1].doughLots[0].lot, '261211');
    assert.equal(items[MUSTACHE][1].doughLots[0].pretzels, 48);
    assert.equal(orderRow.quantity, 96);
  });

  it('holds covered dough so another order cannot bake it first', () => {
    const balance = { [MUSTACHE]: 96 };
    const pool = [
      {
        sku: MUSTACHE, deliveryDate: '2026-12-14', doughLots: [], orders: ['Christkindlmarkt'],
      },
      {
        sku: MUSTACHE,
        deliveryDate: DELIVERY,
        orders: ['HandleBar'],
        doughLots: [{ lot: '261211', pretzels: 96 }],
      },
    ];
    holdCoveredDough(balance, pool);
    assert.equal(balance[MUSTACHE], 0);
    releaseHeldDough(balance, pool[0]);
    assert.equal(balance[MUSTACHE], 0);
    releaseHeldDough(balance, pool[1]);
    assert.equal(balance[MUSTACHE], 96);
    releaseHeldDough(balance, pool[1]);
    assert.equal(balance[MUSTACHE], 96);
  });

  it('still lets an earlier BUFFER order take dough ahead of the customer', () => {
    const items = {
      [MUSTACHE]: [
        {
          sku: MUSTACHE,
          deliveryDate: '2026-12-16',
          orders: ['BUFFER'],
          shapeLeftP: 48,
          bfpLeftP: 48,
        },
        {
          sku: MUSTACHE,
          deliveryDate: DELIVERY,
          orders: ['HandleBar'],
          shapeLeftP: 96,
          bfpLeftP: 96,
        },
      ],
    };
    applyDoughCover(items, [{
      sku: MUSTACHE, lot: '261211', shapeDate: SHAPE, pretzels: 96,
    }], TODAY);
    assert.equal(items[MUSTACHE][0].shapeLeftP, 0);
    assert.equal(items[MUSTACHE][1].shapeLeftP, 48);
    assert.equal(items[MUSTACHE][1].doughLots[0].pretzels, 48);
  });
});

describe('closed days and page wiring', () => {
  it('does not bake on 12/31', () => {
    assert.equal(isClosedDay('2026-12-31'), true);
    const day = bakeDateForLot({
      shapeDate: '2026-12-26',
      deliveryDate: '2027-01-02',
      today: TODAY,
    });
    assert.equal(day, '2026-12-30');
    assert.notEqual(day, '2026-12-31');
    assert.notEqual(day, '2027-01-01');
  });

  it('the production page nets lots and drops finished bakes from the pending list', () => {
    const html = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');
    assert.match(html, /applyDoughCover\(bySkuItems, doughLots, todayStr\)/);
    assert.match(html, /customersAreChristkindl\(item\.orders\)/);
    assert.match(html, /pendingBakeQuantities\(/);
    const staff = html.slice(
      html.indexOf('function renderStaffDay'),
      html.indexOf('function renderWorkerDayView'),
    );
    assert.equal(staff.includes('item.origP'), false);
  });
});
