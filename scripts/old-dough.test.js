/* eslint-env node */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { pendingBakeQuantities } from './bfp-pack.js';
import {
  BATCH_SIZES,
  DOUGH_AGE_FAIL_DAYS,
  DOUGH_AGE_WARN_DAYS,
  getInventoryReport,
} from './inventory.js';
import {
  OLD_DOUGH_ALERT_DAYS,
  denverCalendarAgeDays,
  doughDiscardLogRow,
  oldDoughActionsForDate,
  oldDoughAlertRows,
  oldDoughBakeLogRow,
  oldDoughCardCopy,
  oldDoughRowText,
} from './old-dough.js';

const MAMMOTH = '21oz mammoth pretzel';
const PLAIN = '10oz plain';
const CHEESE = '3oz cheese dip';

function batchSize(sku) {
  return BATCH_SIZES[sku] || 0;
}

function report(logs) {
  return getInventoryReport({
    productionLogs: logs,
    productionState: {},
    allDeliveries: [],
    skuAliases: {},
    latestInventoryTs: null,
    getBatchSize: batchSize,
  });
}

function count(date, ts, snaps) {
  return {
    action: 'inventory',
    date,
    timeStamp: ts,
    snapshots: JSON.stringify(snaps),
  };
}

describe('denver calendar age', () => {
  it('counts 5+ America/Denver calendar days, not rolling 24-hour periods', () => {
    assert.equal(OLD_DOUGH_ALERT_DAYS, 5);
    assert.equal(DOUGH_AGE_WARN_DAYS, 3);
    assert.equal(DOUGH_AGE_FAIL_DAYS, 4);
    // 11:30pm MST Dec 16 → 12:30am MST Dec 21 is 5 calendar days, under 5×24h.
    const shaped = '2026-12-17T06:30:00.000Z';
    const now = new Date('2026-12-21T07:30:00.000Z');
    assert.equal(denverCalendarAgeDays(shaped, now), 5);
    const rolling = (now.getTime() - new Date(shaped).getTime()) / 86400000;
    assert.ok(rolling < 5);
  });

  it('rolls the Denver day at midnight, including across spring-forward DST', () => {
    // Mar 8 2026 1:30am MST, then Mar 13 12:30am MDT after the DST jump.
    const shaped = '2026-03-08T08:30:00.000Z';
    const beforeFive = new Date('2026-03-12T08:30:00.000Z');
    const onFive = new Date('2026-03-13T06:30:00.000Z');
    assert.equal(denverCalendarAgeDays(shaped, beforeFive), 4);
    assert.equal(denverCalendarAgeDays(shaped, onFive), 5);
  });

  it('keeps a late-evening Denver shape on that calendar day through fall-back', () => {
    // Oct 31 11:30pm MDT. Nov 6 12:30am MST is 6 calendar days later.
    const shaped = '2026-11-01T05:30:00.000Z';
    const now = new Date('2026-11-06T07:30:00.000Z');
    assert.equal(denverCalendarAgeDays(shaped, now), 6);
  });
});

describe('old dough grouping', () => {
  const now = new Date('2026-12-21T18:00:00.000Z');

  it('groups same-SKU piles oldest first and skips dips and young dough', () => {
    const rows = oldDoughAlertRows({
      now,
      doughQueue: {
        [MAMMOTH]: [
          { ts: '2026-12-16T18:00:00.000Z', pretzels: 12, fromCount: true },
          { ts: '2026-12-15T18:00:00.000Z', pretzels: 8, fromCount: true },
        ],
        [PLAIN]: [
          { ts: '2026-12-14T18:00:00.000Z', pretzels: 16 },
          { ts: '2026-12-20T18:00:00.000Z', pretzels: 40 },
        ],
        [CHEESE]: [
          { ts: '2026-12-10T18:00:00.000Z', pretzels: 150 },
        ],
      },
    });
    assert.equal(rows.length, 2);
    assert.equal(rows[0].sku, PLAIN);
    assert.equal(rows[0].pretzels, 16);
    assert.equal(rows[0].ageDays, 7);
    assert.equal(rows[1].sku, MAMMOTH);
    assert.equal(rows[1].pretzels, 20);
    assert.equal(rows[1].trays, 10);
    assert.equal(rows[1].fromCount, true);
    assert.equal(rows[1].ageDays, 6);
  });

  it('labels count-dated dough in Spanish and English', () => {
    assert.equal(
      oldDoughRowText({
        sku: MAMMOTH,
        skuName: '21oz mammoth',
        pretzels: 20,
        trays: 10,
        ageDays: 5,
        fromCount: true,
        countDate: '2026-12-16',
        lang: 'es',
      }),
      '21oz mammoth · 20 pretzels · 10 charolas · 5+ días (desde el conteo del 16 dic)',
    );
    assert.equal(
      oldDoughRowText({
        sku: MAMMOTH,
        skuName: '21oz mammoth',
        pretzels: 20,
        trays: 10,
        ageDays: 5,
        fromCount: true,
        countDate: '2026-12-16',
        lang: 'en',
      }),
      '21oz mammoth · 20 pretzels · 10 trays · 5+ days (since Dec 16 count)',
    );
    assert.equal(oldDoughCardCopy('es').title, '⚠️ HORNEAR PRIMERO — MASA VIEJA');
    assert.equal(oldDoughCardCopy('en').title, '⚠️ BAKE FIRST — OLD DOUGH');
  });

  it('marks inventory-count dough as fromCount in the live queue', () => {
    const result = report([
      count('2026-12-16', '2026-12-16T18:00:00.000Z', [{
        sku: MAMMOTH, coldFerment: 20, frozen: 0, onHand: 0,
      }]),
    ]);
    assert.equal(result.doughQueue[MAMMOTH][0].fromCount, true);
    const rows = oldDoughAlertRows({
      doughQueue: result.doughQueue,
      now: new Date('2026-12-21T18:00:00.000Z'),
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].fromCount, true);
    assert.equal(rows[0].countDate, '2026-12-16');
    assert.equal(rows[0].ageDays, 5);
  });
});

describe('old dough bake and discard', () => {
  const start = count('2026-12-10', '2026-12-10T18:00:00.000Z', [
    {
      sku: MAMMOTH, coldFerment: 20, frozen: 4, onHand: 0,
    },
    {
      sku: PLAIN, coldFerment: 16, frozen: 0, onHand: 0,
    },
  ]);

  it('logs bfp_done, FIFO-bakes the oldest dough, and deducts Bake today', () => {
    const bake = oldDoughBakeLogRow({
      date: '2026-12-21',
      sku: MAMMOTH,
      pretzels: 20,
      batchSize: BATCH_SIZES[MAMMOTH],
      timeStamp: '2026-12-21T16:00:00.000Z',
    });
    const result = report([start, bake]);
    assert.equal(result.effective.coldFerment[MAMMOTH], 0);
    assert.equal(result.effective.frozen[MAMMOTH], 24);
    assert.equal((result.doughQueue[MAMMOTH] || []).length, 0);
    const pending = pendingBakeQuantities({
      openOrderPretzels: { [MAMMOTH]: 20 },
      bakedPretzels: { [MAMMOTH]: 20 },
      deliveredPretzels: {},
      workNeedPretzels: { [MAMMOTH]: 20 },
    });
    assert.equal(pending[MAMMOTH], undefined);
    const undo = oldDoughBakeLogRow({
      date: '2026-12-21',
      sku: MAMMOTH,
      pretzels: -20,
      batchSize: BATCH_SIZES[MAMMOTH],
      timeStamp: '2026-12-21T16:05:00.000Z',
    });
    const restored = report([start, bake, undo]);
    assert.equal(restored.effective.coldFerment[MAMMOTH], 20);
    assert.equal(restored.effective.frozen[MAMMOTH], 4);
    const actions = oldDoughActionsForDate([bake, undo], '2026-12-21');
    assert.equal(actions.baked[MAMMOTH] || 0, 0);
  });

  it('discards cooler dough without adding frozen stock, then Undo restores it', () => {
    const discard = doughDiscardLogRow({
      date: '2026-12-21',
      sku: MAMMOTH,
      pieces: 20,
      trays: 10,
      note: 'Gone / discarded',
      timeStamp: '2026-12-21T16:00:00.000Z',
      id: '11111111-1111-4111-8111-111111111111',
    });
    assert.equal(discard.action, 'dough_discard');
    assert.equal(discard.sku, MAMMOTH);
    assert.equal(discard.pieces, 20);
    assert.equal(discard.trays, 10);
    const gone = report([start, discard]);
    assert.equal(gone.effective.coldFerment[MAMMOTH], 0);
    assert.equal(gone.effective.frozen[MAMMOTH], 4);
    assert.equal((gone.doughQueue[MAMMOTH] || []).length, 0);
    assert.equal(gone.alerts.doughDiscards.length, 1);
    assert.equal(gone.alerts.doughDiscards[0].note, 'Gone / discarded');
    const undo = doughDiscardLogRow({
      date: '2026-12-21',
      sku: MAMMOTH,
      pieces: -20,
      trays: -10,
      timeStamp: '2026-12-21T16:05:00.000Z',
      id: '22222222-2222-4222-8222-222222222222',
    });
    const restored = report([start, discard, undo]);
    assert.equal(restored.effective.coldFerment[MAMMOTH], 20);
    assert.equal(restored.effective.frozen[MAMMOTH], 4);
    assert.equal(restored.doughQueue[MAMMOTH][0].pretzels, 20);
    assert.equal(restored.doughQueue[MAMMOTH][0].fromCount, true);
    assert.equal(restored.alerts.doughDiscards.length, 0);
  });
});

describe('BFP phone wiring', () => {
  const page = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');

  it('puts the red old-dough card above Bake today and drops the passive age line there', () => {
    const staff = page.slice(
      page.indexOf('function renderStaffDay'),
      page.indexOf('function renderWorkerDayView'),
    );
    assert.match(staff, /\$\{banners\}/);
    assert.match(staff, /\$\{oldDoughCard\(\)\}/);
    assert.ok(staff.indexOf('oldDoughCard()') < staff.indexOf('Hornear hoy'));
    const bakeBlock = staff.slice(staff.indexOf('Hornear hoy'));
    assert.equal(bakeBlock.includes('doughAgeLines()'), false);
    assert.match(page, /data-old-dough-bake/);
    assert.match(page, /data-old-dough-discard/);
    assert.match(page, /doughDiscardLogRow/);
    assert.match(page, /oldDoughCardCopy/);
  });
});
