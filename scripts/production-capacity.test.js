/* eslint-env node */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  BFP_MAX_LEAD,
  BFP_MIN_LEAD,
  agedUnusedPretzels,
  bfpTakeFromDough,
  placeLeftoverDough,
  schedulePartialBfp,
} from './bfp-schedule.js';

const html = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');

function batchesPerWorker() {
  const match = html.match(/const BATCHES_PER_WORKER\s*=\s*(\d+)\s*;/);
  assert.ok(match, 'BATCHES_PER_WORKER is declared once as the daily rate');
  return Number(match[1]);
}

describe('production planner daily capacity', () => {
  it('caps each worker at 8 batches and keeps both teams at 2 workers by default', () => {
    assert.equal(batchesPerWorker(), 8);
    assert.equal(html.includes('BATCHES_PER_WORKER  = 6'), false);
    assert.match(html, /isNaN\(stored\) \? 2 : stored/);
    assert.match(html, /const minVal\s*=\s*type === 'shape' \? 0 : 1/);
    assert.match(html, /workers \* BATCHES_PER_WORKER/);
  });

  it('schedules a partial 7oz spicy bee bake in trays instead of dropping it', () => {
    assert.match(html, /bfpTakeFromDough\(/);
    assert.equal(html.includes('Math.floor((doughBalance[a.sku]'), false);
    assert.equal(BFP_MIN_LEAD, 1);
    assert.equal(BFP_MAX_LEAD, 3);
    // Friday 12/4. Delivery Monday 12/7 → bake window Fri 12/4 through Sun 12/6.
    // 68 ordered, 32 already frozen, 36 dough. 7oz spicy bee is 72 per batch, 9 per tray.
    const friday = schedulePartialBfp({
      today: '2026-12-04',
      deliveryDate: '2026-12-07',
      orderPretzels: 68,
      frozenPretzels: 32,
      doughPretzels: 36,
      batchSize: 72,
      traySize: 9,
    });
    assert.deepEqual(friday.window, { start: '2026-12-04', end: '2026-12-06' });
    assert.equal(friday.cards.length, 1);
    assert.equal(friday.cards[0].date, '2026-12-04');
    assert.equal(friday.cards[0].pieces, 36);
    assert.equal(friday.cards[0].trays, 4);
    assert.ok(friday.cards[0].date >= friday.window.start);
    assert.ok(friday.cards[0].date <= friday.window.end);
    // Delivery Tuesday 12/8 → window starts Saturday 12/5, so Friday stays empty.
    const saturday = schedulePartialBfp({
      today: '2026-12-04',
      deliveryDate: '2026-12-08',
      orderPretzels: 68,
      frozenPretzels: 32,
      doughPretzels: 36,
      batchSize: 72,
      traySize: 9,
    });
    assert.deepEqual(saturday.window, { start: '2026-12-05', end: '2026-12-07' });
    assert.equal(saturday.cards.length, 1);
    assert.equal(saturday.cards[0].date, '2026-12-05');
    assert.equal(saturday.cards[0].pieces, 36);
    assert.equal(saturday.cards[0].trays, 4);
  });

  it('bakes aged dough with no order on the next day that still has room', () => {
    const now = new Date('2026-12-04T18:00:00Z').getTime();
    const agedAt = new Date(now - (5 * 86400000)).toISOString();
    const freshAt = new Date(now - (1 * 86400000)).toISOString();
    assert.equal(agedUnusedPretzels({
      queue: [{ ts: agedAt, pretzels: 36 }, { ts: freshAt, pretzels: 72 }],
      consumedPretzels: 0,
      warnDays: 5,
      now,
    }), 36);
    assert.equal(agedUnusedPretzels({
      queue: [{ ts: agedAt, pretzels: 36 }],
      consumedPretzels: 36,
      warnDays: 5,
      now,
    }), 0);
    const openFriday = placeLeftoverDough({
      days: [
        {
          date: '2026-12-04', capacity: 16, usedBatches: 0, skus: [],
        },
        {
          date: '2026-12-05', capacity: 16, usedBatches: 0, skus: [],
        },
      ],
      sku: '7oz spicy bee',
      pretzels: 36,
      batchSize: 72,
      traySize: 9,
    });
    assert.equal(openFriday.length, 1);
    assert.equal(openFriday[0].date, '2026-12-04');
    assert.equal(openFriday[0].orders[0], 'leftover dough');
    assert.equal(Math.round(openFriday[0].batches * 72), 36);
    const fullFriday = placeLeftoverDough({
      days: [
        {
          date: '2026-12-04', capacity: 16, usedBatches: 16, skus: [],
        },
        {
          date: '2026-12-05', capacity: 16, usedBatches: 0, skus: [],
        },
      ],
      sku: '7oz plain',
      pretzels: 36,
      batchSize: 72,
      traySize: 9,
    });
    assert.equal(fullFriday.length, 1);
    assert.equal(fullFriday[0].date, '2026-12-05');
    assert.equal(bfpTakeFromDough({
      doughPretzels: 36, batchSize: 72, traySize: 9, demandBatches: 1,
    }), 0.5);
  });

  it('turns the default day into 16 batches and scales overrides by the same rate', () => {
    const rate = batchesPerWorker();
    const defaultWorkers = 2;
    assert.equal(defaultWorkers * rate, 16);
    assert.equal(3 * rate, 24);
    assert.equal(1 * rate, 8);
    assert.equal(0 * rate, 0);
  });
});
