import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  PENDING_INGREDIENT,
  acceptScan,
  expandUpcE,
  lotCodeFromDate,
  matchIngredient,
  normalizeGtin,
  parseBarcode,
  traceIngredient,
  usFoodsItemCode,
} from './barcode-parse.js';

const catalog = [
  { id: 'usf-8091092', name: 'Flour', usFoodsCode: '8091092' },
  { id: 'usf-0877506', name: 'Butter', usFoodsCode: '0877506' },
  { id: 'retail-flour', name: 'Retail flour', barcode: '012345678905' },
];

describe('parseBarcode', () => {
  it('reads a 16-character US Foods label the way Receiving does', () => {
    const code = '1234568091092999';
    assert.equal(code.length, 16);
    assert.equal(usFoodsItemCode(code), '8091092');
    const parsed = parseBarcode(code);
    assert.equal(parsed.kind, 'us-foods');
    assert.equal(parsed.usFoodsCode, '8091092');
    assert.equal(parsed.gtin, '');
  });

  it('normalizes UPC-A, EAN-13, EAN-8, and ITF-14 to a 14-digit GTIN', () => {
    assert.equal(parseBarcode('012345678905').kind, 'upc-a');
    assert.equal(parseBarcode('012345678905').gtin, '00012345678905');
    assert.equal(parseBarcode('4006381333931').kind, 'ean-13');
    assert.equal(parseBarcode('4006381333931').gtin, '04006381333931');
    assert.equal(parseBarcode('96385074').kind, 'ean-8');
    assert.equal(parseBarcode('96385074').gtin, '00000096385074');
    assert.equal(parseBarcode('10012345678902').kind, 'itf-14');
    assert.equal(parseBarcode('10012345678902').gtin, '10012345678902');
    assert.equal(normalizeGtin('012345678905'), '00012345678905');
  });

  it('expands UPC-E before padding to GTIN-14', () => {
    assert.equal(expandUpcE('04252614'), '042100005264');
    const parsed = parseBarcode('04252614');
    assert.equal(parsed.kind, 'upc-e');
    assert.equal(parsed.gtin, '00042100005264');
  });

  it('reads GS1-128 lot and expiry', () => {
    const raw = '01123456789012341725013110LOT9\u001d';
    const parsed = parseBarcode(raw);
    assert.equal(parsed.kind, 'gs1-128');
    assert.equal(parsed.gtin, '12345678901234');
    assert.equal(parsed.expiry, '250131');
    assert.equal(parsed.lot, 'LOT9');
  });

  it('reads parenthesized GS1 and scanner prefixes', () => {
    const parsed = parseBarcode('(01)10012345678902(17)261231(10)LOT1');
    assert.equal(parsed.kind, 'gs1-128');
    assert.equal(parsed.gtin, '10012345678902');
    assert.equal(parsed.expiry, '261231');
    assert.equal(parsed.lot, 'LOT1');
    const prefixed = parseBarcode(']C101123456789012341725013110LOT9');
    assert.equal(prefixed.gtin, '12345678901234');
  });
});

describe('matchIngredient', () => {
  it('maps a US Foods scan to the catalog and leaves unknown codes pending', () => {
    const flour = matchIngredient('1234568091092999', catalog);
    assert.equal(flour.name, 'Flour');
    assert.equal(flour.id, 'usf-8091092');
    assert.equal(flour.status, 'matched');
    const unknown = matchIngredient('999999999999', catalog);
    assert.equal(unknown.name, PENDING_INGREDIENT);
    assert.equal(unknown.id, '');
    assert.equal(unknown.status, 'pending');
  });

  it('matches a retail UPC by exact normalized GTIN', () => {
    const hit = matchIngredient('012345678905', catalog);
    assert.equal(hit.id, 'retail-flour');
    assert.equal(hit.status, 'matched');
  });

  it('does not use a loose ends-with suffix match', () => {
    const miss = matchIngredient('00000080910925', catalog);
    assert.equal(miss.status, 'pending');
    assert.equal(miss.id, '');
  });

  it('matches Receiving logs and saved barcode_map / label_product rows', () => {
    const receivingLogs = [
      {
        action: 'receive',
        barcode: '000111222333',
        productId: 'new-syrup',
        productName: 'Syrup',
      },
      {
        action: 'new_product',
        barcode: '555666777888',
        productName: 'Rice flour',
      },
    ];
    const received = matchIngredient('000111222333', catalog, { receivingLogs });
    assert.equal(received.id, 'new-syrup');
    assert.equal(received.name, 'Syrup');
    const added = matchIngredient('555666777888', catalog, { receivingLogs });
    assert.equal(added.name, 'Rice flour');
    const mapped = matchIngredient('777888999000', catalog, {
      shapeLogs: [{
        action: 'barcode_map',
        barcode: '777888999000',
        productId: 'usf-8091092',
        productName: 'Flour',
      }],
    });
    assert.equal(mapped.id, 'usf-8091092');
    const labeled = matchIngredient('121212121212', catalog, {
      shapeLogs: [{
        action: 'label_product',
        barcode: '121212121212',
        productName: 'Flour',
      }],
    });
    assert.equal(labeled.name, 'Flour');
    assert.equal(labeled.status, 'matched');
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
  it('ignores the same code for about 1.5 seconds, then accepts it again', () => {
    const recent = new Map();
    assert.equal(acceptScan('ABC', recent, 1000), true);
    assert.equal(acceptScan('ABC', recent, 2000), false);
    assert.equal(acceptScan('ABC', recent, 2600), true);
    assert.equal(acceptScan('OTHER', recent, 2600), true);
  });
});
