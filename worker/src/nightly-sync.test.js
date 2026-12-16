/* eslint-env node */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  boothWasteUnits,
  isBoothSquareName,
  mapSquareToCanonicalSku,
  planNightlySalesRows,
  tallySquareFohOrders,
} from './index.js';

const WHEN = '2026-12-03T20:00:00.000Z';
const DAY = '2026-12-03';

function line(name, quantity, extras = {}) {
  return { name, quantity: String(quantity), ...extras };
}

function order(lines, extras = {}) {
  return { created_at: WHEN, line_items: lines, ...extras };
}

function rowsOf(planned, action) {
  return planned.rows.filter((entry) => entry.row.action === action);
}

describe('retail and booth name mapping', () => {
  it('maps the counter and market pretzels the menu already treats as 7oz', () => {
    assert.equal(mapSquareToCanonicalSku('Salty'), '7oz plain');
    assert.equal(mapSquareToCanonicalSku('Saint'), '7oz plain');
    assert.equal(mapSquareToCanonicalSku('Saint Nick'), '7oz plain');
    assert.equal(mapSquareToCanonicalSku('Saint Nick Pretzel (Market)'), '7oz plain');
    assert.equal(mapSquareToCanonicalSku('Salty Pretzel (Market)'), '7oz plain');
    assert.equal(mapSquareToCanonicalSku('BBK'), '7oz bbk');
    assert.equal(mapSquareToCanonicalSku('BBK Pretzel (Market)'), '7oz bbk');
    assert.equal(mapSquareToCanonicalSku('Spicy Bee'), '7oz spicy bee');
    assert.equal(mapSquareToCanonicalSku("Devil's Delight"), '7oz pepperoni');
    assert.equal(mapSquareToCanonicalSku('Devil\u2019s Delight'), '7oz pepperoni');
    assert.equal(mapSquareToCanonicalSku('Salty Bombs'), 'plain bombs');
    assert.equal(mapSquareToCanonicalSku('Dangerous Dip (Market)'), '3oz cheese dip');
    assert.equal(mapSquareToCanonicalSku('Sweet Cream (Market)'), 'sweet cream dip');
  });

  it('leaves drinks, party packs, and saint bombs unmapped', () => {
    assert.equal(mapSquareToCanonicalSku('Coke (12oz can)'), null);
    assert.equal(mapSquareToCanonicalSku('Sprite (Market)'), null);
    assert.equal(mapSquareToCanonicalSku('Saint Bombs'), null);
    assert.equal(mapSquareToCanonicalSku('Party Pretzel Bombs'), null);
    assert.equal(mapSquareToCanonicalSku('Catering: Salty Pretzel Box'), null);
  });

  it('still treats a catering line named Dangerous Dip as the bulk sku', () => {
    assert.equal(mapSquareToCanonicalSku('Dangerous Dip'), 'bulk dangerous dip (25 srv)');
    assert.equal(mapSquareToCanonicalSku('6.5oz plain pretzel'), '7oz plain');
  });

  it('recognizes the market booth and not the counter', () => {
    assert.equal(isBoothSquareName('Salty Pretzel (Market)'), true);
    assert.equal(isBoothSquareName('CKM Salty'), true);
    assert.equal(isBoothSquareName('Salty'), false);
  });
});

describe('nightly sales rows', () => {
  it('keeps sold booth units in foh_sale and logs 5% as a separate waste row', () => {
    const tally = tallySquareFohOrders([
      order([line('Salty', 10)]),
      order([line('Salty Pretzel (Market)', 20)]),
      order([line('Dangerous Dip', 4)]),
    ]);
    const planned = planNightlySalesRows({ date: DAY, tally, ordersScanned: 3 });
    const sale = rowsOf(planned, 'foh_sale');
    const waste = rowsOf(planned, 'waste');
    assert.equal(sale.length, 1);
    assert.equal(sale[0].log, 'production');
    assert.deepEqual(sale[0].row, {
      action: 'foh_sale',
      date: DAY,
      completions: [
        { sku: '7oz plain', units: 30 },
        { sku: '3oz cheese dip', units: 4 },
      ],
    });
    assert.equal(waste.length, 1);
    assert.deepEqual(waste[0].row.completions, [{ sku: '7oz plain', units: 1 }]);
    assert.equal(waste[0].row.action, 'waste');
    assert.equal(waste[0].row.source, 'booth');
    assert.equal(boothWasteUnits(20), 1);
    assert.equal(boothWasteUnits(9), 0);
    assert.equal(rowsOf(planned, 'foh_sale_alert').length, 0);
  });

  it('writes unmapped names and counts onto the sales_day row', () => {
    const tally = tallySquareFohOrders([
      order([line('Coke (12oz can)', 2), line('Saint Bombs', 3)]),
      order([line('Coke (12oz can)', 1), line('BBK', 2)]),
    ]);
    const planned = planNightlySalesRows({ date: DAY, tally, ordersScanned: 80 });
    const salesDay = rowsOf(planned, 'sales_day')[0].row;
    assert.equal(salesDay.action, 'sales_day');
    assert.equal(salesDay.orders, 80);
    assert.equal(salesDay.dayOrders, 2);
    assert.deepEqual(salesDay.totals, { '7oz bbk': 2 });
    assert.deepEqual(salesDay.unmapped, {
      'Coke (12oz can)': 3,
      'Saint Bombs': 3,
    });
    const sale = rowsOf(planned, 'foh_sale')[0].row;
    assert.deepEqual(sale.completions, [{ sku: '7oz bbk', units: 2 }]);
  });

  it('alerts when a day has more than 50 orders and nothing mapped', () => {
    const orders = [];
    for (let i = 0; i < 51; i += 1) orders.push(order([line('Coke (12oz can)', 1)]));
    const tally = tallySquareFohOrders(orders);
    const planned = planNightlySalesRows({ date: DAY, tally, ordersScanned: 51 });
    assert.equal(planned.alert, true);
    assert.equal(planned.mappedUnits, 0);
    assert.equal(rowsOf(planned, 'foh_sale').length, 0);
    const alert = rowsOf(planned, 'foh_sale_alert')[0].row;
    assert.deepEqual(alert, {
      action: 'foh_sale_alert',
      date: DAY,
      orders: 51,
      mappedUnits: 0,
    });
  });

  it('does not alert at 50 orders, or when any unit mapped', () => {
    const fifty = [];
    for (let i = 0; i < 50; i += 1) fifty.push(order([line('Sprite (Market)', 1)]));
    const atThreshold = planNightlySalesRows({
      date: DAY,
      tally: tallySquareFohOrders(fifty),
      ordersScanned: 50,
    });
    assert.equal(atThreshold.alert, false);
    assert.equal(rowsOf(atThreshold, 'foh_sale_alert').length, 0);

    const mapped = tallySquareFohOrders([
      ...fifty,
      order([line('Salty', 1)]),
    ]);
    const withOne = planNightlySalesRows({ date: DAY, tally: mapped, ordersScanned: 51 });
    assert.equal(withOne.dayOrders, 51);
    assert.equal(withOne.mappedUnits, 1);
    assert.equal(withOne.alert, false);
  });

  it('does not draw a catering box down as a single retail pretzel', () => {
    const tally = tallySquareFohOrders([
      order(
        [line('Catering: Salty Pretzel Box', 2)],
        { source: { name: 'DPC Website' } },
      ),
    ]);
    const planned = planNightlySalesRows({ date: DAY, tally, ordersScanned: 1 });
    assert.equal(rowsOf(planned, 'foh_sale').length, 0);
    assert.equal(rowsOf(planned, 'waste').length, 0);
    assert.deepEqual(rowsOf(planned, 'sales_day')[0].row.unmapped, {
      'Catering: Salty Pretzel Box': 2,
    });
  });

  it('counts a dip modifier on a booth pretzel toward booth waste', () => {
    const tally = tallySquareFohOrders([
      order([line('BBK Pretzel (Market)', 20, {
        modifiers: [{ name: 'Dangerous Dip' }],
      })]),
    ]);
    const planned = planNightlySalesRows({ date: DAY, tally, ordersScanned: 1 });
    const waste = rowsOf(planned, 'waste')[0].row.completions;
    assert.deepEqual(waste, [
      { sku: '7oz bbk', units: 1 },
      { sku: '3oz cheese dip', units: 1 },
    ]);
    const sold = rowsOf(planned, 'foh_sale')[0].row.completions;
    assert.deepEqual(sold, [
      { sku: '7oz bbk', units: 20 },
      { sku: '3oz cheese dip', units: 20 },
    ]);
  });
});
