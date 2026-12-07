/* eslint-env node */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  BFP_MAX_LEAD,
  BFP_MIN_LEAD,
  CLOSED_DAY_NEEDS_DATE,
  CLOSED_DAY_PRODUCTION,
  CLOSED_DAYS,
  SHAPE_MAX_LEAD,
  SHAPE_MIN_LEAD,
  closedDayPlanForOrder,
  isClosedDay,
  openProductionDates,
  planRecurringOccurrence,
  scheduleDip,
} from './inventory.js';

const RANCH = 'hot ranch dip';

function standing(date, extra = {}) {
  const items = extra.lineItems || [
    { sku: '10oz plain', quantity: 48, caseSize: 48, caseCount: 1 },
  ];
  return {
    deliveryId: extra.deliveryId || '609aa536',
    recurrenceId: extra.recurrenceId || '657c01b6',
    date,
    customer: extra.customer || "Thieve's Guild",
    orderCategory: 'wholesale',
    status: 'scheduled',
    type: 'delivery',
    lineItems: JSON.stringify(items),
  };
}

function ranchOrder(date, customer = "Thieve's Guild") {
  return standing(date, {
    customer,
    lineItems: [{ sku: RANCH, quantity: 10, caseSize: 1, caseCount: 10 }],
  });
}

describe('CLOSED_DAYS', () => {
  it('lists each closure once as a full ISO date', () => {
    assert.deepEqual(CLOSED_DAYS, ['2026-12-24', '2026-12-25', '2027-01-01']);
    CLOSED_DAYS.forEach((day) => {
      assert.match(day, /^\d{4}-\d{2}-\d{2}$/);
      assert.equal(isClosedDay(day), true);
    });
    assert.equal(isClosedDay('2026-12-23'), false);
    assert.equal(isClosedDay('2026-12-26'), false);
    assert.equal(isClosedDay('2027-01-02'), false);
  });
});

describe('standing orders on a closed delivery date', () => {
  const closed = ['2026-12-24', '2026-12-25', '2027-01-01'];

  it('does not schedule production and flags the order without moving it', () => {
    closed.forEach((date) => {
      const order = standing(date);
      const before = JSON.stringify(order);
      const plan = closedDayPlanForOrder(order);
      assert.equal(plan.schedule, false, date);
      assert.equal(plan.flag, CLOSED_DAY_NEEDS_DATE, date);
      assert.equal(plan.flag, 'Needs new date: closed day', date);
      assert.deepEqual(plan.lanes, {}, date);
      assert.equal(JSON.stringify(order), before, date);
      assert.equal(order.date, date);
      const items = JSON.parse(order.lineItems);
      assert.equal(items[0].caseCount, 1);
      assert.equal(items[0].quantity, 48);
      // The generator still records the occurrence on that date. It does not
      // slide the standing order onto another day.
      assert.equal(planRecurringOccurrence({
        recurrenceId: order.recurrenceId,
        date,
        existingLines: [],
        generated: {},
        customer: order.customer,
        lineItems: order.lineItems,
      }), 'create');
    });
  });

  it('still schedules a standing order on an open day', () => {
    const order = standing('2026-12-16');
    const before = JSON.stringify(order);
    const plan = closedDayPlanForOrder(order);
    assert.equal(plan.schedule, true);
    assert.equal(plan.flag, '');
    assert.equal(JSON.stringify(order), before);
    const shape = openProductionDates('2026-12-16', SHAPE_MIN_LEAD, SHAPE_MAX_LEAD);
    const bake = openProductionDates('2026-12-16', BFP_MIN_LEAD, BFP_MAX_LEAD);
    assert.deepEqual(plan.lanes.shape, shape);
    assert.deepEqual(plan.lanes.bfp, bake);
    assert.ok(shape.length > 0);
    assert.ok(bake.length > 0);
    assert.ok(shape.every((day) => !isClosedDay(day)));
    assert.ok(bake.every((day) => !isClosedDay(day)));
    // Natural deadlines stay: shape 2 days before, bake 1 day before.
    assert.equal(shape[shape.length - 1], '2026-12-14');
    assert.equal(bake[bake.length - 1], '2026-12-15');
  });
});

describe('production date on a closed day', () => {
  it('bakes a 12/26 delivery on the previous open day, not on 12/25 or 12/24', () => {
    const order = standing('2026-12-26');
    const before = JSON.stringify(order);
    const plan = closedDayPlanForOrder(order);
    assert.equal(plan.schedule, true);
    assert.equal(plan.flag, '');
    assert.equal(JSON.stringify(order), before);
    assert.equal(order.date, '2026-12-26');
    assert.ok(!plan.lanes.shape.includes('2026-12-24'));
    assert.ok(!plan.lanes.shape.includes('2026-12-25'));
    assert.ok(!plan.lanes.bfp.includes('2026-12-24'));
    assert.ok(!plan.lanes.bfp.includes('2026-12-25'));
    // Bake window is delivery-3..delivery-1. 12/24 and 12/25 are closed,
    // so the only open day left in that window is 12/23.
    assert.deepEqual(plan.lanes.bfp, ['2026-12-23']);
    assert.equal(plan.lanes.shape[plan.lanes.shape.length - 1], '2026-12-23');
  });

  it('flags the order when the lead window has no open day left', () => {
    const order = standing('2026-12-26');
    const before = JSON.stringify(order);
    const plan = closedDayPlanForOrder(order, [
      { name: 'shape', minLead: 1, maxLead: 1 },
    ]);
    assert.equal(plan.schedule, false);
    assert.equal(plan.flag, CLOSED_DAY_PRODUCTION);
    assert.equal(plan.flag, 'production lands on closed day');
    assert.deepEqual(plan.lanes.shape, []);
    assert.equal(JSON.stringify(order), before);
    assert.equal(order.date, '2026-12-26');
    assert.equal(JSON.parse(order.lineItems)[0].caseCount, 1);
  });
});

describe('BUFFER internal stock', () => {
  const closed = ['2026-12-24', '2026-12-25', '2027-01-01'];

  it('skips a BUFFER customer on a closed day with no flag', () => {
    closed.forEach((date) => {
      const order = standing(date, {
        customer: 'BUFFER',
        lineItems: [{ sku: '10oz plain', quantity: 24, caseSize: 12, caseCount: 2 }],
      });
      const before = JSON.stringify(order);
      const plan = closedDayPlanForOrder(order);
      assert.equal(plan.schedule, false, date);
      assert.equal(plan.flag, '', date);
      assert.equal(JSON.stringify(order), before, date);
      assert.equal(order.date, date);
      assert.equal(JSON.parse(order.lineItems)[0].caseCount, 2);
    });
  });

  it('skips a BUFFER line on a closed day with no flag', () => {
    const order = standing('2026-12-25', {
      customer: 'Cafe Wholesale',
      lineItems: [{ sku: 'BUFFER', quantity: 12, caseCount: 1, caseSize: 12 }],
    });
    const plan = closedDayPlanForOrder(order);
    assert.equal(plan.schedule, false);
    assert.equal(plan.flag, '');
    assert.equal(order.date, '2026-12-25');
  });

  it('does not flag BUFFER when the only make-day is closed', () => {
    const order = standing('2026-12-26', { customer: 'BUFFER - internal stock' });
    const plan = closedDayPlanForOrder(order, [
      { name: 'shape', minLead: 1, maxLead: 1 },
    ]);
    assert.equal(plan.schedule, false);
    assert.equal(plan.flag, '');
    assert.equal(order.date, '2026-12-26');
  });

  it('still makes BUFFER on an open day inside the lead window', () => {
    const order = standing('2026-12-26', { customer: 'BUFFER' });
    const plan = closedDayPlanForOrder(order);
    assert.equal(plan.schedule, true);
    assert.equal(plan.flag, '');
    assert.deepEqual(plan.lanes.bfp, ['2026-12-23']);
    assert.ok(!plan.lanes.bfp.includes('2026-12-25'));
  });
});

describe('scheduleDip closed days', () => {
  const today = '2026-12-01';

  function planDips(deliveries) {
    return scheduleDip({
      dipSku: RANCH,
      deliveries,
      inventoryReport: { effective: { coldFerment: {}, frozen: {}, onHand: {} } },
      fohDailyAvg: 20,
      today,
      skuAliases: {},
      lookaheadDays: 40,
    });
  }

  it('does not schedule standing orders that deliver on a closed day', () => {
    ['2026-12-24', '2026-12-25', '2027-01-01'].forEach((date) => {
      const order = ranchOrder(date);
      const before = JSON.stringify(order);
      const sched = planDips([order]);
      assert.deepEqual(sched.batches, [], date);
      assert.equal(JSON.stringify(order), before, date);
      assert.equal(order.date, date);
      assert.equal(JSON.parse(order.lineItems)[0].caseCount, 10);
    });
  });

  it('still schedules the day before an open delivery', () => {
    const order = ranchOrder('2026-12-16');
    const sched = planDips([order]);
    assert.deepEqual(sched.batches.map((b) => b.date), ['2026-12-15']);
    assert.equal(sched.batches[0].covers[0].deliveryDate, '2026-12-16');
  });

  it('does not back-schedule a 12/26 order onto 12/25', () => {
    const order = ranchOrder('2026-12-26');
    const before = JSON.stringify(order);
    const sched = planDips([order]);
    const dates = sched.batches.map((b) => b.date);
    assert.equal(dates.includes('2026-12-25'), false);
    assert.equal(dates.includes('2026-12-24'), false);
    assert.deepEqual(dates, ['2026-12-23']);
    assert.equal(order.date, '2026-12-26');
    assert.equal(JSON.stringify(order), before);
  });

  it('skips BUFFER on a closed day and does not flag a batch', () => {
    const order = ranchOrder('2026-12-24', 'BUFFER');
    const sched = planDips([order]);
    assert.deepEqual(sched.batches, []);
    assert.equal(closedDayPlanForOrder(order).flag, '');
  });
});

describe('planner pages surface the flag', () => {
  const production = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');
  const planner = readFileSync(new URL('../static/delivery-planner/index.html', import.meta.url), 'utf8');

  it('the production scheduler skips closed days and does not invent a new ship date', () => {
    assert.match(production, /inventory\.js\?v=2026-12-07-closed-days/);
    assert.match(production, /closedDayPlanForOrder\(delivery\)/);
    assert.match(production, /if \(!plan\.schedule\) return/);
    assert.match(production, /if \(isClosedDay\(dayStr\)\) continue/);
    assert.match(production, /openProductionDates\(delivDate, SHAPE_MIN_LEAD, SHAPE_MAX_LEAD\)/);
    assert.match(production, /week-row-flag/);
    assert.equal(production.includes('const SHAPE_MIN_LEAD'), false);
  });

  it('the delivery planner badges the order and the week list', () => {
    assert.match(planner, /inventory\.js\?v=2026-12-07-closed-days/);
    assert.match(planner, /function closedDayBadgeHtml/);
    assert.match(planner, /closed-day-badge/);
    assert.match(planner, /isClosedDay\(dateStr\)/);
    assert.match(planner, /day-closed-note/);
  });
});
