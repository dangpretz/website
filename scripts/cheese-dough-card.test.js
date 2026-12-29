/* eslint-env node */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  CHEESE_KEY,
  getInventoryReport,
  makeSkuMeta,
  resolveDeliveries,
  resolveProductionLogs,
} from './inventory.js';
import {
  CHEESE_DIP_SHELF_DAYS,
  cheeseCoverOverdue,
  cheeseDeliveryLineOverdue,
  cheeseDeliveryLinePackToday,
  cheeseDipNeedThroughDate,
  cheeseDoughCardPlan,
  cheeseDoughFreezeHeadline,
  cheeseDoughFreezeSubLines,
  cheeseDoughMakeHeadline,
  cheeseDoughPackHeadline,
  cheeseDoughViewPlan,
  formatCheeseDoughLine,
  formatCheeseFreezeLine,
  splitCheeseCovers,
  usableCheeseDipOnHand,
} from './cheese-dough-card.js';

const CHEESE = CHEESE_KEY;

function countRow({
  date = '2026-12-21',
  ts = '2026-12-22T03:43:44.645Z',
  onHand = 0,
  frozen = 0,
  coldFerment = 0,
} = {}) {
  return {
    action: 'inventory',
    date,
    timeStamp: ts,
    snapshots: JSON.stringify([{
      sku: CHEESE, coldFerment, frozen, onHand,
    }]),
  };
}

function batchRow({
  date, ts, batches = 1,
} = {}) {
  return {
    action: 'cheese_done',
    date,
    timeStamp: ts,
    completions: JSON.stringify([{ sku: CHEESE, batches, size: 'single' }]),
  };
}

function order(id, date, customer, qty, status = 'scheduled') {
  return {
    deliveryId: id,
    date,
    customer,
    status,
    lineItems: JSON.stringify([{ sku: CHEESE, quantity: qty }]),
  };
}

describe('cheese dough card whole-batch rounding', () => {
  it('rounds 151 cups needed with 0 on hand up to 2 batches and freezes 149 extra', () => {
    const plan = cheeseDoughCardPlan({
      productionLogs: [],
      deliveries: [
        order('tf', '2026-12-30', 'TF', 151),
      ],
      today: '2026-12-29',
    });
    assert.equal(plan.cupsNeeded, 151);
    assert.equal(plan.usableOnHand, 0);
    assert.equal(plan.batches, 2);
    assert.equal(plan.packCups, 151);
    assert.equal(plan.roundingExtra, 149);
    assert.equal(plan.freezeCups, 149);
    assert.match(cheeseDoughMakeHeadline(plan, 'es'), /Hacer hoy: 2 tandas de salsa de queso/);
    assert.match(cheeseDoughMakeHeadline(plan, 'es'), /Make today: 2 batches cheese dip/);
  });

  it('shows the nothing-to-make line when usable cups cover the need', () => {
    const plan = cheeseDoughCardPlan({
      productionLogs: [countRow({ onHand: 400, date: '2026-12-28', ts: '2026-12-28T18:00:00.000Z' })],
      deliveries: [order('tf', '2026-12-30', 'TF', 50)],
      today: '2026-12-29',
    });
    assert.equal(plan.batches, 0);
    assert.equal(plan.nothingToMake, true);
    assert.equal(
      cheeseDoughMakeHeadline(plan, 'es'),
      'Nada que hacer hoy / Nothing to make today',
    );
  });
});

describe('usable cheese dip on hand', () => {
  it('keeps counted cups and logged batches inside the 60-day shelf life', () => {
    assert.equal(CHEESE_DIP_SHELF_DAYS, 60);
    const stock = usableCheeseDipOnHand({
      productionLogs: [
        countRow({ onHand: 100, date: '2026-12-21' }),
        batchRow({ date: '2026-12-28', ts: '2026-12-29T00:07:29.779Z', batches: 1 }),
      ],
      deliveries: [],
      today: '2026-12-29',
    });
    assert.equal(stock.usable, 250);
    assert.equal(stock.fields.onHand, 100);
  });

  it('excludes counted cups and batches older than 60 Denver calendar days', () => {
    const stock = usableCheeseDipOnHand({
      productionLogs: [
        countRow({
          onHand: 80,
          date: '2026-10-29',
          ts: '2026-10-29T18:00:00.000Z',
        }),
        batchRow({ date: '2026-10-30', ts: '2026-10-30T18:00:00.000Z', batches: 1 }),
        batchRow({ date: '2026-12-20', ts: '2026-12-20T18:00:00.000Z', batches: 1 }),
      ],
      deliveries: [],
      today: '2026-12-29',
    });
    // Count 10/29 is 61 days before 12/29. Batch 10/30 is 60 days and stays.
    // Batch 12/20 stays. 0 + 150 + 150 = 300.
    assert.equal(stock.usable, 300);
  });

  it('does not deduct a delivery the PR #284 count rule already skipped', () => {
    const deliveries = [{
      ...order('tf-old', '2026-12-21', 'TF', 150, 'delivered'),
      _confirmedAt: '2026-12-22T03:34:49.251Z',
    }];
    const stock = usableCheeseDipOnHand({
      productionLogs: [countRow({ onHand: 100 })],
      deliveries,
      today: '2026-12-29',
    });
    assert.equal(stock.usable, 100);
  });

  it('holds unconfirmed cheese dated today or earlier out of usable stock', () => {
    const stock = usableCheeseDipOnHand({
      productionLogs: [countRow({ onHand: 362, date: '2026-12-28', ts: '2026-12-28T18:00:00.000Z' })],
      deliveries: [
        order('willies', '2026-12-29', 'Willies Lounge', 32),
        order('tf', '2026-12-30', 'TF', 50),
        order('buf', '2026-12-29', 'BUFFER - cheese dip', 150),
      ],
      today: '2026-12-29',
    });
    assert.equal(stock.usable, 330);
  });
});

describe('need window, BUFFER freeze, and overdue', () => {
  it('counts cups through the next open production day and skips 1/4', () => {
    assert.equal(cheeseDipNeedThroughDate('2026-12-29'), '2026-12-30');
    const plan = cheeseDoughCardPlan({
      productionLogs: [],
      deliveries: [
        order('willies', '2026-12-29', 'Willies Lounge', 32),
        order('tf', '2026-12-30', 'TF', 50),
        order('fisher', '2026-12-30', 'Fisher', 80),
        order('tfb', '2026-12-30', 'TF Brewing', 100),
        order('buf', '2026-12-30', 'BUFFER - cheese dip 12/29', 150),
        order('later', '2027-01-04', 'TF Brewing', 50),
      ],
      today: '2026-12-29',
    });
    assert.equal(plan.packCups, 230);
    assert.equal(plan.bufferCups, 150);
    assert.equal(plan.cupsNeeded, 380);
    assert.equal(plan.packLines.some((line) => line.customer === 'Willies Lounge'), false);
    assert.equal(plan.packLines.some((line) => line.deliveryDate === '2027-01-04'), false);
    assert.equal(plan.freezeLines.length, 1);
    assert.equal(plan.freezeLines[0].overdue, false);
  });

  it('labels BUFFER as freeze and never overdue', () => {
    const buffer = {
      customer: 'BUFFER - cheese dip 12/29',
      cups: 150,
      bulkBags: 0,
      qty: 150,
      deliveryDate: '2026-12-30',
    };
    const split = splitCheeseCovers([
      {
        customer: 'TF', cups: 50, bulkBags: 0, qty: 50, deliveryDate: '2026-12-30',
      },
      buffer,
    ]);
    assert.equal(split.pack.length, 1);
    assert.equal(split.freeze.length, 1);
    assert.equal(cheeseDeliveryLineOverdue(buffer, '2026-12-29'), false);
    assert.match(formatCheeseFreezeLine(buffer, 'es'), /Congelar/);
    assert.doesNotMatch(formatCheeseFreezeLine(buffer, 'es'), /atrasado|overdue|Empacar|Pack/);
    assert.equal(cheeseCoverOverdue([buffer], '2026-12-29'), false);
  });

  it('marks pack today for the next open delivery day and overdue only when the date has passed', () => {
    const tomorrow = {
      customer: 'TF', cups: 50, bulkBags: 0, qty: 50, deliveryDate: '2026-12-30', today: '2026-12-29',
    };
    const past = {
      customer: 'TF', cups: 50, bulkBags: 0, qty: 50, deliveryDate: '2026-12-28', today: '2026-12-29',
    };
    assert.equal(cheeseDeliveryLineOverdue(tomorrow, '2026-12-29'), false);
    assert.equal(cheeseDeliveryLinePackToday(tomorrow, '2026-12-29'), true);
    assert.match(formatCheeseDoughLine(tomorrow, 'es'), /Empacar hoy \/ Pack today/);
    assert.doesNotMatch(formatCheeseDoughLine(tomorrow, 'es'), /atrasado|overdue/);
    assert.equal(cheeseDeliveryLineOverdue(past, '2026-12-29'), true);
    assert.equal(cheeseDeliveryLinePackToday(past, '2026-12-29'), false);
    assert.match(formatCheeseDoughLine({ ...past, overdue: true }, 'es'), /atrasado \/ overdue/);
  });

  it('writes Spanish-first pack and freeze headlines', () => {
    const plan = {
      packCups: 230,
      freezeCups: 250,
      bufferCups: 150,
      roundingExtra: 100,
      batches: 1,
    };
    assert.equal(
      cheeseDoughPackHeadline(plan, 'es'),
      'Empacar: 230 vasos para entregas / Pack: 230 cups for deliveries',
    );
    assert.equal(
      cheeseDoughFreezeHeadline(plan, 'es'),
      'Congelar: 250 vasos / Freeze: 250 cups',
    );
    assert.deepEqual(cheeseDoughFreezeSubLines(plan, 'es'), [
      'Reserva / Buffer 150',
      'Extra de la tanda / Extra from batch 100',
    ]);
  });
});

describe('12/29 snapshot replay', () => {
  const fixture = JSON.parse(readFileSync(
    new URL('./fixtures/count-2026-12-29-snapshot.json', import.meta.url),
    'utf8',
  ));

  function replay() {
    const prod = resolveProductionLogs(fixture.productionLogs);
    const meta = makeSkuMeta(prod.skuConfig);
    const allDeliveries = resolveDeliveries(fixture.deliveryLogs, {
      shapeOnlyEnabled: true,
      skuConfig: prod.skuConfig,
    });
    const inventory = getInventoryReport({
      productionLogs: prod.productionLogs,
      productionState: prod.state,
      allDeliveries,
      skuAliases: prod.skuAliases,
      latestInventoryTs: prod.latestInventoryTs,
      getBatchSize: meta.getBatchSize,
      getTraySize: meta.getTraySize,
    });
    const plan = cheeseDoughCardPlan({
      productionLogs: prod.productionLogs,
      deliveries: allDeliveries,
      skuAliases: prod.skuAliases,
      today: '2026-12-29',
    });
    return { plan, inventory };
  }

  it('makes 1 batch, packs 230, and freezes 150 plus rounding extra', () => {
    const { plan, inventory } = replay();
    const effective = (inventory.effective.coldFerment[CHEESE] || 0)
      + (inventory.effective.frozen[CHEESE] || 0)
      + (inventory.effective.onHand?.[CHEESE] || 0);
    assert.equal(effective, 362);
    assert.equal(plan.usableOnHand, 330);
    assert.equal(plan.stock.fields.onHand, 100);
    assert.equal(plan.stock.countDate, '2026-12-21');
    assert.equal(plan.throughDate, '2026-12-30');
    assert.equal(plan.packCups, 230);
    assert.equal(plan.bufferCups, 150);
    assert.equal(plan.cupsNeeded, 380);
    assert.equal(plan.batches, 1);
    assert.equal(plan.roundingExtra, 100);
    assert.equal(plan.freezeCups, 250);
    assert.deepEqual(
      plan.packLines.map((line) => `${line.customer} ${line.cups}`),
      ['Fisher 80', 'TF 50', 'TF Brewing 100'],
    );
    assert.equal(plan.packLines.some((line) => line.customer === 'Willies Lounge'), false);
    assert.equal(plan.freezeLines[0].customer, 'BUFFER - cheese dip 12/29');
    assert.equal(plan.freezeLines[0].overdue, false);
    assert.equal(plan.packLines.every((line) => line.overdue), false);
    assert.equal(plan.packLines.every((line) => line.packToday), true);
    assert.match(cheeseDoughMakeHeadline(plan, 'es'), /Hacer hoy: 1 tanda de salsa de queso/);
    assert.equal(cheeseDoughFreezeHeadline(plan, 'es'), 'Congelar: 250 vasos / Freeze: 250 cups');
    assert.deepEqual(cheeseDoughFreezeSubLines(plan, 'es'), [
      'Reserva / Buffer 150',
      'Extra de la tanda / Extra from batch 100',
    ]);
  });
});

describe('production page uses the dough cheese card', () => {
  it('wires the make / pack / freeze card and keeps BUFFER off the pack bar', () => {
    const html = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');
    assert.match(html, /cheese-dough-card\.js\?v=2026-12-29-cheese-card-3/);
    assert.match(html, /cheeseDoughMakeHeadline/);
    assert.match(html, /cheeseDoughPackHeadline/);
    assert.match(html, /cheeseDoughFreezeHeadline/);
    assert.match(html, /cheeseDoughViewPlan/);
    assert.match(html, /formatCheeseFreezeLine/);
    assert.match(html, /splitCheeseCovers/);
    assert.match(html, /Hacer hoy:|cheeseDoughMakeHeadline\(plan, lang\)/);
    assert.match(html, /userRole === 'dips' \|\| userRole === 'foh'/);
    assert.match(html, /deliveries: allDeliveries/);
    assert.match(html, /productionLogs,/);
  });
});

describe('live page log shape', () => {
  const fixture = JSON.parse(readFileSync(
    new URL('./fixtures/count-2026-12-29-snapshot.json', import.meta.url),
    'utf8',
  ));

  function livePageInputs(extraDeliveryLogs = []) {
    const prod = resolveProductionLogs(fixture.productionLogs);
    const deliveryLogs = [...fixture.deliveryLogs, ...extraDeliveryLogs];
    const allDeliveries = resolveDeliveries(deliveryLogs, {
      shapeOnlyEnabled: true,
      skuConfig: prod.skuConfig,
    });
    return {
      productionLogs: fixture.productionLogs,
      deliveries: allDeliveries,
      skuAliases: prod.skuAliases,
    };
  }

  it('keeps usable cups when stale pre-count cheese orders are still scheduled', () => {
    const stale = {
      action: 'create',
      deliveryId: 'stale-christkindl-cheese',
      customer: 'Christkindlmarket SLC',
      date: '2026-12-02',
      type: 'delivery',
      status: 'scheduled',
      lineItems: JSON.stringify([{ sku: CHEESE, quantity: 1648 }]),
      timeStamp: '2026-11-01T12:00:00.000Z',
    };
    const inputs = livePageInputs([stale]);
    const plan = cheeseDoughCardPlan({ ...inputs, today: '2026-12-29' });
    assert.equal(plan.stock.countDate, '2026-12-21');
    assert.equal(plan.stock.fields.onHand, 100);
    assert.equal(plan.usableOnHand, 330);
    assert.equal(plan.batches, 1);
    assert.equal(plan.packCups, 230);
    assert.equal(plan.freezeCups, 250);
    assert.equal(plan.roundingExtra, 100);
    assert.match(cheeseDoughMakeHeadline(plan, 'es'), /Hacer hoy: 1 tanda de salsa de queso/);
    assert.equal(cheeseDoughFreezeHeadline(plan, 'es'), 'Congelar: 250 vasos / Freeze: 250 cups');
  });

  it('does not schedule the same cheese batch on 12/29 and 12/30', () => {
    const inputs = livePageInputs();
    const todayPlan = cheeseDoughViewPlan({
      ...inputs, today: '2026-12-29', viewDate: '2026-12-29',
    });
    const tomorrowPlan = cheeseDoughViewPlan({
      ...inputs, today: '2026-12-29', viewDate: '2026-12-30',
    });
    assert.equal(todayPlan.batches, 1);
    assert.equal(todayPlan.packCups, 230);
    assert.equal(todayPlan.freezeCups, 250);
    assert.equal(tomorrowPlan.batches, 0);
    assert.equal(tomorrowPlan.nothingToMake, true);
  });
});
