/* eslint-env node */
/* eslint-disable no-underscore-dangle */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  COUNT_ALREADY_LOADED_BACKFILL,
  getInventoryReport,
  makeSkuMeta,
  resolveDeliveries,
  resolveProductionLogs,
} from './inventory.js';

const PLAIN = '10oz plain';
const TWIST = '4oz twist plain';
const BBK = '4oz twist bbk';
const SPICY = '10oz spicy bee';
const COUNT_DATE = '2026-12-21';
const SAVE_TS = '2026-12-22T03:43:44.645Z';
const PHYSICAL_TS = '2026-12-22T00:39:00.000Z';

function batchSize(sku) {
  if (sku === TWIST || sku === BBK || sku === '4oz twist spicy bee') return 108;
  if (sku === PLAIN || sku === SPICY || sku === '10oz bbk') return 48;
  return 0;
}

function report(logs, deliveries) {
  return getInventoryReport({
    productionLogs: logs,
    productionState: {},
    allDeliveries: deliveries,
    skuAliases: {},
    latestInventoryTs: null,
    getBatchSize: batchSize,
  });
}

function countRow({
  date = COUNT_DATE,
  ts = SAVE_TS,
  countedAt = PHYSICAL_TS,
  alreadyLoadedIds,
  sku = PLAIN,
  frozen = 100,
} = {}) {
  const row = {
    action: 'inventory',
    date,
    timeStamp: ts,
    snapshots: JSON.stringify([{
      sku, coldFerment: 0, frozen, onHand: 0,
    }]),
  };
  if (countedAt) row.countedAt = countedAt;
  if (alreadyLoadedIds) row.alreadyLoadedIds = JSON.stringify(alreadyLoadedIds);
  return row;
}

function ship({
  id, date, ts, sku = PLAIN, qty = 40, scannedAt = '',
}) {
  return {
    deliveryId: id,
    customer: 'Test',
    date,
    status: 'delivered',
    _confirmedAt: ts,
    _scannedAt: scannedAt,
    lineItems: JSON.stringify([{ sku, quantity: qty }]),
  };
}

function frozenOf(result, sku = PLAIN) {
  return result.effective.frozen[sku] || 0;
}

describe('count delivery deduction', () => {
  it('does not deduct a count+1 delivery that was marked already loaded', () => {
    const result = report(
      [countRow({
        date: '2026-12-28',
        ts: '2026-12-29T03:00:00.000Z',
        countedAt: '2026-12-29T00:00:00.000Z',
        alreadyLoadedIds: ['moved-1'],
      })],
      [ship({
        id: 'moved-1',
        date: '2026-12-29',
        ts: '2026-12-29T18:00:00.000Z',
      })],
    );
    assert.equal(frozenOf(result), 100);
    assert.equal(result.deductionExplanations[0].decision, 'skipped');
  });

  it('deducts a delivery confirmed after the physical count and the save', () => {
    const result = report(
      [countRow({
        date: '2026-12-28',
        ts: '2026-12-28T20:00:00.000Z',
        countedAt: '2026-12-28T18:00:00.000Z',
      })],
      [ship({
        id: 'later-1',
        date: '2026-12-29',
        ts: '2026-12-28T21:00:00.000Z',
      })],
    );
    assert.equal(frozenOf(result), 60);
    assert.equal(result.deductionExplanations[0].decision, 'deducted');
  });

  it('does not deduct a delivery confirmed between physical count and save', () => {
    const result = report(
      [countRow({
        date: '2026-12-28',
        ts: '2026-12-28T20:43:00.000Z',
        countedAt: '2026-12-28T17:39:00.000Z',
      })],
      [ship({
        id: 'between-1',
        date: '2026-12-28',
        ts: '2026-12-28T19:00:00.000Z',
      })],
    );
    assert.equal(frozenOf(result), 100);
    assert.equal(result.deductionExplanations[0].decision, 'skipped');
  });

  it('still skips deliveries dated before the count', () => {
    const result = report(
      [countRow({
        date: '2026-12-28',
        ts: '2026-12-28T20:00:00.000Z',
        countedAt: '2026-12-28T18:00:00.000Z',
      })],
      [ship({
        id: 'before-1',
        date: '2026-12-27',
        ts: '2026-12-28T21:00:00.000Z',
      })],
    );
    assert.equal(frozenOf(result), 100);
    assert.equal(result.deductionExplanations[0].decision, 'skipped');
  });

  it('honors the already-loaded checkbox ids on the count', () => {
    const loaded = report(
      [
        countRow({
          date: '2026-12-28',
          ts: '2026-12-28T20:00:00.000Z',
          countedAt: '2026-12-28T18:00:00.000Z',
        }),
        {
          action: 'weekly_count_loaded',
          date: '2026-12-28',
          alreadyLoadedIds: JSON.stringify(['box-1']),
          countedAt: '2026-12-28T18:00:00.000Z',
          timeStamp: '2026-12-28T20:05:00.000Z',
        },
      ],
      [ship({
        id: 'box-1',
        date: '2026-12-29',
        ts: '2026-12-29T16:00:00.000Z',
      })],
    );
    assert.equal(frozenOf(loaded), 100);
    const unchecked = report(
      [
        countRow({
          date: '2026-12-28',
          ts: '2026-12-28T20:00:00.000Z',
          countedAt: '2026-12-28T18:00:00.000Z',
        }),
        {
          action: 'weekly_count_loaded',
          date: '2026-12-28',
          alreadyLoadedIds: JSON.stringify(['box-1']),
          timeStamp: '2026-12-28T20:05:00.000Z',
        },
        {
          action: 'weekly_count_loaded',
          date: '2026-12-28',
          alreadyLoadedIds: JSON.stringify([]),
          timeStamp: '2026-12-28T20:06:00.000Z',
        },
      ],
      [ship({
        id: 'box-1',
        date: '2026-12-29',
        ts: '2026-12-29T16:00:00.000Z',
      })],
    );
    assert.equal(frozenOf(unchecked), 60);
  });

  it('uses barcode-scan time when the scan happened before the count', () => {
    const result = report(
      [countRow({
        date: '2026-12-28',
        ts: '2026-12-28T20:00:00.000Z',
        countedAt: '2026-12-28T18:00:00.000Z',
      })],
      [ship({
        id: 'scan-1',
        date: '2026-12-29',
        ts: '2026-12-29T16:00:00.000Z',
        scannedAt: '2026-12-28T17:00:00.000Z',
      })],
    );
    assert.equal(frozenOf(result), 100);
  });

  it('records barcode scan time on resolved deliveries', () => {
    const resolved = resolveDeliveries([
      {
        action: 'create',
        deliveryId: 'scan-1',
        customer: 'Test',
        date: '2026-12-29',
        status: 'scheduled',
        lineItems: '[]',
        timeStamp: '2026-12-20T12:00:00.000Z',
      },
      {
        action: 'barcodes',
        deliveryId: 'scan-1',
        barcodes: '["A"]',
        timeStamp: '2026-12-28T17:00:00.000Z',
      },
      {
        action: 'confirm',
        deliveryId: 'scan-1',
        timeStamp: '2026-12-29T16:00:00.000Z',
      },
    ]);
    assert.equal(resolved[0]._scannedAt, '2026-12-28T17:00:00.000Z');
    assert.equal(resolved[0]._confirmedAt, '2026-12-29T16:00:00.000Z');
  });
});

describe('2026-12-21 already-loaded backfill', () => {
  it('records the Denver physical count time and the two loaded dates', () => {
    assert.equal(COUNT_ALREADY_LOADED_BACKFILL['2026-12-21'].countedAt, PHYSICAL_TS);
    assert.deepEqual(
      COUNT_ALREADY_LOADED_BACKFILL['2026-12-21'].deliveryDates,
      ['2026-12-21', '2026-12-22'],
    );
  });

  it('does not deduct 12/22 Sysco twists from the 12/21 count', () => {
    const result = report(
      [{
        action: 'inventory',
        date: COUNT_DATE,
        timeStamp: SAVE_TS,
        snapshots: JSON.stringify([
          {
            sku: TWIST, coldFerment: 84, frozen: 40, onHand: 0,
          },
          {
            sku: BBK, coldFerment: 0, frozen: 40, onHand: 0,
          },
        ]),
      }],
      [
        {
          deliveryId: '1b59a783-4372-430e-bd83-08737925d5a8',
          customer: 'Sysco Intermountain',
          date: '2026-12-22',
          status: 'delivered',
          _confirmedAt: '2026-12-22T17:26:05.648Z',
          lineItems: JSON.stringify([
            { sku: TWIST, quantity: 2760 },
            { sku: BBK, quantity: 1280 },
          ]),
        },
      ],
    );
    assert.equal(result.effective.coldFerment[TWIST], 84);
    assert.equal(result.effective.frozen[TWIST], 40);
    assert.equal(result.effective.frozen[BBK], 40);
    assert.equal(result.deductionExplanations[0].decision, 'skipped');
  });
});

describe('12/29 snapshot replay', () => {
  const fixture = JSON.parse(readFileSync(
    new URL('./fixtures/count-2026-12-29-snapshot.json', import.meta.url),
    'utf8',
  ));

  function replay({ skipDates = [] } = {}) {
    const prod = resolveProductionLogs(fixture.productionLogs);
    const meta = makeSkuMeta(prod.skuConfig);
    const resolved = resolveDeliveries(fixture.deliveryLogs, {
      shapeOnlyEnabled: true,
      skuConfig: prod.skuConfig,
    });
    const allDeliveries = resolved.map((delivery) => (
      skipDates.includes(delivery.date)
        ? { ...delivery, status: 'scheduled', _confirmedAt: '' }
        : delivery
    ));
    const inventory = getInventoryReport({
      productionLogs: prod.productionLogs,
      productionState: prod.state,
      allDeliveries,
      skuAliases: prod.skuAliases,
      latestInventoryTs: prod.latestInventoryTs,
      getBatchSize: meta.getBatchSize,
      getTraySize: meta.getTraySize,
    });
    return {
      prod, meta, allDeliveries, inventory,
    };
  }

  function batchesNeeded(state, skus) {
    const demand = {};
    state.allDeliveries.forEach((delivery) => {
      if (['delivered', 'picked_up', 'cancelled'].includes(delivery.status)) return;
      if ((delivery.date || '') < '2026-12-29') return;
      let items = [];
      try { items = JSON.parse(delivery.lineItems || '[]'); } catch (err) { items = []; }
      items.forEach((item) => {
        if (!skus.includes(item.sku)) return;
        demand[item.sku] = (demand[item.sku] || 0) + (Number(item.quantity) || 0);
      });
    });
    const out = {};
    skus.forEach((sku) => {
      const have = (state.inventory.effective.coldFerment[sku] || 0)
        + (state.inventory.effective.frozen[sku] || 0);
      const needP = Math.max(0, (demand[sku] || 0) - have);
      const bs = state.meta.getBatchSize(sku) || 1;
      out[sku] = Math.ceil(needP / bs);
    });
    return out;
  }

  it('removing only the 12/22 double subtraction adds 0 extra dough batches', () => {
    const watched = [PLAIN, '10oz bbk', SPICY, TWIST, BBK, '4oz twist spicy bee'];
    const fixed = replay();
    const onlyTwelveTwentyTwoSkipped = replay({ skipDates: ['2026-12-22'] });

    const sysco = fixed.inventory.deductionExplanations.find((row) => (
      row.deliveryId === '1b59a783-4372-430e-bd83-08737925d5a8'
    ));
    assert.equal(sysco.decision, 'skipped');
    fixture.deliveryLogs
      .filter((row) => row.date === '2026-12-22' || row.date === '2026-12-21')
      .forEach((row) => {
        if (!row.deliveryId) return;
        const explained = fixed.inventory.deductionExplanations.find((item) => (
          item.deliveryId === row.deliveryId
        ));
        if (explained) assert.equal(explained.decision, 'skipped');
      });

    const fixedBatches = batchesNeeded(fixed, watched);
    const baselineBatches = batchesNeeded(onlyTwelveTwentyTwoSkipped, watched);
    watched.forEach((sku) => {
      assert.equal(
        fixedBatches[sku] - baselineBatches[sku],
        0,
        `${sku} extra batches from the 12/22 double subtraction`,
      );
    });
  });
});
