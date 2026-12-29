/* eslint-env node */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  applyDoughCover,
  assignBakeWindows,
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
  BATCH_SIZES,
  BFP_MAX_LEAD,
  BFP_MIN_LEAD,
  CLOSED_DAY_PRODUCTION,
  DIP_CONFIG,
  DOUGH_AGE_FAIL_DAYS,
  DOUGH_AGE_WARN_DAYS,
  FOH_SKUS,
  SHAPE_MAX_LEAD,
  SHAPE_MIN_LEAD,
  TRAY_SIZES,
  closedDayPlanForOrder,
  getInventoryReport,
  isBufferName,
  isChristkindlCustomer,
  isClosedDay,
  isDiscontinuedDipSku,
  isDiscontinuedPretzelSku,
  openProductionDates,
  relocateClosedMakeDay,
  resolveDeliveries,
  resolveProductionLogs,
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
    assert.equal(window.end, '2026-12-21');
    assert.ok(window.end < SYSCO);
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
    }), '2026-12-21');
    assert.ok(SYSCO > '2026-12-21');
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

function addDaysIso(iso, n) {
  const [year, month, day] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}

function runPlanner(logs, deliveryRows) {
  const html = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');
  const start = html.indexOf('  function buildOptimalSchedule()');
  const end = html.indexOf('  function getTeamStatus', start);
  const src = html.slice(start, end);
  const resolved = resolveProductionLogs(logs);
  const {
    skuConfig, state, skuAliases, deferrals, latestInventoryTs,
  } = resolved;
  const allDeliveries = resolveDeliveries(deliveryRows, { shapeOnlyEnabled: true, skuConfig });
  const getBatchSize = (sku) => (
    (skuConfig[sku] && skuConfig[sku].batchSize > 0 ? skuConfig[sku].batchSize : 0)
    || BATCH_SIZES[sku]
    || 0
  );
  const getTraySize = (sku) => (
    (skuConfig[sku] && skuConfig[sku].traySize > 0 ? skuConfig[sku].traySize : 0)
    || TRAY_SIZES[sku]
    || 0
  );
  class PlannerDate extends Date {
    constructor(...args) {
      if (args.length === 0) super('2026-12-12T18:00:00Z');
      else super(...args);
    }

    static now() {
      return Date.parse('2026-12-12T18:00:00Z');
    }
  }
  const sandbox = {
    Date: PlannerDate,
    dipPlanCache: new Map(),
    closedDayNotices: [],
    allDeliveries,
    productionLogs: logs,
    productionState: state,
    skuAliases,
    deferrals: deferrals || {},
    latestInventoryTs,
    skuConfig,
    SCHEDULE_LOOKAHEAD: 14,
    SHAPE_MIN_LEAD,
    SHAPE_MAX_LEAD,
    BFP_MIN_LEAD,
    BFP_MAX_LEAD,
    CLOSED_DAY_PRODUCTION,
    DIP_CONFIG,
    closedDayPlanForOrder,
    openProductionDates,
    isClosedDay,
    isBufferName,
    isChristkindlCustomer,
    relocateClosedMakeDay,
    isDiscontinuedDipSku,
    isDiscontinuedPretzelSku,
    isFOH: (sku) => (skuConfig[sku] ? skuConfig[sku].type === 'foh' : FOH_SKUS.has(String(sku).toLowerCase())),
    getBatchSize,
    getTraySize,
    getInventoryReport,
    applyDoughCover,
    assignBakeWindows,
    batchesThatFitBakeCap,
    findPoolItem,
    holdCoveredDough,
    netUnbakedLots,
    releaseHeldDough,
    schedulePoolPlaceCovered,
    shapeWindowForDelivery,
    orderBfpAllocation,
    sortPriorityCustomersFirst,
    today: new Date('2026-12-12T18:00:00Z'),
    toDateStr: (date) => date.toLocaleDateString('en-CA', { timeZone: 'America/Denver' }),
    parseDate: (iso) => {
      const [year, month, day] = iso.split('-').map(Number);
      return new Date(year, month - 1, day);
    },
    addDays: (date, n) => {
      const next = new Date(date);
      next.setDate(next.getDate() + n);
      return next;
    },
    getWorkers: () => 2,
    batchesPerWorker: (type) => (type === 'shape' ? 5 : 8),
    indexDipBatches: () => ({}),
    getInventoryReportLocal() {
      return getInventoryReport({
        productionLogs: logs,
        productionState: state,
        allDeliveries,
        skuAliases,
        latestInventoryTs,
        getBatchSize,
        getTraySize,
      });
    },
  };
  sandbox.daysBetween = (a, b) => Math.round(
    (sandbox.parseDate(b) - sandbox.parseDate(a)) / 86400000,
  );
  runInNewContext(`${src}\nthis.sched = buildOptimalSchedule();`, sandbox);
  return sandbox.sched;
}

const liveLogs = [
  {
    action: 'sku_config',
    sku: TWIST,
    batchSize: String(TWIST_BATCH),
    timeStamp: '2026-04-27T23:33:34.198Z',
  },
  {
    action: 'sku_config',
    sku: '10oz plain',
    batchSize: '48',
    timeStamp: '2026-04-27T23:33:34.198Z',
  },
  {
    action: 'shape_done',
    date: TODAY,
    lot: '261212',
    timeStamp: '2026-12-12T18:00:00.000Z',
    completions: JSON.stringify([{ sku: TWIST, batches: 2, extra: 1 }]),
  },
];

// Quantities from the live dpc-log GET on 2026-12-12, delivery 1b59a783.
const liveDeliveries = [
  {
    deliveryId: '1b59a783-437',
    customer: 'Sysco Intermountain',
    date: SYSCO,
    status: 'scheduled',
    lineItems: JSON.stringify([{
      sku: TWIST, quantity: SYSCO_PLAIN, caseSize: 40, caseCount: 71,
    }]),
  },
  {
    deliveryId: 'due-14',
    customer: 'Twisted Sugar',
    date: '2026-12-14',
    status: 'scheduled',
    lineItems: JSON.stringify([{ sku: '10oz plain', quantity: 48 }]),
  },
  {
    deliveryId: 'due-15',
    customer: 'Twisted Sugar',
    date: '2026-12-15',
    status: 'scheduled',
    lineItems: JSON.stringify([{ sku: '10oz plain', quantity: 48 }]),
  },
  {
    deliveryId: 'due-today',
    customer: 'Walk In',
    date: TODAY,
    status: 'scheduled',
    lineItems: JSON.stringify([{ sku: '10oz plain', quantity: 48 }]),
  },
];

describe('full schedule stays before delivery', () => {
  it('imports assignBakeWindows and splits a two-day shape into two bakes', () => {
    const bfp = [{
      id: 'order',
      shapeId: 'order',
      sku: TWIST,
      left: 6,
      deliveryDate: SYSCO,
      window: { start: TODAY, end: '2026-12-21' },
      coveredBake: false,
      orders: ['Sysco Intermountain'],
    }];
    const shape = [{
      id: 'order',
      placed: [
        { day: TODAY, batches: 4 },
        { day: '2026-12-13', batches: 2 },
      ],
    }];
    assignBakeWindows(bfp, shape, TODAY);
    assert.equal(bfp.length, 2);
    assert.equal(bfp[0].window.end, '2026-12-16');
    assert.equal(bfp[1].window.end, '2026-12-17');
    assert.ok(bfp.every((item) => item.window.end < SYSCO));
  });

  it('bakes the live partial extra through the page schedule, before delivery', () => {
    const sched = runPlanner(liveLogs, liveDeliveries);
    assert.ok((sched.overdue || []).some((row) => row.deliveryDate === TODAY));
    const bakes = [];
    Object.entries(sched.bfp || {}).forEach(([day, items]) => {
      items.forEach((item) => bakes.push({ day, ...item }));
    });
    const shapes = [];
    Object.entries(sched.shape || {}).forEach(([day, items]) => {
      items.forEach((item) => shapes.push({ day, ...item }));
    });
    const extraBake = bakes.find((item) => (
      item.lots && item.lots.some((lot) => lot.lot === '261212')
    ));
    assert.ok(extraBake);
    assert.ok(extraBake.day <= '2026-12-16');
    assert.ok(extraBake.day < SYSCO);
    const laterShape = shapes.find((item) => (
      item.day > TODAY && (item.deliveryDates || []).includes(SYSCO)
    ));
    assert.ok(laterShape);
    const dated = [...bakes, ...shapes];
    dated.forEach((item) => {
      (item.deliveryDates || []).forEach((delivery) => {
        assert.ok(item.day < delivery, `${item.sku} on ${item.day} for ${delivery}`);
      });
    });
    bakes.forEach((bake) => {
      (bake.deliveryDates || []).forEach((delivery) => {
        const shapeDays = [];
        (bake.lots || []).forEach((lot) => {
          if (lot.shapeDate) shapeDays.push(lot.shapeDate);
        });
        shapes.forEach((shape) => {
          if (shape.sku === bake.sku && (shape.deliveryDates || []).includes(delivery)) {
            shapeDays.push(shape.day);
          }
        });
        assert.ok(shapeDays.length > 0, bake.sku);
        const inWindow = shapeDays.some((shapeDay) => (
          bake.day >= shapeDay && bake.day <= addDaysIso(shapeDay, 4)
        ));
        assert.ok(inWindow, `${bake.sku} ${bake.day} from ${shapeDays.join(',')}`);
      });
    });
    assert.equal(shapes.some((item) => item.day === '2026-12-14' && (item.deliveryDates || []).includes('2026-12-14')), false);
    assert.equal(bakes.some((item) => item.day === '2026-12-15' && (item.deliveryDates || []).includes('2026-12-15')), false);
  });
});
