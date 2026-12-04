/* eslint-env node */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  TRAY_SIZES,
  resolveTraySize,
  trayCountFor,
} from './inventory.js';
import {
  isUnfilledOverdue,
  orderDayView,
  orderPackList,
} from './priority-customers.js';

const TODAY = '2026-12-04';

describe('overdue sort', () => {
  it('puts an unfilled past delivery above Twisted Sugar on the day view', () => {
    const items = [
      {
        id: 'ts-today',
        bucket: 'pending',
        orders: ['Twisted Sugar AZ'],
        deliveryDates: ['2026-12-08'],
      },
      {
        id: 'arena-late',
        bucket: 'pending',
        orders: ['Arena'],
        deliveryDates: ['2026-12-01'],
      },
      {
        id: 'mall',
        bucket: 'pending',
        orders: ['Mall'],
        date: '2026-12-06',
      },
      {
        id: 'ts-late',
        bucket: 'morning',
        customer: 'Twisted Sugar Saratoga Springs',
        date: '2026-12-02',
      },
      {
        id: 'done-late',
        bucket: 'done',
        orders: ['School'],
        date: '2026-12-01',
      },
    ];
    assert.deepEqual(orderDayView(items, TODAY).map((row) => row.id), [
      'ts-late',
      'arena-late',
      'ts-today',
      'mall',
      'done-late',
    ]);
  });

  it('puts an unfilled past delivery above Twisted Sugar on the pack list', () => {
    const packs = [
      { customer: 'Twisted Sugar AZ', date: '2026-12-08' },
      { customer: 'Arena', date: '2026-12-01' },
      { customer: 'Twisted Sugar', date: '2026-12-03' },
      { customer: 'Mall', date: '2026-12-04' },
    ];
    assert.deepEqual(orderPackList(packs, TODAY).map((row) => row.customer), [
      'Twisted Sugar',
      'Arena',
      'Twisted Sugar AZ',
      'Mall',
    ]);
  });

  it('does not treat today, a finished card, or a filled order as overdue', () => {
    assert.equal(isUnfilledOverdue({ date: '2026-12-04', customer: 'Arena' }, TODAY), false);
    assert.equal(isUnfilledOverdue({ date: '2026-12-05', orders: ['Twisted Sugar'] }, TODAY), false);
    assert.equal(
      isUnfilledOverdue({ date: '2026-12-01', bucket: 'done', customer: 'Arena' }, TODAY),
      false,
    );
    assert.equal(
      isUnfilledOverdue({ date: '2026-12-01', status: 'delivered', customer: 'Arena' }, TODAY),
      false,
    );
    assert.equal(
      isUnfilledOverdue({ date: '2026-12-01', status: 'picked_up', customer: 'Arena' }, TODAY),
      false,
    );
    assert.equal(
      isUnfilledOverdue({ date: '2026-12-01', status: 'cancelled', customer: 'Arena' }, TODAY),
      false,
    );
    assert.equal(isUnfilledOverdue({ deliveryOverdue: true, bucket: 'overdue' }, TODAY), true);
  });

  it('keeps relative order inside the overdue group and inside the rest', () => {
    const packs = [
      { customer: 'School', date: '2026-11-20' },
      { customer: 'Rink', date: '2026-11-28' },
      { customer: 'Mall', date: '2026-12-06' },
      { customer: 'Arena', date: '2026-12-09' },
    ];
    assert.deepEqual(orderPackList(packs, TODAY).map((row) => row.customer), [
      'School',
      'Rink',
      'Mall',
      'Arena',
    ]);
  });
});

describe('twist and mustache tray counts', () => {
  it('bakes twists at 16 per tray and mustache at 6, even if an old size was saved', () => {
    assert.equal(TRAY_SIZES['4oz twist plain'], 16);
    assert.equal(TRAY_SIZES['4oz twist bbk'], 16);
    assert.equal(TRAY_SIZES['4oz twist spicy bee'], 16);
    assert.equal(TRAY_SIZES['10oz mustache'], 6);
    assert.equal(resolveTraySize('4oz twist plain', 12), 16);
    assert.equal(resolveTraySize('4oz twist bbk', 12), 16);
    assert.equal(resolveTraySize('4oz twist spicy bee', 4), 16);
    assert.equal(resolveTraySize('10oz mustache', 4), 6);
    assert.equal(trayCountFor(25, '4oz twist plain', 12), 2);
    assert.equal(trayCountFor(13, '4oz twist spicy bee'), 1);
    assert.equal(trayCountFor(12, '10oz mustache', 4), 2);
    assert.equal(trayCountFor(7, '10oz mustache'), 2);
  });

  it('leaves every other product tray size unchanged', () => {
    assert.equal(TRAY_SIZES['21oz mammoth pretzel'], 2);
    assert.equal(TRAY_SIZES['10oz plain'], 4);
    assert.equal(TRAY_SIZES['10oz bbk'], 4);
    assert.equal(TRAY_SIZES['10oz spicy bee'], 4);
    assert.equal(TRAY_SIZES['10oz Vegan Pretzel'], 4);
    assert.equal(TRAY_SIZES['7oz plain'], 9);
    assert.equal(TRAY_SIZES['7oz bbk'], 9);
    assert.equal(TRAY_SIZES['7oz spicy bee'], 9);
    assert.equal(TRAY_SIZES['7oz bootlegger'], 9);
    assert.equal(TRAY_SIZES['7oz pepperoni'], 9);
    assert.equal(TRAY_SIZES['7oz hot dog plain'], 9);
    assert.equal(TRAY_SIZES['7oz hot dog bbk'], 9);
    assert.equal(TRAY_SIZES['7oz hot dog spicy bee'], 9);
    assert.equal(TRAY_SIZES['bees bats'], 6);
    assert.equal(TRAY_SIZES['plain bombs'], 54);
    assert.equal(resolveTraySize('7oz plain', 8), 8);
    assert.equal(resolveTraySize('10oz plain', 0), 4);
    assert.equal(trayCountFor(10, '7oz plain'), 2);
    assert.equal(trayCountFor(54, 'plain bombs'), 1);
  });
});

describe('production page wiring', () => {
  const html = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');

  it('sorts overdue orders last-step on the day view and the pack list, and badges them', () => {
    assert.match(html, /sortOverdueFirst\(queued, todayStr\)/);
    assert.match(html, /sortOverdueFirst\(sortPriorityCustomersFirst\(packs\), todayShipStr\)/);
    assert.match(html, /d\.deliveryOverdue && d\.bucket !== 'done'/);
    assert.match(html, /class="overdue-badge"/);
    assert.match(html, /pill_overdue:\s+'Overdue'/);
    assert.match(html, /pill_overdue:\s+'Atrasado'/);
    assert.match(html, /resolveTraySize\(sku, skuConfig\[sku\]\?\.traySize\)/);
  });
});
