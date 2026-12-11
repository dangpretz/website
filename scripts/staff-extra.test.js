/* eslint-env node */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { lotCodeFromDate } from './barcode-parse.js';
import {
  BAGS_PER_CASE,
  bagsPerCaseFor,
  BATCH_SIZES,
  CASE_SIZES,
  getInventoryReport,
} from './inventory.js';
import {
  bakeExtraLogRow,
  boxesToBatches,
  doughExtraLogRow,
  extraBatchesBySku,
  pretzelsToBatches,
} from './staff-extra.js';

const DATE = '2026-12-11';
const PLAIN = '7oz plain';
const TEN = '10oz plain';
const MAMMOTH = '21oz mammoth pretzel';

describe('extra batch log rows', () => {
  it('writes a shape_done row on the dough lot for that day', () => {
    const row = doughExtraLogRow({
      date: DATE,
      sku: PLAIN,
      batches: 2,
      workers: 2,
      timeStamp: '2026-12-11T18:00:00.000Z',
    });
    assert.equal(row.action, 'shape_done');
    assert.equal(row.date, DATE);
    assert.equal(row.lot, '261211');
    assert.equal(row.lot, lotCodeFromDate(DATE));
    assert.equal(row.workers, 2);
    assert.equal(Object.hasOwn(row, 'case_packed'), false);
    const comps = JSON.parse(row.completions);
    assert.deepEqual(comps, [{ sku: PLAIN, batches: 2, extra: 1 }]);
  });

  it('writes a bfp_done row and does not pack a case', () => {
    const batches = boxesToBatches(2, CASE_SIZES[PLAIN], BATCH_SIZES[PLAIN]);
    const row = bakeExtraLogRow({
      date: DATE,
      sku: PLAIN,
      batches,
      workers: 2,
      timeStamp: '2026-12-11T18:00:00.000Z',
    });
    assert.equal(row.action, 'bfp_done');
    assert.equal(row.date, DATE);
    assert.equal(Object.hasOwn(row, 'lot'), false);
    assert.equal(Object.hasOwn(row, 'case_packed'), false);
    assert.equal(JSON.parse(row.completions)[0].batches, (2 * 32) / 72);
    assert.equal(JSON.parse(row.completions)[0].extra, 1);
  });

  it('undo nets the extra back to zero and keeps the dough lot', () => {
    const saved = doughExtraLogRow({
      date: DATE, sku: PLAIN, batches: 2, workers: 2, timeStamp: 't1',
    });
    const undone = doughExtraLogRow({
      date: DATE, sku: PLAIN, batches: -2, workers: 2, timeStamp: 't2',
    });
    const net = extraBatchesBySku([saved, undone], { action: 'shape_done', date: DATE });
    assert.equal(net[PLAIN], 0);
    assert.equal(undone.lot, '261211');
    assert.equal(JSON.parse(undone.completions)[0].extra, 1);
  });

  it('still adds dough and still bakes through the existing inventory math', () => {
    const shaped = doughExtraLogRow({
      date: DATE, sku: PLAIN, batches: 2, workers: 2, timeStamp: '2026-12-11T18:00:00.000Z',
    });
    const baked = bakeExtraLogRow({
      date: DATE, sku: PLAIN, batches: 32 / 72, workers: 2, timeStamp: '2026-12-11T19:00:00.000Z',
    });
    const result = getInventoryReport({
      productionLogs: [shaped, baked],
      productionState: {},
      allDeliveries: [],
      skuAliases: {},
      latestInventoryTs: null,
      getBatchSize: (sku) => BATCH_SIZES[sku] || 0,
    });
    assert.equal(result.effective.coldFerment[PLAIN], 144 - 32);
    assert.equal(result.effective.frozen[PLAIN], 32);
    assert.equal(result.packedCases, undefined);
  });

  it('ignores scheduled completions that are not extras', () => {
    const scheduled = {
      action: 'shape_done',
      date: DATE,
      completions: JSON.stringify([{ sku: PLAIN, batches: 1 }]),
    };
    const extra = doughExtraLogRow({
      date: DATE, sku: TEN, batches: 1, workers: 2, timeStamp: 't',
    });
    const net = extraBatchesBySku([scheduled, extra], { action: 'shape_done', date: DATE });
    assert.equal(net[PLAIN], undefined);
    assert.equal(net[TEN], 1);
  });
});

describe('catalog units for the extra amount', () => {
  it('uses each SKU batch size instead of a fixed 72', () => {
    assert.equal(BATCH_SIZES[PLAIN], 72);
    assert.equal(BATCH_SIZES[TEN], 48);
    assert.equal(BATCH_SIZES[MAMMOTH], 24);
    assert.notEqual(BATCH_SIZES[TEN], BATCH_SIZES[PLAIN]);
  });

  it('counts bake extras in catalog boxes', () => {
    assert.equal(CASE_SIZES[PLAIN], 32);
    assert.equal(CASE_SIZES[TEN], 12);
    assert.equal(CASE_SIZES[MAMMOTH], 25);
    assert.equal(boxesToBatches(1, 32, 72), 32 / 72);
    assert.equal(boxesToBatches(3, 12, 48), 36 / 48);
    assert.equal(boxesToBatches(1, 25, 24), 25 / 24);
    assert.equal(boxesToBatches(1, 0, 48), 0);
    assert.equal(pretzelsToBatches(48, 48), 1);
  });

  it('shows bags only where the catalog configures them', () => {
    assert.deepEqual(bagsPerCaseFor(PLAIN), { count: 8, each: 4 });
    assert.equal(BAGS_PER_CASE[PLAIN].count * BAGS_PER_CASE[PLAIN].each, CASE_SIZES[PLAIN]);
    assert.equal(bagsPerCaseFor(TEN), null);
    assert.equal(bagsPerCaseFor(MAMMOTH), null);
    assert.equal(bagsPerCaseFor('7oz hot dog plain'), null);
    assert.equal(bagsPerCaseFor('plain bombs'), null);
    assert.deepEqual(
      bagsPerCaseFor('6.5oz plain'),
      { count: 8, each: 4 },
    );
    assert.deepEqual(
      bagsPerCaseFor(TEN, { [TEN]: { bagsPerCase: 2, pretzelsPerBag: 6 } }),
      { count: 2, each: 6 },
    );
  });
});

describe('crew phone wiring', () => {
  const html = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');
  const staff = html.slice(
    html.indexOf('function renderStaffDay'),
    html.indexOf('function renderWorkerDayView'),
  );
  const team = html.slice(
    html.indexOf('function renderTeamCard'),
    html.indexOf('function buildWorkerItems'),
  );

  it('puts the extra button on both crew screens, including an empty day', () => {
    assert.match(staff, /renderStaffExtraBlock\('shape', dateStr\)/);
    assert.match(staff, /renderStaffExtraBlock\('bfp', dateStr\)/);
    assert.match(staff, /Nada que formar hoy/);
    assert.match(staff, /Nada que hornear/);
    assert.match(html, /\+ Agregar tandas extra/);
    assert.match(html, /\+ Add extra batches/);
    assert.match(html, /\+ Agregar horneado extra/);
    assert.match(html, /\+ Add extra baked/);
    const shapeCall = staff.indexOf("renderStaffExtraBlock('shape'");
    const ingredients = staff.indexOf("Today's ingredients");
    const cleanMark = ['$', '{cleaning}'].join('');
    const shapeClean = staff.indexOf(cleanMark, shapeCall);
    assert.equal(shapeCall > 0 && shapeCall < ingredients, true);
    assert.equal(shapeClean > ingredients, true);
    const bakeCall = staff.indexOf("renderStaffExtraBlock('bfp'");
    const orders = staff.indexOf("Today's orders");
    const bakeClean = staff.indexOf(cleanMark, bakeCall);
    assert.equal(bakeCall > 0 && bakeCall < orders, true);
    assert.equal(bakeClean > orders, true);
  });

  it('keeps the manager unscheduled button on the team card', () => {
    assert.match(team, /data-extra-btn/);
    assert.match(team, /add_unsched/);
    assert.equal(staff.includes('openExtraSheet'), false);
    assert.match(html, /function openExtraSheet/);
    assert.match(html, /function saveExtra/);
  });

  it('saves through the extra log helpers and does not pack cases', () => {
    const save = html.slice(
      html.indexOf('async function saveStaffExtra'),
      html.indexOf('async function undoStaffExtra'),
    );
    assert.match(save, /doughExtraLogRow/);
    assert.match(save, /bakeExtraLogRow/);
    assert.equal(save.includes('case_packed'), false);
    assert.match(html, /data-extra-undo/);
    assert.match(html, /<summary>···<\/summary>/);
  });
});
