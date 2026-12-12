/* eslint-env node */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  ordersOnBakeDay,
  packDateSet,
  packoutPretzels,
  packsForSku,
  pendingBakeQuantities,
  previousCalendarDay,
  priorCompletions,
  shipOnlyCards,
} from './bfp-pack.js';
import { priorityBadgeText, sortPriorityCustomersFirst } from './priority-customers.js';

const TODAY = '2026-12-08';
const SATURDAY = '2026-12-12';
const SUNDAY = '2026-12-13';
const SYSCO_DATE = '2026-12-15'; // 7 days out from today
const PLAIN = '4oz twist plain';
const BBK = '4oz twist bbk';
const SPICY = '4oz twist spicy bee';
const CASE = 40;

function line(sku, caseCount) {
  return {
    sku,
    quantity: caseCount * CASE,
    caseSize: CASE,
    caseCount,
  };
}

function delivery({
  id, date, customer, status = 'scheduled', items, shapeOnly = false,
}) {
  return {
    deliveryId: id,
    date,
    customer,
    status,
    lineItems: JSON.stringify(items),
    _shapeOnly: shapeOnly,
  };
}

function totalCases(packs) {
  return packs.reduce((sum, row) => sum + (row.caseCount || 0), 0);
}

// Unconfirmed Twisted Sugar shipping today, and a Sysco order a week out.
// The bake cards for that Sysco order sit on Saturday (plain) and Sunday (BBK).
const twistedToday = delivery({
  id: 'ts-today',
  date: TODAY,
  customer: 'Twisted Sugar AZ',
  items: [line(PLAIN, 8), line(BBK, 4)],
});
const sysco = delivery({
  id: 'sysco',
  date: SYSCO_DATE,
  customer: 'Sysco',
  items: [line(PLAIN, 71), line(BBK, 32)],
});

describe('future bake cards do not list today\'s deliveries', () => {
  it('keeps the Saturday plain card at Sysco\'s 71 cases, not 71 + today\'s 8', () => {
    const dateSet = packDateSet(SATURDAY, TODAY, [SYSCO_DATE]);
    assert.equal(dateSet.has(TODAY), false);
    assert.equal(dateSet.has(SYSCO_DATE), true);
    const packs = packsForSku({
      deliveries: [twistedToday, sysco],
      dateSet,
      sku: PLAIN,
    });
    assert.deepEqual(packs.map((row) => row.customer), ['Sysco']);
    assert.equal(totalCases(packs), 71);
    assert.notEqual(totalCases(packs), 79);
  });

  it('keeps the Sunday BBK card at Sysco\'s 32 cases, not 32 + today\'s 4', () => {
    const dateSet = packDateSet(SUNDAY, TODAY, [SYSCO_DATE]);
    assert.equal(dateSet.has(TODAY), false);
    const packs = packsForSku({
      deliveries: [twistedToday, sysco],
      dateSet,
      sku: BBK,
    });
    assert.deepEqual(packs.map((row) => row.customer), ['Sysco']);
    assert.equal(totalCases(packs), 32);
    assert.notEqual(totalCases(packs), 36);
  });

  it('still adds today\'s deliveries when the card is for today', () => {
    const dateSet = packDateSet(TODAY, TODAY, [SYSCO_DATE]);
    assert.equal(dateSet.has(TODAY), true);
    assert.equal(dateSet.has(SYSCO_DATE), true);
    const packs = packsForSku({
      deliveries: [twistedToday, sysco],
      dateSet,
      sku: PLAIN,
    });
    assert.equal(totalCases(packs), 79);
  });
});

describe('today\'s covered orders still get a pack list', () => {
  const spicyToday = delivery({
    id: 'bee-today',
    date: TODAY,
    customer: 'Arena',
    items: [line(SPICY, 3)],
  });
  const deliveredPlain = delivery({
    id: 'ts-delivered',
    date: TODAY,
    customer: 'Twisted Sugar Saratoga Springs',
    status: 'delivered',
    items: [line(PLAIN, 5)],
  });
  const pickedUpBee = delivery({
    id: 'bee-picked',
    date: TODAY,
    customer: 'Rink',
    status: 'picked_up',
    items: [line(SPICY, 1)],
  });
  const cancelledBbk = delivery({
    id: 'bbk-cancel',
    date: TODAY,
    customer: 'Mall',
    status: 'cancelled',
    items: [line(BBK, 2)],
  });
  const shapeOnlyPlain = delivery({
    id: 'catering-plain',
    date: TODAY,
    customer: 'FOH Placeholder',
    items: [line(PLAIN, 6)],
    shapeOnly: true,
  });
  const deliveries = [
    twistedToday,
    sysco,
    spicyToday,
    deliveredPlain,
    pickedUpBee,
    cancelledBbk,
    shapeOnlyPlain,
  ];

  function cardsFor(existingSkus = []) {
    return shipOnlyCards({
      type: 'bfp',
      dateStr: TODAY,
      todayStr: TODAY,
      deliveries,
      existingSkus,
      skuAliases: {},
    });
  }

  it('adds a zero-work card per SKU that ships today and has no bake card', () => {
    const cards = cardsFor();
    assert.deepEqual(cards.map((card) => card.sku).sort(), [BBK, PLAIN, SPICY].sort());
    cards.forEach((card) => {
      assert.equal(card.needBatches, 0);
      assert.equal(card.madeBatches, 0);
      assert.equal(card.shipOnly, true);
      assert.deepEqual(card.deliveryDates, [TODAY]);
    });

    const plain = cards.find((card) => card.sku === PLAIN);
    const bbk = cards.find((card) => card.sku === BBK);
    const spicy = cards.find((card) => card.sku === SPICY);
    const plainPacks = packsForSku({
      deliveries,
      dateSet: packDateSet(TODAY, TODAY, plain.deliveryDates),
      sku: PLAIN,
    });
    const bbkPacks = packsForSku({
      deliveries,
      dateSet: packDateSet(TODAY, TODAY, bbk.deliveryDates),
      sku: BBK,
    });
    const spicyPacks = packsForSku({
      deliveries,
      dateSet: packDateSet(TODAY, TODAY, spicy.deliveryDates),
      sku: SPICY,
    });
    assert.equal(totalCases(plainPacks), 8);
    assert.equal(totalCases(bbkPacks), 4);
    assert.equal(totalCases(spicyPacks), 3);
    assert.deepEqual(spicyPacks.map((row) => row.customer), ['Arena']);
    assert.equal(plainPacks.some((row) => row.customer === 'Sysco'), false);
    assert.equal(plain.orders.includes('Twisted Sugar AZ'), true);
    assert.equal(plain.orders.includes('Twisted Sugar Saratoga Springs'), false);
    assert.equal(plain.orders.includes('FOH Placeholder'), false);
  });

  it('drops delivered, picked up, and cancelled orders', () => {
    const packs = packsForSku({
      deliveries,
      dateSet: packDateSet(TODAY, TODAY, [TODAY]),
      sku: PLAIN,
    });
    assert.deepEqual(packs.map((row) => row.customer), ['Twisted Sugar AZ']);
    assert.equal(totalCases(packs), 8);
    const spicy = packsForSku({
      deliveries,
      dateSet: packDateSet(TODAY, TODAY, [TODAY]),
      sku: SPICY,
    });
    assert.deepEqual(spicy.map((row) => row.customer), ['Arena']);
    assert.equal(shipOnlyCards({
      type: 'bfp',
      dateStr: TODAY,
      todayStr: TODAY,
      deliveries: [deliveredPlain],
      existingSkus: [],
    }).length, 0);
  });

  it('does not add a second card when that SKU already has one', () => {
    const cards = cardsFor([PLAIN]);
    assert.equal(cards.some((card) => card.sku === PLAIN), false);
    assert.equal(cards.some((card) => card.sku === BBK), true);
    assert.equal(cards.some((card) => card.sku === SPICY), true);
  });

  it('is only for today\'s bake tab', () => {
    assert.deepEqual(shipOnlyCards({
      type: 'bfp',
      dateStr: SATURDAY,
      todayStr: TODAY,
      deliveries,
      existingSkus: [],
    }), []);
    assert.deepEqual(shipOnlyCards({
      type: 'shape',
      dateStr: TODAY,
      todayStr: TODAY,
      deliveries,
      existingSkus: [],
    }), []);
  });
});

describe('Twisted Sugar pack rows', () => {
  it('tags Twisted Sugar and sorts those rows first', () => {
    const arena = delivery({
      id: 'arena-plain',
      date: TODAY,
      customer: 'Arena',
      items: [line(PLAIN, 2)],
    });
    const packs = packsForSku({
      deliveries: [arena, twistedToday],
      dateSet: packDateSet(TODAY, TODAY, [TODAY]),
      sku: PLAIN,
    });
    packs.sort((a, b) => (
      (a.date || '').localeCompare(b.date || '')
      || a.customer.localeCompare(b.customer)
    ));
    const ordered = sortPriorityCustomersFirst(packs);
    assert.deepEqual(ordered.map((row) => row.customer), ['Twisted Sugar AZ', 'Arena']);
    assert.equal(
      priorityBadgeText(ordered[0], 'en'),
      'Priority: Twisted Sugar - deliver first',
    );
    assert.equal(priorityBadgeText(ordered[1], 'en'), '');
    assert.equal(totalCases(ordered), 10);
  });
});

describe('prior-day completion cue', () => {
  it('uses the previous calendar day only', () => {
    assert.equal(previousCalendarDay(TODAY), '2026-12-07');
    assert.equal(previousCalendarDay('2026-03-01'), '2026-02-28');
    assert.equal(previousCalendarDay('2026-01-01'), '2025-12-31');
    const state = {
      '2026-12-03': { bfpDone: [{ sku: PLAIN, batches: 177 }] },
      '2026-12-06': { bfpDone: [{ sku: PLAIN, batches: 9 }] },
      '2026-12-07': {
        bfpDone: [
          { sku: PLAIN, batches: 0 },
          { sku: PLAIN, batches: 2 },
          { sku: BBK, batches: 1 },
        ],
        shapeDone: [{ sku: PLAIN, batches: 40 }],
      },
      '2026-12-08': { bfpDone: [{ sku: PLAIN, batches: 4 }] },
      '2026-12-09': { bfpDone: [{ sku: PLAIN, batches: 5 }] },
    };
    const { priorBySku, priorLatestDate } = priorCompletions(state, TODAY, 'bfpDone');
    assert.equal(priorBySku[PLAIN], 2);
    assert.equal(priorBySku[BBK], 1);
    assert.equal(priorLatestDate[PLAIN], '2026-12-07');
    assert.equal(Object.hasOwn(priorBySku, SPICY), false);
  });
});

describe('pending bake list', () => {
  const MUSTACHE = '10oz mustache';

  it('drops a bake that was logged and whose order was delivered', () => {
    // 2 batches × 48 = 96. The done card's workload is 96, but need is 0
    // because the order already left. It must not stay on the pending list.
    assert.deepEqual(pendingBakeQuantities({
      openOrderPretzels: {},
      bakedPretzels: { [MUSTACHE]: 96 },
      deliveredPretzels: { [MUSTACHE]: 96 },
      workNeedPretzels: {},
    }), {});
  });

  it('drops a logged bake even when the order is still on the open list', () => {
    assert.deepEqual(pendingBakeQuantities({
      openOrderPretzels: { [MUSTACHE]: 96 },
      bakedPretzels: { [MUSTACHE]: 96 },
      deliveredPretzels: {},
      workNeedPretzels: { [MUSTACHE]: 96 },
    }), {});
  });

  it('keeps an order that has not been baked, and does not reuse a delivered bake', () => {
    assert.deepEqual(pendingBakeQuantities({
      openOrderPretzels: { [MUSTACHE]: 96 },
      bakedPretzels: { [MUSTACHE]: 96 },
      deliveredPretzels: { [MUSTACHE]: 96 },
      workNeedPretzels: { [MUSTACHE]: 96 },
    }), { [MUSTACHE]: 96 });
  });

  it('drops a scheduled mustache bake that bfp_done already covered', () => {
    assert.deepEqual(pendingBakeQuantities({
      openOrderPretzels: {},
      bakedPretzels: { [MUSTACHE]: 96 },
      deliveredPretzels: { [MUSTACHE]: 96 },
      workNeedPretzels: { [MUSTACHE]: 96 },
    }), {});
  });

  it('keeps a bake the planner added on top of the order', () => {
    assert.deepEqual(pendingBakeQuantities({
      openOrderPretzels: { [MUSTACHE]: 96 },
      bakedPretzels: {},
      deliveredPretzels: {},
      workNeedPretzels: { [MUSTACHE]: 144 },
    }), { [MUSTACHE]: 144 });
  });
});

describe('production page wiring', () => {
  const html = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');

  it('adds today only on today\'s card and still totals cases from the pack rows', () => {
    assert.match(html, /bfp-pack\.js/);
    assert.match(html, /packDateSet\(dateStr, todayShipStr, d\.deliveryDates\)/);
    assert.equal(html.includes('dateSet.add(todayShipStr)'), false);
    assert.match(html, /const totalCases = packs\.reduce\(\(s, p\) => s \+ \(p\.caseCount \|\| 0\), 0\);/);
    assert.match(html, /sortPriorityCustomersFirst\(packs\)/);
    assert.match(html, /priorityBadgeText/);
  });

  it('shows an order on the bake day the planner assigned, even when it ships later', () => {
    const friday = '2026-12-11';
    const wednesday = '2026-12-09';
    const orders = ordersOnBakeDay({
      dateStr: wednesday,
      todayStr: wednesday,
      scheduleItems: [{ sku: '21oz mammoth pretzel', deliveryDates: [friday] }],
      deliveries: [delivery({
        id: 'delta',
        date: friday,
        customer: 'Delta Center',
        items: [line('21oz mammoth pretzel', 8)],
      })],
    });
    assert.equal(orders.length, 1);
    assert.equal(orders[0].customer, 'Delta Center');
    assert.equal(orders[0].date, friday);
    assert.equal(orders[0].lines[0].caseCount, 8);
    const leavingToday = ordersOnBakeDay({
      dateStr: wednesday,
      todayStr: wednesday,
      scheduleItems: [],
      deliveries: [delivery({
        id: 'delta',
        date: friday,
        customer: 'Delta Center',
        items: [line('21oz mammoth pretzel', 8)],
      })],
    });
    assert.equal(leavingToday.length, 0);
  });

  it('counts pretzels as cases times the catalog pack size, not the line quantity', () => {
    assert.equal(packoutPretzels({
      caseCount: 4, caseSize: 72, qty: 144,
    }, 32), 128);
    assert.equal(packoutPretzels({
      caseCount: 8, caseSize: 25, qty: 200,
    }, 25), 200);
  });

  it('builds ship-only cards for today and skips the zero-work filter', () => {
    assert.match(html, /shipOnlyCards\(/);
    assert.match(html, /if \(d\.shipOnly\) return true;/);
    assert.match(html, /d\.shipOnly\)\s+bucket = 'ship-only'/);
    assert.match(html, /section_shipping/);
    assert.match(html, /priorCompletions\(productionState, dateStr, doneKey\)/);
  });

  it('marks a whole order packed and keeps scans off the batch row', () => {
    assert.match(html, /ordersOnBakeDay\(/);
    assert.match(html, /action: 'bfp_done'/);
    const batch = html.slice(
      html.indexOf('function renderStaffBatchRow'),
      html.indexOf('function renderCheeseStaffRow'),
    );
    assert.equal(batch.includes('data-ingredient'), false);
    assert.equal(batch.includes('barcode'), false);
    const staff = html.slice(
      html.indexOf('function renderStaffDay'),
      html.indexOf('function renderWorkerDayView'),
    );
    assert.equal(staff.includes('renderDipsSection'), false);
    assert.match(staff, /renderDayScan/);
    assert.match(staff, /renderStaffCleaning/);
    assert.equal(html.includes('Qué toca esta semana'), false);
  });
});
