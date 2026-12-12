/* eslint-env node */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  applyDoughCover,
  bakeDateForLot,
  batchesThatFitBakeCap,
  findPoolItem,
  holdCoveredDough,
  netUnbakedLots,
  releaseHeldDough,
  schedulePoolPlaceCovered,
  shapeWindowForDelivery,
} from './dough-cover.js';
import {
  DOUGH_AGE_FAIL_DAYS,
  DOUGH_AGE_WARN_DAYS,
  getInventoryReport,
  isClosedDay,
} from './inventory.js';
import { orderBfpAllocation, sortPriorityCustomersFirst } from './priority-customers.js';

const TWIST = '4oz twist plain';
const TODAY = '2026-12-12';
const SYSCO = '2026-12-22';
// Live dpc-log GET, delivery 1b59a783, Sysco Intermountain, read on 2026-12-12.
const SYSCO_PLAIN = 2840;
const SYSCO_BBK = 1280;
const TWIST_BATCH = 108;

function pageSchedulePool() {
  const html = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');
  const start = html.indexOf('function schedulePool(pool, type, ctx = null)');
  const end = html.indexOf('// Schedule shape FIRST', start);
  const src = html.slice(start, end);
  const today = new Date(Date.UTC(2026, 11, 12));
  const sandbox = {
    SCHEDULE_LOOKAHEAD: 14,
    SHAPE_MAX_LEAD: 7,
    BFP_MAX_LEAD: 3,
    today,
    todayStr: TODAY,
    productionState: {
      '2026-12-12': { shapeDone: [{ sku: '7oz plain', batches: 3 }] },
    },
    toDateStr: (date) => date.toISOString().slice(0, 10),
    addDays: (date, n) => {
      const next = new Date(date);
      next.setUTCDate(next.getUTCDate() + n);
      return next;
    },
    daysBetween: (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000),
    isClosedDay,
    getBatchSize: () => TWIST_BATCH,
    getWorkers: () => 2,
    batchesPerWorker: () => 5,
    orderBfpAllocation,
    sortPriorityCustomersFirst,
    holdCoveredDough,
    releaseHeldDough,
    findPoolItem,
    schedulePoolPlaceCovered,
    batchesThatFitBakeCap,
  };
  runInNewContext(`${src}\nthis.api = schedulePool;`, sandbox);
  return sandbox.api;
}

describe('shape ahead of the old 7-day cap', () => {
  it('shapes a delivery more than 7 days out when today has room', () => {
    const window = shapeWindowForDelivery(SYSCO, TODAY);
    assert.equal(window.start, TODAY);
    assert.equal(window.end, SYSCO);
    const ahead = Math.round((Date.parse(`${SYSCO}T00:00:00Z`) - Date.parse(`${TODAY}T00:00:00Z`)) / 86400000);
    assert.ok(ahead > 7);
    const schedule = pageSchedulePool();
    const pool = [{
      id: `${SYSCO}|${TWIST}|Sysco Intermountain`,
      sku: TWIST,
      left: Math.ceil(SYSCO_PLAIN / TWIST_BATCH),
      deliveryDate: SYSCO,
      window,
      orders: ['Sysco Intermountain'],
      coveredBake: false,
    }];
    const sched = schedule(pool, 'shape', null);
    const todayBatches = (sched[TODAY] || [])
      .filter((item) => item.sku === TWIST)
      .reduce((sum, item) => sum + item.batches, 0);
    // 2 dough people × 5 batches, minus the 3 already shaped today.
    assert.equal(todayBatches, 7);
    assert.equal(pool[0].placed[0].day, TODAY);
    assert.equal(SYSCO_BBK, 1280);
  });

  it('bakes within 4 days of shaping and not after delivery', () => {
    const days = ['2026-12-20', '2026-12-21', '2026-12-22'];
    days.forEach((day) => assert.equal(isClosedDay(day), false));
    assert.equal(bakeDateForLot({
      shapeDate: '2026-12-20',
      deliveryDate: SYSCO,
      today: '2026-12-20',
    }), SYSCO);
    const late = bakeDateForLot({
      shapeDate: TODAY,
      deliveryDate: SYSCO,
      today: TODAY,
    });
    assert.equal(late, '2026-12-16');
    assert.ok(late <= '2026-12-16');
    assert.ok(late <= SYSCO);
  });

  it('does not shape a run the 4-day bake window cannot hold', () => {
    const full = {};
    ['2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16'].forEach((day) => {
      full[day] = 16;
    });
    const blocked = batchesThatFitBakeCap({
      shapeDate: TODAY,
      deliveryDate: SYSCO,
      batches: 2,
      bakesOnDay: full,
      today: TODAY,
    });
    assert.equal(blocked.batches, 0);
    const open = batchesThatFitBakeCap({
      shapeDate: TODAY,
      deliveryDate: SYSCO,
      batches: 2,
      bakesOnDay: {},
      today: TODAY,
    });
    assert.equal(open.batches, 2);
    Object.values(open.reserve).forEach((used) => assert.ok(used <= 16));
  });

  it('gives the earliest delivery the spare shaping slot', () => {
    const schedule = pageSchedulePool();
    const pool = [
      {
        id: 'later',
        sku: TWIST,
        left: 20,
        deliveryDate: SYSCO,
        window: { start: TODAY, end: SYSCO },
        orders: ['Sysco Intermountain'],
        coveredBake: false,
      },
      {
        id: 'sooner',
        sku: TWIST,
        left: 5,
        deliveryDate: '2026-12-15',
        window: { start: TODAY, end: '2026-12-15' },
        orders: ['Twisted Sugar'],
        coveredBake: false,
      },
    ];
    // Cap is 10, and 3 are already done, so 7 remain. The 12/15 order is first.
    schedule(pool, 'shape', null);
    const sooner = pool.find((item) => item.id === 'sooner');
    const later = pool.find((item) => item.id === 'later');
    assert.equal(sooner.left, 0);
    assert.equal(sooner.placed[0].day, TODAY);
    assert.equal(sooner.placed[0].batches, 5);
    assert.equal(later.placed[0].day, TODAY);
    assert.equal(later.placed[0].batches, 2);
  });
});

describe('lot 261212 extra twist', () => {
  it('bakes the extra by 12/16 even though the order is not fully covered', () => {
    const logs = [{
      action: 'shape_done',
      date: TODAY,
      lot: '261212',
      timeStamp: '2026-12-12T18:00:00.000Z',
      completions: JSON.stringify([{ sku: TWIST, batches: 2, extra: 1 }]),
    }];
    const report = getInventoryReport({
      productionLogs: logs,
      productionState: {},
      allDeliveries: [],
      skuAliases: {},
      latestInventoryTs: null,
      getBatchSize: () => TWIST_BATCH,
    });
    const lots = netUnbakedLots({
      productionLogs: logs,
      doughQueue: report.doughQueue,
      getBatchSize: () => TWIST_BATCH,
    }).filter((lot) => lot.sku === TWIST);
    assert.equal(lots[0].lot, '261212');
    assert.equal(lots[0].shapeDate, TODAY);
    assert.equal(lots[0].pretzels, 2 * TWIST_BATCH);
    const items = {
      [TWIST]: [{
        sku: TWIST,
        deliveryDate: SYSCO,
        orders: ['Sysco Intermountain'],
        portions: [{ customer: 'Sysco Intermountain', shapePretzels: SYSCO_PLAIN, bfpPretzels: SYSCO_PLAIN }],
        shapeLeftP: SYSCO_PLAIN,
        bfpLeftP: SYSCO_PLAIN,
        pretzels: SYSCO_PLAIN,
        bfpWindow: { start: '2026-12-19', end: '2026-12-21' },
      }],
    };
    applyDoughCover(items, lots, TODAY);
    const order = items[TWIST][0];
    assert.ok(order.shapeLeftP > 0);
    assert.equal(order.coveredBake, false);
    assert.equal(order.earlyBakePretzels, 216);
    assert.equal(order.earlyBakeWindow.end, '2026-12-16');
    assert.ok(order.earlyBakeWindow.end < '2026-12-19');
    const placed = schedulePoolPlaceCovered({}, [{
      sku: TWIST,
      left: 2,
      deliveryDate: SYSCO,
      orders: ['Sysco Intermountain'],
      coveredBake: true,
      doughLots: lots,
    }], { today: TODAY, capacityForDay: () => 16 });
    const bakeDay = Object.keys(placed).find((day) => (
      placed[day].some((item) => item.sku === TWIST)
    ));
    assert.equal(bakeDay, '2026-12-16');
    assert.ok(bakeDay <= '2026-12-16');
  });
});

describe('dough freshness', () => {
  it('warns at 3 days and is past due at 4', () => {
    assert.equal(DOUGH_AGE_WARN_DAYS, 3);
    assert.equal(DOUGH_AGE_FAIL_DAYS, 4);
    const now = Date.now();
    const shaped = (sku, days) => ({
      action: 'shape_done',
      date: TODAY,
      lot: '261212',
      timeStamp: new Date(now - (days * 86400000)).toISOString(),
      completions: JSON.stringify([{ sku, batches: 1 }]),
    });
    const result = getInventoryReport({
      productionLogs: [
        shaped(TWIST, 2.2),
        shaped('4oz twist bbk', 3.2),
        shaped('4oz twist spicy bee', 4.2),
      ],
      productionState: {},
      allDeliveries: [],
      skuAliases: {},
      latestInventoryTs: null,
      getBatchSize: () => TWIST_BATCH,
    });
    const bySku = {};
    result.alerts.agingDough.forEach((row) => { bySku[row.sku] = row; });
    assert.equal(bySku[TWIST], undefined);
    assert.equal(bySku['4oz twist bbk'].critical, false);
    assert.ok(bySku['4oz twist bbk'].ageDays >= 3);
    assert.equal(bySku['4oz twist spicy bee'].critical, true);
    assert.ok(bySku['4oz twist spicy bee'].ageDays >= 4);
  });
});
