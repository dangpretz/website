import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  UNKNOWN_INGREDIENT,
  acceptScan,
  lotCodeFromDate,
  matchIngredient,
  parseBarcode,
  traceIngredient,
  usFoodsItemCode,
} from './barcode-parse.js';

const catalog = [
  { id: 'usf-8091092', name: 'Flour', usFoodsCode: '8091092' },
  { id: 'usf-0877506', name: 'Butter', usFoodsCode: '0877506' },
];

describe('parseBarcode', () => {
  it('reads a 16-character US Foods label the way Receiving does', () => {
    const code = '1234568091092999';
    assert.equal(code.length, 16);
    assert.equal(usFoodsItemCode(code), '8091092');
    const parsed = parseBarcode(code);
    assert.equal(parsed.kind, 'us-foods');
    assert.equal(parsed.gtin, '8091092');
  });

  it('reads UPC-A and EAN-13', () => {
    assert.equal(parseBarcode('012345678905').kind, 'upc-a');
    assert.equal(parseBarcode('4006381333931').kind, 'ean-13');
  });

  it('reads GS1-128 lot and expiry', () => {
    const raw = '01123456789012341725013110LOT9\u001d';
    const parsed = parseBarcode(raw);
    assert.equal(parsed.kind, 'gs1-128');
    assert.equal(parsed.gtin, '12345678901234');
    assert.equal(parsed.expiry, '250131');
    assert.equal(parsed.lot, 'LOT9');
  });
});

describe('matchIngredient', () => {
  it('maps a US Foods scan to the catalog and leaves unknown codes unnamed', () => {
    const flour = matchIngredient('1234568091092999', catalog);
    assert.equal(flour.name, 'Flour');
    assert.equal(flour.id, 'usf-8091092');
    const unknown = matchIngredient('999999999999', catalog);
    assert.equal(unknown.name, UNKNOWN_INGREDIENT);
    assert.equal(unknown.id, '');
  });
});

describe('lot code and trace', () => {
  it('uses the dough day as the lot', () => {
    assert.equal(lotCodeFromDate('2026-12-09'), '261209');
    assert.equal(lotCodeFromDate(''), '');
  });

  it('lists customers only when a packed box recorded that lot', () => {
    const rows = traceIngredient({
      query: 'flour',
      scans: [
        { date: '2026-12-09', barcode: '8091092', ingredientName: 'Flour' },
        { date: '2026-12-08', barcode: '111', ingredientName: 'Salt' },
      ],
      packs: [
        {
          lot: '261209', deliveryId: 'd1', sku: '7oz plain', packed: 'true',
        },
        {
          lot: '261208', deliveryId: 'd2', sku: '7oz plain', packed: 'true',
        },
      ],
      deliveries: [
        { deliveryId: 'd1', customer: 'Delta Center', date: '2026-12-11' },
      ],
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].lot, '261209');
    assert.equal(rows[0].customers[0].customer, 'Delta Center');
    assert.equal(rows[0].customers[0].shipDate, '2026-12-11');
  });

  it('matches a box that stored two dough lots, oldest first', () => {
    const rows = traceIngredient({
      query: 'flour',
      scans: [{ date: '2026-12-08', barcode: '1', ingredientName: 'Flour' }],
      packs: [{
        lot: '261208,261209', deliveryId: 'd1', sku: '21oz mammoth pretzel', packed: 'true',
      }],
      deliveries: [{ deliveryId: 'd1', customer: 'Delta Center', date: '2026-12-11' }],
    });
    assert.equal(rows[0].customers[0].customer, 'Delta Center');
  });
});

describe('acceptScan', () => {
  it('ignores the same code for a few seconds, then accepts it again', () => {
    const recent = new Map();
    assert.equal(acceptScan('ABC', recent, 1000), true);
    assert.equal(acceptScan('ABC', recent, 2000), false);
    assert.equal(acceptScan('ABC', recent, 4500), true);
    assert.equal(acceptScan('OTHER', recent, 4500), true);
  });
});
