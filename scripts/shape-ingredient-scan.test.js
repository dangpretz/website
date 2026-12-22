/* eslint-env node */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { matchIngredient } from './barcode-parse.js';
import {
  buildScanRow,
  buildUndoRow,
  denverScanDate,
  groupShapeIngredients,
  ingredientDisplayName,
  latestGroupItem,
  resolveShapeIngredients,
} from './shape-ingredient-scan.js';

const catalog = [
  { id: 'usf-8091092', name: 'Flour', usFoodsCode: '8091092' },
];

describe('scan row schema', () => {
  it('writes matched and pending rows with the inventory fields', () => {
    const matched = matchIngredient('1234568091092999', catalog);
    const row = buildScanRow({
      raw: '1234568091092999',
      match: matched,
      date: '2026-12-22',
      session: { name: 'Crew', staffRef: 'sr_test' },
      now: new Date('2026-12-22T18:00:00.000Z'),
    });
    assert.equal(row.rawBarcode, '1234568091092999');
    assert.equal(row.gtin, '');
    assert.equal(row.productId, 'usf-8091092');
    assert.equal(row.status, 'matched');
    assert.equal(row.qty, 1);
    assert.equal(row.date, '2026-12-22');
    assert.equal(row.timeStamp, '2026-12-22T18:00:00.000Z');
    assert.ok(row.id);
    assert.equal(row.itemId, row.id);
    assert.equal(row.barcode, row.rawBarcode);

    const pendingMatch = matchIngredient('000111222333', catalog);
    const pending = buildScanRow({
      raw: '000111222333',
      match: pendingMatch,
      date: '2026-12-22',
      now: new Date('2026-12-22T18:01:00.000Z'),
    });
    assert.equal(pending.rawBarcode, '000111222333');
    assert.equal(pending.gtin, '00000111222333');
    assert.equal(pending.productId, '');
    assert.equal(pending.status, 'pending');
    assert.equal(pending.qty, 1);
    assert.equal(pending.ingredientName, 'Pendiente');
  });

  it('stamps the America/Denver calendar day', () => {
    const evening = new Date('2026-12-23T06:30:00.000Z');
    assert.equal(denverScanDate(evening), '2026-12-22');
  });
});

describe('grouped counts and undo', () => {
  it('groups identical items with counts, newest first, and undoes one', () => {
    const flourMatch = matchIngredient('1234568091092999', catalog);
    const first = buildScanRow({
      raw: '1234568091092999',
      match: flourMatch,
      date: '2026-12-22',
      now: new Date('2026-12-22T18:00:00.000Z'),
    });
    const second = buildScanRow({
      raw: '1234568091092999',
      match: flourMatch,
      date: '2026-12-22',
      now: new Date('2026-12-22T18:02:00.000Z'),
    });
    const pendingMatch = matchIngredient('000111222333', catalog);
    const pending = buildScanRow({
      raw: '000111222333',
      match: pendingMatch,
      date: '2026-12-22',
      now: new Date('2026-12-22T18:03:00.000Z'),
    });
    const logs = [first, second, pending];
    const groups = groupShapeIngredients(resolveShapeIngredients(logs), '2026-12-22');
    assert.equal(groups.length, 2);
    assert.equal(groups[0].status, 'pending');
    assert.equal(groups[0].rawBarcode, '000111222333');
    assert.equal(groups[1].count, 2);
    assert.equal(ingredientDisplayName(groups[1], 'es'), 'Harina');
    assert.equal(ingredientDisplayName(groups[1], 'en'), 'Flour');

    const undo = buildUndoRow(latestGroupItem(groups[1]), new Date('2026-12-22T18:04:00.000Z'));
    assert.equal(undo.action, 'void');
    assert.equal(undo.qty, -1);
    assert.equal(undo.itemId, second.itemId);
    const after = groupShapeIngredients(resolveShapeIngredients(logs.concat([undo])), '2026-12-22');
    const flour = after.find((group) => group.productId === 'usf-8091092');
    assert.equal(flour.count, 1);
  });

  it('keeps older scan rows readable after a void', () => {
    const logs = [
      {
        action: 'scan',
        itemId: 'old-1',
        date: '2026-12-09',
        barcode: '1234568091092999',
        ingredientId: 'usf-8091092',
        ingredientName: 'Flour',
        timeStamp: '2026-12-09T18:00:00.000Z',
      },
      { action: 'void', itemId: 'old-1', timeStamp: '2026-12-09T18:01:00.000Z' },
    ];
    assert.equal(resolveShapeIngredients(logs).length, 0);
  });
});

describe('production wiring', () => {
  const html = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');

  it('loads Receiving, logs pending scans, and keeps the camera open', () => {
    assert.match(html, /shape-ingredient-scan\.js/);
    assert.match(html, /loadReceivingCatalog/);
    assert.match(html, /Capturado — Pendiente de mapear/);
    assert.match(html, /−1 \/ Deshacer/);
    assert.equal(html.includes('sin identificar'), false);
  });
});
