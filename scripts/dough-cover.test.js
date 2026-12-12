/* eslint-env node */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  applyDoughCover,
  bakeDateForLot,
  carryForwardBatches,
  shapeWindowDemand,
  finalizeCoveredBakes,
  findPoolItem,
  holdCoveredDough,
  netUnbakedLots,
  releaseHeldDough,
  schedulePoolPlaceCovered,
  shapePlanCounts,
  splitChristkindlItem,
  unbakedDoughLots,
} from './dough-cover.js';
import {
  BATCH_SIZES,
  BFP_MAX_LEAD,
  SHAPE_MAX_LEAD,
  attributeDeliveryCoverage,
  getInventoryReport,
  isClosedDay,
} from './inventory.js';
import { orderBfpAllocation, sortPriorityCustomersFirst } from './priority-customers.js';
import { extraBatchesBySku } from './staff-extra.js';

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

  it('schedulePool bakes on 12/17, and rolls to 12/16 when 12/17 already has 16', () => {
    assert.equal(hb.coveredBake, true);
    assert.equal(hb.bfpWindow.start, '2026-12-15');
    assert.equal(hb.bfpWindow.end, '2026-12-17');
    assert.equal(bakeDateForLot({
      shapeDate: SHAPE,
      deliveryDate: DELIVERY,
      today: TODAY,
    }), '2026-12-17');
    const open = finalizeCoveredBakes({}, [{
      sku: MUSTACHE,
      left: 2,
      deliveryDate: DELIVERY,
      orders: ['HandleBar'],
      coveredBake: true,
      doughLots: hb.doughLots,
      window: hb.bfpWindow,
    }], { today: TODAY, capacityForDay: () => 16 });
    assert.equal(open['2026-12-17'][0].batches, 2);
    assert.equal(open['2026-12-17'][0].lots[0].lot, '261211');
    const full = {
      '2026-12-17': [{
        sku: PLAIN, batches: 16, deliveryDates: [DELIVERY], orders: ['Other'],
      }],
    };
    finalizeCoveredBakes(full, [{
      sku: MUSTACHE,
      left: 2,
      deliveryDate: DELIVERY,
      orders: ['HandleBar'],
      coveredBake: true,
      doughLots: [{ lot: '261211', shapeDate: SHAPE, pretzels: 96 }],
      window: { start: '2026-12-15', end: '2026-12-17' },
    }], { today: TODAY, capacityForDay: () => 16 });
    assert.equal(full['2026-12-17'].reduce((sum, item) => sum + item.batches, 0), 16);
    assert.equal(full['2026-12-16'][0].sku, MUSTACHE);
    assert.equal(full['2026-12-16'][0].batches, 2);
    assert.equal(isClosedDay('2026-12-16'), false);
    assert.equal(isClosedDay('2026-12-17'), false);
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

  it('still lets frozen pretzels cover a Christkindl order', () => {
    const coverage = attributeDeliveryCoverage({
      activeDeliveries: [christkindl],
      inventoryReport: {
        effective: { frozen: { [MUSTACHE]: 96 }, coldFerment: {}, onHand: {} },
      },
      skuAliases: {},
      getBatchSize: batchSize,
    });
    const line = coverage.get('ck-1214').lines[MUSTACHE];
    assert.equal(line.frozenP, 96);
    assert.equal(line.doughP, 0);
    assert.equal(line.status, 'ready');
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

  it('covers the customer before an earlier BUFFER order', () => {
    const items = {
      [MUSTACHE]: [
        {
          sku: MUSTACHE,
          deliveryDate: '2026-12-16',
          orders: ['BUFFER'],
          shapeLeftP: 96,
          bfpLeftP: 96,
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
    const buffer = items[MUSTACHE].find((item) => item.orders[0] === 'BUFFER');
    const customer = items[MUSTACHE].find((item) => item.orders[0] === 'HandleBar');
    assert.equal(buffer.shapeLeftP, 96);
    assert.deepEqual(buffer.doughLots, []);
    assert.equal(customer.shapeLeftP, 0);
    assert.equal(customer.doughLots[0].pretzels, 96);
    assert.equal(customer.doughLots[0].lot, '261211');
  });

  it('keeps the customer covered when dough is left over for BUFFER', () => {
    const items = {
      [MUSTACHE]: [
        {
          sku: MUSTACHE,
          deliveryDate: '2026-12-16',
          orders: ['BUFFER - internal stock'],
          shapeLeftP: 96,
          bfpLeftP: 96,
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
      sku: MUSTACHE, lot: '261211', shapeDate: SHAPE, pretzels: 144,
    }], TODAY);
    const buffer = items[MUSTACHE].find((item) => item.orders[0].startsWith('BUFFER'));
    const customer = items[MUSTACHE].find((item) => item.orders[0] === 'HandleBar');
    assert.equal(customer.shapeLeftP, 0);
    assert.equal(customer.doughLots[0].pretzels, 96);
    assert.equal(buffer.shapeLeftP, 48);
    assert.equal(buffer.doughLots[0].pretzels, 48);
  });

  it('nets only the HandleBar portion of a mixed Christkindl item', () => {
    const items = {
      [MUSTACHE]: [{
        sku: MUSTACHE,
        deliveryDate: DELIVERY,
        orders: ['Christkindlmarkt', 'HandleBar'],
        shapeLeftP: 192,
        bfpLeftP: 192,
        portions: [
          { customer: 'Christkindlmarkt', shapePretzels: 96, bfpPretzels: 96 },
          { customer: 'HandleBar', shapePretzels: 96, bfpPretzels: 96 },
        ],
      }],
    };
    applyDoughCover(items, [{
      sku: MUSTACHE, lot: '261211', shapeDate: SHAPE, pretzels: 96,
    }], TODAY);
    const ck = items[MUSTACHE].find((item) => item.orders.includes('Christkindlmarkt'));
    const hb = items[MUSTACHE].find((item) => item.orders.includes('HandleBar'));
    assert.equal(items[MUSTACHE].length, 2);
    assert.equal(ck.shapeLeftP, 96);
    assert.deepEqual(ck.doughLots, []);
    assert.equal(hb.shapeLeftP, 0);
    assert.equal(hb.doughLots[0].lot, '261211');
    assert.equal(hb.doughLots[0].pretzels, 96);
    assert.equal(ck.orders.includes('HandleBar'), false);
    assert.equal(hb.orders.includes('Christkindlmarkt'), false);
  });
});

function shapeRow(ts, batches, extra = false) {
  return {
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
}

describe('real 12/11 mustache log', () => {
  const logs = [
    {
      action: 'bfp_done',
      date: TODAY,
      timeStamp: '2026-12-11T16:56:00.000Z',
      completions: JSON.stringify([{ sku: MUSTACHE, batches: 2 }]),
    },
    shapeRow('2026-12-11T19:00:00.000Z', 4),
    shapeRow('2026-12-11T19:10:00.000Z', -2),
    shapeRow('2026-12-11T19:20:00.000Z', -2),
    shapeRow('2026-12-11T20:19:00.000Z', 1),
    shapeRow('2026-12-11T20:20:00.000Z', 1, true),
  ];

  const report = getInventoryReport({
    productionLogs: logs,
    productionState: {},
    allDeliveries: [],
    skuAliases: {},
    latestInventoryTs: null,
    getBatchSize: batchSize,
  });
  const lots = netUnbakedLots({
    productionLogs: logs,
    doughQueue: report.doughQueue,
    getBatchSize: batchSize,
  });
  const items = {
    [MUSTACHE]: [{
      sku: MUSTACHE,
      deliveryDate: DELIVERY,
      orders: ['HandleBar'],
      shapeLeftP: 96,
      bfpLeftP: 96,
      bfpWindow: { start: '2026-12-15', end: '2026-12-17' },
    }],
  };
  applyDoughCover(items, lots, TODAY);
  const hb = items[MUSTACHE][0];

  it('sums +4, -2, -2, +1 regular and +1 extra into 96 on lot 261211', () => {
    assert.equal(lots.reduce((sum, lot) => sum + lot.pretzels, 0), 96);
    assert.ok(lots.every((lot) => lot.lot === '261211'));
    assert.equal(lots.some((lot) => lot.extra), true);
    assert.equal(hb.shapeLeftP, 0);
    assert.equal(Math.ceil(hb.shapeLeftP / 48), 0);
    assert.equal(hb.coveredBake, true);
    assert.equal(hb.doughLots.reduce((sum, lot) => sum + lot.pretzels, 0), 96);
  });

  it('does not count the extra batch twice on today\'s shape plan', () => {
    const plan = shapePlanCounts({
      scheduledNeed: 0,
      loggedBatches: 2,
      extraBatches: 1,
    });
    assert.deepEqual(plan, { total: 1, made: 1, left: 0 });
    assert.equal(report.effective.coldFerment[MUSTACHE], 96);
    const queued = unbakedDoughLots({
      productionLogs: logs,
      doughQueue: report.doughQueue,
    });
    assert.equal(queued.reduce((sum, lot) => sum + lot.pretzels, 0), 96);
  });

  it('schedulePool places the covered bake on 12/17, and on 12/16 when 12/17 has 15', () => {
    const pool = [{
      sku: MUSTACHE,
      left: 2,
      deliveryDate: DELIVERY,
      orders: ['HandleBar'],
      coveredBake: true,
      doughLots: hb.doughLots,
    }];
    const open = schedulePoolPlaceCovered({}, pool.map((item) => ({ ...item })), {
      today: TODAY,
      capacityForDay: () => 16,
    });
    assert.equal(open['2026-12-17'][0].batches, 2);
    assert.equal(open['2026-12-17'][0].lots[0].lot, '261211');
    const crowded = {
      '2026-12-17': [{
        sku: PLAIN, batches: 15, deliveryDates: [DELIVERY], orders: ['Other'],
      }],
    };
    schedulePoolPlaceCovered(crowded, pool.map((item) => ({ ...item, left: 2 })), {
      today: TODAY,
      capacityForDay: () => 16,
    });
    assert.equal(crowded['2026-12-17'].reduce((sum, item) => sum + item.batches, 0), 15);
    assert.equal(crowded['2026-12-16'][0].sku, MUSTACHE);
    assert.equal(crowded['2026-12-16'][0].batches, 2);
  });
});

describe('split rows in the scheduler', () => {
  it('does not let a Christkindl row consume HandleBar left when sku and date match', () => {
    const pool = [
      {
        id: 'ck',
        sku: MUSTACHE,
        deliveryDate: DELIVERY,
        left: 2,
        orders: ['Christkindlmarkt'],
      },
      {
        id: 'hb',
        sku: MUSTACHE,
        deliveryDate: DELIVERY,
        left: 2,
        coveredBake: true,
        orders: ['HandleBar'],
        doughLots: [{ lot: '261211', shapeDate: SHAPE, pretzels: 96 }],
      },
    ];
    const christkindl = findPoolItem(pool, { id: 'ck', sku: MUSTACHE, deliveryDate: DELIVERY });
    christkindl.left -= 2;
    assert.equal(pool[0].left, 0);
    assert.equal(pool[1].left, 2);
    assert.equal(findPoolItem(pool, { sku: MUSTACHE, deliveryDate: DELIVERY }), null);
    const placed = schedulePoolPlaceCovered({}, pool, {
      today: TODAY,
      capacityForDay: () => 16,
    });
    assert.equal(pool[1].left, 0);
    assert.equal(placed['2026-12-17'][0].orders[0], 'HandleBar');
    assert.equal(placed['2026-12-17'][0].batches, 2);
  });

  it('splits a same-day BUFFER line off the customer and covers the customer', () => {
    const items = {
      [MUSTACHE]: [{
        sku: MUSTACHE,
        deliveryDate: DELIVERY,
        orders: ['BUFFER', 'HandleBar'],
        shapeLeftP: 192,
        bfpLeftP: 192,
        portions: [
          { customer: 'BUFFER', shapePretzels: 96, bfpPretzels: 96 },
          { customer: 'HandleBar', shapePretzels: 96, bfpPretzels: 96 },
        ],
      }],
    };
    applyDoughCover(items, [{
      sku: MUSTACHE, lot: '261211', shapeDate: SHAPE, pretzels: 96,
    }], TODAY);
    const buffer = items[MUSTACHE].find((item) => item.orders[0] === 'BUFFER');
    const customer = items[MUSTACHE].find((item) => item.orders[0] === 'HandleBar');
    assert.equal(buffer.shapeLeftP, 96);
    assert.equal(buffer.coveredBake, false);
    assert.equal(customer.shapeLeftP, 0);
    assert.equal(customer.coveredBake, true);
    assert.equal(customer.doughLots[0].pretzels, 96);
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
    assert.match(html, /netUnbakedLots\(/);
    assert.match(html, /applyDoughCover\(bySkuItems, doughLots, todayStr\)/);
    assert.match(html, /isChristkindlCustomer\(p\.customer\)/);
    assert.match(html, /isBufferName\(p\.customer\)/);
    assert.match(html, /findPoolItem\(pool, a\)/);
    assert.match(html, /schedulePoolPlaceCovered\(sched, pool/);
    assert.match(html, /!p\.coveredBake/);
    assert.match(html, /pendingBakeQuantities\(/);
    assert.match(html, /shapePlanCounts\(/);
    const staff = html.slice(
      html.indexOf('function renderStaffDay'),
      html.indexOf('function renderWorkerDayView'),
    );
    assert.equal(staff.includes('item.origP'), false);
  });
});

function lotsFrom(logs, deliveries = [], traySize = () => 0) {
  const report = getInventoryReport({
    productionLogs: logs,
    productionState: {},
    allDeliveries: deliveries,
    skuAliases: {},
    latestInventoryTs: null,
    getBatchSize: batchSize,
    getTraySize: traySize,
  });
  return {
    report,
    lots: netUnbakedLots({
      productionLogs: logs,
      doughQueue: report.doughQueue,
      getBatchSize: batchSize,
    }),
  };
}

describe('counted dough and dough that already left', () => {
  it('keeps a count when nothing is logged after it', () => {
    const { report, lots } = lotsFrom([
      {
        action: 'shape_done',
        date: '2026-12-09',
        lot: '261209',
        timeStamp: '2026-12-09T18:00:00.000Z',
        completions: JSON.stringify([{ sku: MUSTACHE, batches: 2 }]),
      },
      {
        action: 'inventory',
        date: '2026-12-10',
        timeStamp: '2026-12-10T18:00:00.000Z',
        snapshots: JSON.stringify([{
          sku: MUSTACHE, coldFerment: 96, frozen: 0, onHand: 0,
        }]),
      },
    ]);
    assert.equal(report.effective.coldFerment[MUSTACHE], 96);
    assert.equal(lots.reduce((sum, lot) => sum + lot.pretzels, 0), 96);
  });

  it('drops dough a shape-only delivery already took', () => {
    const { report, lots } = lotsFrom([
      {
        action: 'shape_done',
        date: SHAPE,
        lot: '261211',
        timeStamp: '2026-12-11T20:00:00.000Z',
        completions: JSON.stringify([{ sku: MUSTACHE, batches: 2 }]),
      },
    ], [{
      deliveryId: 'foh-1',
      customer: 'FOH Placeholder',
      date: SHAPE,
      status: 'delivered',
      _shapeOnly: true,
      _confirmedAt: '2026-12-11T22:00:00.000Z',
      lineItems: JSON.stringify([{ sku: MUSTACHE, quantity: 48 }]),
    }]);
    assert.equal(report.effective.coldFerment[MUSTACHE], 48);
    assert.equal(lots.reduce((sum, lot) => sum + lot.pretzels, 0), 48);
    assert.equal(lots[0].lot, '261211');
  });

  it('drops dough a front-of-house transfer already took', () => {
    const { report, lots } = lotsFrom([
      {
        action: 'shape_done',
        date: SHAPE,
        lot: '261211',
        timeStamp: '2026-12-11T20:00:00.000Z',
        completions: JSON.stringify([{ sku: MUSTACHE, batches: 2 }]),
      },
      {
        action: 'foh_transfer',
        timeStamp: '2026-12-11T21:00:00.000Z',
        transfers: JSON.stringify([{ sku: MUSTACHE, sheets: 12 }]),
      },
    ], [], (sku) => (sku === MUSTACHE ? 4 : 0));
    assert.equal(report.effective.coldFerment[MUSTACHE], 48);
    assert.equal(lots.reduce((sum, lot) => sum + lot.pretzels, 0), 48);
  });

  it('drops dough a front-of-house sale already took', () => {
    const { report, lots } = lotsFrom([
      {
        action: 'shape_done',
        date: SHAPE,
        lot: '261211',
        timeStamp: '2026-12-11T20:00:00.000Z',
        completions: JSON.stringify([{ sku: MUSTACHE, batches: 2 }]),
      },
      {
        action: 'foh_sale',
        date: SHAPE,
        timeStamp: '2026-12-11T21:00:00.000Z',
        completions: JSON.stringify([{ sku: MUSTACHE, units: 48 }]),
      },
    ]);
    assert.equal(report.effective.coldFerment[MUSTACHE], 48);
    assert.equal(lots.reduce((sum, lot) => sum + lot.pretzels, 0), 48);
  });
});

describe('split ids and schedulePool', () => {
  it('gives each split part the id the page would generate', () => {
    const parts = splitChristkindlItem({
      id: `${DELIVERY}|${MUSTACHE}|Christkindlmarkt+HandleBar`,
      sku: MUSTACHE,
      deliveryDate: DELIVERY,
      shapeLeftP: 192,
      bfpLeftP: 192,
      portions: [
        { customer: 'Christkindlmarkt', shapePretzels: 96, bfpPretzels: 96 },
        { customer: 'HandleBar', shapePretzels: 96, bfpPretzels: 96 },
      ],
    });
    assert.equal(parts[0].id, `${DELIVERY}|${MUSTACHE}|HandleBar`);
    assert.equal(parts[1].id, `${DELIVERY}|${MUSTACHE}|Christkindlmarkt`);
    assert.notEqual(parts[0].id, parts[1].id);
  });

  it('flags the bake over capacity when no open day can hold the whole run', () => {
    const sched = {
      '2026-12-15': [{ sku: PLAIN, batches: 15 }],
      '2026-12-16': [{ sku: PLAIN, batches: 15 }],
      '2026-12-17': [{ sku: PLAIN, batches: 15 }],
    };
    const pool = [{
      sku: MUSTACHE,
      left: 2,
      deliveryDate: DELIVERY,
      orders: ['HandleBar'],
      coveredBake: true,
      doughLots: [{ lot: '261211', shapeDate: SHAPE, pretzels: 96 }],
    }];
    schedulePoolPlaceCovered(sched, pool, { today: TODAY, capacityForDay: () => 16 });
    const row = sched['2026-12-17'].find((item) => item.sku === MUSTACHE);
    assert.equal(pool[0].left, 0);
    assert.equal(row.batches, 2);
    assert.equal(row.overCapacity, true);
    assert.equal(row.overloaded, true);
  });

  it('runs schedulePool with the ids the page generates', () => {
    const html = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');
    const start = html.indexOf('function schedulePool(pool, type, ctx = null)');
    const end = html.indexOf('// Schedule shape FIRST', start);
    const src = html.slice(start, end);
    const today = new Date(Date.UTC(2026, 11, 11));
    const sandbox = {
      SCHEDULE_LOOKAHEAD: 14,
      SHAPE_MAX_LEAD,
      BFP_MAX_LEAD,
      today,
      todayStr: TODAY,
      productionState: {},
      toDateStr: (date) => date.toISOString().slice(0, 10),
      addDays: (date, n) => {
        const next = new Date(date);
        next.setUTCDate(next.getUTCDate() + n);
        return next;
      },
      daysBetween: (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000),
      isClosedDay,
      getBatchSize: batchSize,
      getWorkers: () => 2,
      batchesPerWorker: () => 8,
      orderBfpAllocation,
      sortPriorityCustomersFirst,
      holdCoveredDough,
      releaseHeldDough,
      findPoolItem,
      schedulePoolPlaceCovered,
    };
    runInNewContext(`${src}\nthis.api = schedulePool;`, sandbox);
    const pageId = (date, sku, customers) => `${date}|${sku}|${customers.join('+')}`;
    const pool = [
      {
        id: pageId(DELIVERY, PLAIN, ['Other']),
        sku: PLAIN,
        left: 15,
        deliveryDate: DELIVERY,
        window: { start: '2026-12-17', end: '2026-12-17' },
        orders: ['Other'],
        coveredBake: false,
      },
      {
        id: pageId(DELIVERY, MUSTACHE, ['Christkindlmarkt']),
        sku: MUSTACHE,
        left: 2,
        deliveryDate: DELIVERY,
        window: { start: '2026-12-15', end: '2026-12-15' },
        orders: ['Christkindlmarkt'],
        coveredBake: false,
      },
      {
        id: pageId(DELIVERY, MUSTACHE, ['HandleBar']),
        sku: MUSTACHE,
        left: 2,
        deliveryDate: DELIVERY,
        window: { start: '2026-12-15', end: '2026-12-17' },
        orders: ['HandleBar'],
        coveredBake: true,
        doughLots: [{ lot: '261211', shapeDate: SHAPE, pretzels: 96 }],
      },
    ];
    const sched = sandbox.api(pool, 'bfp', null);
    assert.equal(pool[1].left, 0);
    assert.equal(pool[2].left, 0);
    assert.equal(sched['2026-12-17'].reduce((sum, item) => sum + item.batches, 0), 15);
    const bake = sched['2026-12-16'].find((item) => item.sku === MUSTACHE);
    assert.equal(bake.batches, 2);
    assert.equal(bake.orders[0], 'HandleBar');
    assert.equal(bake.overCapacity, false);
  });
});

function mustacheShape(ts, batches, extra) {
  const entry = { sku: MUSTACHE, batches };
  if (extra) entry.extra = 1;
  return {
    action: 'shape_done',
    date: SHAPE,
    lot: '261211',
    timeStamp: ts,
    completions: JSON.stringify([entry]),
  };
}

describe('12/11 mustache log with the 20:53 double tap', () => {
  const logs = [
    {
      action: 'inventory',
      date: '2026-12-10',
      timeStamp: '2026-12-10T20:51:13.428Z',
      snapshots: JSON.stringify([{
        sku: MUSTACHE, coldFerment: 0, frozen: 0, onHand: 0,
      }]),
    },
    {
      action: 'bfp_done',
      date: SHAPE,
      lot: '261211',
      timeStamp: '2026-12-11T16:56:28.563Z',
      completions: JSON.stringify([{ sku: MUSTACHE, batches: 2 }]),
    },
    mustacheShape('2026-12-11T19:13:03.970Z', 1),
    mustacheShape('2026-12-11T19:13:13.740Z', 1),
    mustacheShape('2026-12-11T19:13:14.087Z', 1),
    mustacheShape('2026-12-11T19:14:18.800Z', 1),
    mustacheShape('2026-12-11T19:15:32.353Z', -1),
    mustacheShape('2026-12-11T19:15:37.620Z', -1),
    mustacheShape('2026-12-11T20:00:08.769Z', -1),
    mustacheShape('2026-12-11T20:00:11.011Z', -1),
    mustacheShape('2026-12-11T20:19:32.176Z', 1),
    mustacheShape('2026-12-11T20:19:58.072Z', 1, true),
    mustacheShape('2026-12-11T20:53:15.734Z', 1),
    mustacheShape('2026-12-11T20:53:16.096Z', 1),
    mustacheShape('2026-12-11T20:53:24.446Z', -1),
  ];
  const deliveries = [
    {
      deliveryId: 'today-hb',
      customer: 'HandleBar',
      date: SHAPE,
      status: 'delivered',
      _confirmedAt: '2026-12-11T18:19:37.325Z',
      lineItems: JSON.stringify([{ sku: MUSTACHE, quantity: 96 }]),
    },
    {
      deliveryId: 'fri-hb',
      customer: 'HandleBar',
      date: DELIVERY,
      status: 'scheduled',
      lineItems: JSON.stringify([{ sku: MUSTACHE, quantity: 96 }]),
    },
    {
      deliveryId: 'next-hb',
      customer: 'HandleBar',
      date: '2026-12-23',
      status: 'scheduled',
      lineItems: JSON.stringify([{ sku: MUSTACHE, quantity: 96 }]),
    },
  ];

  it('keeps five shaped plain batches on the card when two are still planned', () => {
    const plain = '10oz plain';
    const plainLogs = [
      {
        action: 'shape_done',
        date: SHAPE,
        lot: '261211',
        timeStamp: '2026-12-11T18:00:00.000Z',
        completions: JSON.stringify([{ sku: plain, batches: 5 }]),
      },
      {
        action: 'bfp_done',
        date: SHAPE,
        lot: '261211',
        timeStamp: '2026-12-11T22:00:00.000Z',
        completions: JSON.stringify([{ sku: plain, batches: 1 }]),
      },
    ];
    const plainOrders = [
      {
        deliveryId: 'plain-early',
        customer: 'Shop',
        date: '2026-12-14',
        status: 'scheduled',
        lineItems: JSON.stringify([{ sku: plain, quantity: 96 }]),
      },
      {
        deliveryId: 'plain-mid',
        customer: 'Shop',
        date: '2026-12-16',
        status: 'scheduled',
        lineItems: JSON.stringify([{ sku: plain, quantity: 96 }]),
      },
      {
        deliveryId: 'plain-fri',
        customer: 'Shop',
        date: DELIVERY,
        status: 'scheduled',
        lineItems: JSON.stringify([{ sku: plain, quantity: 96 }]),
      },
      {
        deliveryId: 'plain-later',
        customer: 'Shop',
        date: '2026-12-23',
        status: 'scheduled',
        lineItems: JSON.stringify([{ sku: plain, quantity: 96 }]),
      },
    ];
    const demand = shapeWindowDemand({
      deliveries: plainOrders, sku: plain, day: SHAPE,
    });
    assert.equal(demand, 288);
    const carry = carryForwardBatches({
      productionLogs: plainLogs,
      sku: plain,
      date: SHAPE,
      batchSize: 48,
      demandPretzels: demand,
    });
    assert.equal(carry, 0);
    assert.deepEqual(shapePlanCounts({
      scheduledNeed: 2,
      loggedBatches: 5,
      extraBatches: 0,
      carryBatches: carry,
    }), { total: 7, made: 5, left: 2 });
  });

  it('keeps one regular on today\'s card and carries the double tap forward', () => {
    const demand = shapeWindowDemand({
      deliveries, sku: MUSTACHE, day: SHAPE,
    });
    assert.equal(demand, 96);
    const carry = carryForwardBatches({
      productionLogs: logs,
      sku: MUSTACHE,
      date: SHAPE,
      batchSize: 48,
      demandPretzels: demand,
    });
    assert.equal(carry, 1);
    const logged = logs
      .filter((row) => row.action === 'shape_done')
      .reduce((sum, row) => sum + JSON.parse(row.completions)[0].batches, 0);
    const extra = extraBatchesBySku(logs, { action: 'shape_done', date: SHAPE })[MUSTACHE];
    assert.equal(logged, 3);
    assert.equal(extra, 1);
    assert.deepEqual(shapePlanCounts({
      scheduledNeed: 0,
      loggedBatches: logged,
      extraBatches: extra,
      carryBatches: carry,
    }), { total: 1, made: 1, left: 0 });
  });

  it('covers HandleBar 12/18 and leaves the next order one batch short', () => {
    const { report, lots } = lotsFrom(logs, deliveries);
    assert.equal(report.effective.coldFerment[MUSTACHE], 144);
    const mustache = lots.filter((lot) => lot.sku === MUSTACHE);
    assert.equal(mustache.reduce((sum, lot) => sum + lot.pretzels, 0), 144);
    const items = {
      [MUSTACHE]: [
        {
          sku: MUSTACHE,
          deliveryDate: DELIVERY,
          orders: ['HandleBar'],
          portions: [{ customer: 'HandleBar', shapePretzels: 96, bfpPretzels: 96 }],
          shapeLeftP: 96,
          bfpLeftP: 96,
          pretzels: 96,
        },
        {
          sku: MUSTACHE,
          deliveryDate: '2026-12-23',
          orders: ['HandleBar'],
          portions: [{ customer: 'HandleBar', shapePretzels: 96, bfpPretzels: 96 }],
          shapeLeftP: 96,
          bfpLeftP: 96,
          pretzels: 96,
        },
      ],
    };
    applyDoughCover(items, mustache, TODAY);
    const friday = items[MUSTACHE].find((item) => item.deliveryDate === DELIVERY);
    const next = items[MUSTACHE].find((item) => item.deliveryDate === '2026-12-23');
    assert.equal(friday.shapeLeftP, 0);
    assert.equal(friday.coveredBake, true);
    assert.equal(friday.doughLots[0].lot, '261211');
    assert.equal(friday.doughLots[0].pretzels, 96);
    assert.equal(next.shapeLeftP, 48);
    assert.equal(Math.ceil(next.shapeLeftP / 48), 1);
  });

  it('the shape card passes carry-forward batches into the plan', () => {
    const html = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');
    assert.match(html, /carryForwardBatches\(/);
    assert.match(html, /carryBatches: carryForShape\(type, dateStr, d\.sku\)/);
    assert.match(html, /dough-cover\.js\?v=2026-12-12-shape-pool/);
  });
});
