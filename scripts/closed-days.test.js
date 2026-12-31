/* eslint-env node */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  CLOSED_DAY_NEEDS_DATE,
  CLOSED_DAY_PRODUCTION,
  CLOSED_DAYS,
  PLANNING_LEAD_DAYS,
  SHAPE_TO_DELIVERY_LEAD,
  closedDayBadge,
  closedDayPlanForOrder,
  isClosedDay,
  openProductionDates,
  planRecurringOccurrence,
  relocateClosedMakeDay,
  scheduleDip,
} from './inventory.js';

const RANCH = 'hot ranch dip';

function standing(date, extra = {}) {
  const items = extra.lineItems || [
    {
      sku: '10oz plain',
      quantity: 48,
      caseSize: 48,
      caseCount: 1,
    },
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
    lineItems: [{
      sku: RANCH,
      quantity: 10,
      caseSize: 1,
      caseCount: 10,
    }],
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
    assert.equal(isClosedDay('2026-12-30'), false);
    assert.equal(isClosedDay('2026-12-31'), false);
    assert.equal(isClosedDay('2027-01-01'), true);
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
    const shape = openProductionDates('2026-12-16', SHAPE_TO_DELIVERY_LEAD, PLANNING_LEAD_DAYS);
    const bake = openProductionDates('2026-12-16', SHAPE_TO_DELIVERY_LEAD, PLANNING_LEAD_DAYS);
    assert.deepEqual(plan.lanes.shape, shape);
    assert.deepEqual(plan.lanes.bfp, bake);
    assert.ok(shape.length > 0);
    assert.ok(bake.length > 0);
    assert.ok(shape.every((day) => !isClosedDay(day)));
    assert.ok(bake.every((day) => !isClosedDay(day)));
    assert.equal(shape.includes('2026-12-16'), false);
    assert.equal(shape[shape.length - 1], '2026-12-15');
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
    assert.ok(plan.lanes.shape.includes('2026-12-23'));
    assert.equal(plan.lanes.shape.includes('2026-12-26'), false);
    assert.equal(plan.lanes.shape[plan.lanes.shape.length - 1], '2026-12-23');
    assert.equal(plan.lanes.bfp[plan.lanes.bfp.length - 1], '2026-12-23');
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
        lineItems: [{
          sku: '10oz plain',
          quantity: 24,
          caseSize: 12,
          caseCount: 2,
        }],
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
      lineItems: [{
        sku: 'BUFFER',
        quantity: 12,
        caseCount: 1,
        caseSize: 12,
      }],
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
    assert.ok(plan.lanes.bfp.includes('2026-12-23'));
    assert.equal(plan.lanes.bfp.includes('2026-12-26'), false);
    assert.ok(!plan.lanes.bfp.includes('2026-12-24'));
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

describe('a closure in the middle of the lead window', () => {
  it('a 12/28 delivery skips 12/24 and 12/25 and lands on open days', () => {
    const order = standing('2026-12-28');
    const before = JSON.stringify(order);
    const plan = closedDayPlanForOrder(order);
    assert.equal(plan.schedule, true);
    assert.equal(plan.flag, '');
    assert.equal(JSON.stringify(order), before);
    assert.equal(order.date, '2026-12-28');
    ['shape', 'bfp'].forEach((lane) => {
      assert.ok(plan.lanes[lane].length > 0, lane);
      assert.equal(plan.lanes[lane].includes('2026-12-24'), false, lane);
      assert.equal(plan.lanes[lane].includes('2026-12-25'), false, lane);
      assert.ok(plan.lanes[lane].every((day) => !isClosedDay(day)), lane);
    });
    assert.ok(plan.lanes.shape.includes('2026-12-21'));
    assert.ok(plan.lanes.shape.includes('2026-12-26'));
    assert.equal(plan.lanes.shape.includes('2026-12-28'), false);
    assert.equal(plan.lanes.shape[plan.lanes.shape.length - 1], '2026-12-27');
    assert.equal(plan.lanes.bfp[plan.lanes.bfp.length - 1], '2026-12-27');
  });
});

describe('shape or bake deferred or overdue onto a closed day', () => {
  it('moves to the next open day before the ship date', () => {
    // 12/24 and 12/25 are closed. The next open day before a 12/28 ship is 12/26.
    ['2026-12-24', '2026-12-25'].forEach((landing) => {
      const moved = relocateClosedMakeDay(landing, '2026-12-28');
      assert.equal(moved.date, '2026-12-26', landing);
      assert.equal(moved.flag, '', landing);
      assert.equal(isClosedDay(moved.date), false);
    });
    // New Year's Day, ship on the 4th: make it on the 2nd.
    const newYear = relocateClosedMakeDay('2027-01-01', '2027-01-04');
    assert.equal(newYear.date, '2027-01-02');
    assert.equal(newYear.flag, '');
    // An open landing stays put.
    const open = relocateClosedMakeDay('2026-12-23', '2026-12-28');
    assert.equal(open.date, '2026-12-23');
    assert.equal(open.flag, '');
  });

  it('flags only when no open day is left before the ship date', () => {
    // 12/26 is the ship date, so it is not a make-day. 12/25 is also closed.
    ['2026-12-24', '2026-12-25'].forEach((landing) => {
      const moved = relocateClosedMakeDay(landing, '2026-12-26');
      assert.equal(moved.date, '', landing);
      assert.equal(moved.flag, CLOSED_DAY_PRODUCTION, landing);
      assert.equal(moved.flag, 'production lands on closed day', landing);
    });
    const onShip = relocateClosedMakeDay('2026-12-25', '2026-12-25');
    assert.equal(onShip.date, '');
    assert.equal(onShip.flag, CLOSED_DAY_PRODUCTION);
  });
});

describe('closed-day badge', () => {
  it('badges a one-off order on a closed day', () => {
    const order = {
      deliveryId: 'one-off',
      date: '2026-12-25',
      customer: 'Cafe Wholesale',
      orderCategory: 'wholesale',
      status: 'scheduled',
      lineItems: JSON.stringify([{
        sku: '10oz plain',
        quantity: 12,
        caseSize: 12,
        caseCount: 1,
      }]),
    };
    const before = JSON.stringify(order);
    assert.equal(order.recurrenceId, undefined);
    assert.equal(closedDayBadge(order), CLOSED_DAY_NEEDS_DATE);
    assert.equal(closedDayBadge(order), 'Needs new date: closed day');
    assert.equal(JSON.stringify(order), before);
    assert.equal(order.date, '2026-12-25');
    assert.equal(JSON.parse(order.lineItems)[0].caseCount, 1);
  });

  it('does not badge delivered, picked-up, or cancelled orders', () => {
    ['delivered', 'picked_up', 'cancelled'].forEach((status) => {
      const order = standing('2026-12-24');
      order.status = status;
      assert.equal(closedDayBadge(order), '', status);
      assert.equal(order.date, '2026-12-24');
    });
  });
});

describe('planner pages surface the flag', () => {
  const production = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');
  const planner = readFileSync(new URL('../static/delivery-planner/index.html', import.meta.url), 'utf8');

  it('the production scheduler skips closed days and does not invent a new ship date', () => {
    assert.match(production, /inventory\.js\?v=2026-12-29-cheese-card-2/);
    assert.match(production, /shapeWindowForDelivery\(delivDate, todayStr\)/);
    assert.match(production, /closedDayPlanForOrder\(delivery\)/);
    assert.match(production, /if \(!plan\.schedule\) return/);
    assert.match(production, /if \(isClosedDay\(dayStr\)\) continue/);
    assert.match(production, /relocateClosedMakeDay\(window\.start, deliveryDate\)/);
    assert.match(production, /week-row-flag/);
    assert.equal(production.includes('windowIsClosedDay'), false);
    assert.equal(production.includes('const SHAPE_MIN_LEAD'), false);
  });

  it('the delivery planner badges the order and keeps Closed on an empty day', () => {
    assert.match(planner, /inventory\.js\?v=2026-12-22-old-dough/);
    assert.match(planner, /function closedDayBadgeHtml/);
    assert.match(planner, /closedDayBadge\(row\)/);
    assert.match(planner, /closed-day-badge/);
    assert.match(planner, /isClosedDay\(dateStr\)/);
    assert.match(planner, /day-closed-note/);
    assert.match(planner, /const closedNote = isClosedDay\(dateStr\)/);
    assert.match(planner, /html \+= '<div class="week-empty">No deliveries or pickups for this day\.<\/div>'/);
    assert.equal(planner.includes("html = '<div class=\"week-empty\">No deliveries or pickups for this day.</div>'"), false);
  });
});
