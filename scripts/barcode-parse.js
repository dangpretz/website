// Barcode text from the camera or a wedge scanner, matched to the
// ingredient catalog the same way Receiving matches a US Foods label:
// a 16-character US Foods code stores the item number in characters 7–13.

export const UNKNOWN_INGREDIENT = 'sin identificar';
export const REPEAT_WINDOW_MS = 3000;

// DPC lot is the dough day, YYMMDD. 2026-12-09 -> 261209.
export function lotCodeFromDate(dateStr) {
  const parts = String(dateStr || '').split('-');
  if (parts.length !== 3 || parts[0].length < 4 || parts[1].length !== 2 || parts[2].length !== 2) {
    return '';
  }
  return `${parts[0].slice(2)}${parts[1]}${parts[2]}`;
}

// Ingredient scans on a day share that day's lot. Boxes logged with the
// same lot point at a delivery. Orders with no pack tap are not listed.
export function traceIngredient({
  query, scans, packs, deliveries,
}) {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return [];
  const hits = (scans || []).filter((row) => {
    const blob = `${row.barcode || ''} ${row.ingredientName || ''} ${row.productName || ''}`.toLowerCase();
    return blob.includes(needle);
  });
  const dates = [...new Set(hits.map((row) => row.date).filter(Boolean))].sort();
  return dates.map((date) => {
    const lot = lotCodeFromDate(date);
    const seen = new Set();
    const customers = [];
    const boxes = (packs || []).filter((row) => {
      const lots = String(row.lot || '').split(',').map((part) => part.trim());
      return lots.includes(lot) && row.packed !== false && row.packed !== 'false';
    });
    boxes.forEach((box) => {
      const key = `${box.deliveryId || ''}|${box.sku || ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      const delivery = (deliveries || []).find((item) => item.deliveryId
        && item.deliveryId === box.deliveryId);
      customers.push({
        customer: delivery ? (delivery.customer || delivery.location || '') : '',
        shipDate: delivery ? (delivery.date || '') : '',
        sku: box.sku || '',
        deliveryId: box.deliveryId || '',
      });
    });
    return {
      date,
      lot,
      scans: hits.filter((row) => row.date === date).length,
      customers,
    };
  });
}

function codeKey(code) {
  const text = String(code || '').trim();
  if (!text) return '';
  return text.replace(/^0+/, '') || text;
}

export function usFoodsItemCode(raw) {
  const text = String(raw || '').trim();
  if (text.length !== 16) return '';
  return text.slice(6, 13);
}

// GS1-128 / GS1 element string. AI 01 is the GTIN, AI 17 is expiry YYMMDD,
// AI 10 is the lot. A GS character (ASCII 29) ends a variable-length lot.
export function parseBarcode(raw) {
  const original = String(raw || '').trim();
  let body = original.replace(/^\]C1/, '').replace(/^\]d2/, '').replace(/^\]e0/, '');
  const parsed = {
    raw: original,
    gtin: '',
    lot: '',
    expiry: '',
    kind: 'unknown',
  };
  const usf = usFoodsItemCode(original);
  if (usf) {
    parsed.kind = 'us-foods';
    parsed.gtin = usf;
    return parsed;
  }
  if (/^\d{12}$/.test(body)) {
    parsed.kind = 'upc-a';
    parsed.gtin = body;
    return parsed;
  }
  if (/^\d{13}$/.test(body)) {
    parsed.kind = 'ean-13';
    parsed.gtin = body;
    return parsed;
  }
  if (/^\d{8}$/.test(body)) {
    parsed.kind = 'ean-8';
    parsed.gtin = body;
    return parsed;
  }
  if (body.charAt(0) === '\u001d') body = body.slice(1);
  if (!body.startsWith('01') && !body.includes('\u001d')) return parsed;
  let i = 0;
  while (i < body.length) {
    if (body.charAt(i) === '\u001d') {
      i += 1;
    } else if (body.slice(i, i + 2) === '01' && /^\d{14}$/.test(body.slice(i + 2, i + 16))) {
      parsed.gtin = body.slice(i + 2, i + 16);
      parsed.kind = 'gs1-128';
      i += 16;
    } else if (body.slice(i, i + 2) === '17' && /^\d{6}$/.test(body.slice(i + 2, i + 8))) {
      parsed.expiry = body.slice(i + 2, i + 8);
      parsed.kind = 'gs1-128';
      i += 8;
    } else if (body.slice(i, i + 2) === '10') {
      i += 2;
      let lot = '';
      while (i < body.length && body.charAt(i) !== '\u001d') {
        lot += body.charAt(i);
        i += 1;
      }
      parsed.lot = lot;
      parsed.kind = 'gs1-128';
    } else {
      break;
    }
  }
  return parsed;
}

export function matchIngredient(raw, catalog) {
  const parsed = parseBarcode(raw);
  const list = Array.isArray(catalog) ? catalog : [];
  const wanted = [parsed.gtin, usFoodsItemCode(parsed.raw), parsed.raw]
    .map(codeKey)
    .filter(Boolean);
  const found = list.find((item) => {
    const keys = [item && item.usFoodsCode, item && item.barcode].map(codeKey).filter(Boolean);
    return keys.some((key) => wanted.includes(key)
      || (parsed.gtin && key.length >= 6 && parsed.gtin.endsWith(key)));
  });
  return {
    ...parsed,
    id: found ? found.id : '',
    name: found ? found.name : UNKNOWN_INGREDIENT,
  };
}

// True when this read should be logged. The same code within a few seconds
// is the camera seeing one package twice, not a second item.
export function acceptScan(code, recent, now, windowMs = REPEAT_WINDOW_MS) {
  const key = String(code || '');
  if (!key) return false;
  const prev = recent && recent.get(key);
  if (prev != null && now - prev < windowMs) return false;
  if (recent) recent.set(key, now);
  return true;
}
