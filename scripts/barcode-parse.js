// Barcode text from the camera or a wedge scanner, matched to the
// ingredient catalog the same way Receiving matches a US Foods label:
// a 16-character US Foods code stores the item number in characters 7–13.

export const UNKNOWN_INGREDIENT = 'sin identificar';
export const PENDING_INGREDIENT = 'Pendiente';
export const REPEAT_WINDOW_MS = 1500;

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
    const blob = `${row.barcode || ''} ${row.rawBarcode || ''} ${row.ingredientName || ''} ${row.productName || ''}`.toLowerCase();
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

function digitsOnly(value) {
  return String(value || '').replace(/\D/g, '');
}

export function usFoodsItemCode(raw) {
  const text = String(raw || '').trim();
  if (text.length !== 16) return '';
  return text.slice(6, 13);
}

// Left-pad 8/12/13/14 digit retail codes to a 14-digit GTIN.
export function normalizeGtin(value) {
  const digits = digitsOnly(value);
  if (!/^\d{8}$|^\d{12}$|^\d{13}$|^\d{14}$/.test(digits)) return '';
  return digits.padStart(14, '0');
}

// UPC-E (number system + 6 digits + check) expands to UPC-A before GTIN pad.
export function expandUpcE(raw) {
  const digits = digitsOnly(raw);
  if (!/^[01]\d{7}$/.test(digits)) return '';
  const ns = digits.charAt(0);
  const d = digits.slice(1, 7);
  const check = digits.charAt(7);
  const last = d.charAt(5);
  let body = '';
  if (last === '0' || last === '1' || last === '2') {
    body = `${d.charAt(0)}${d.charAt(1)}${last}0000${d.charAt(2)}${d.charAt(3)}${d.charAt(4)}`;
  } else if (last === '3') {
    body = `${d.charAt(0)}${d.charAt(1)}${d.charAt(2)}00000${d.charAt(3)}${d.charAt(4)}`;
  } else if (last === '4') {
    body = `${d.charAt(0)}${d.charAt(1)}${d.charAt(2)}${d.charAt(3)}00000${d.charAt(4)}`;
  } else {
    body = `${d.charAt(0)}${d.charAt(1)}${d.charAt(2)}${d.charAt(3)}${d.charAt(4)}0000${last}`;
  }
  return `${ns}${body}${check}`;
}

function stripScannerPrefix(raw) {
  let text = String(raw || '').trim();
  text = text.replace(/^\][A-Za-z][0-9A-Za-z]/, '');
  if (text.charAt(0) === '\u001d') text = text.slice(1);
  return text.trim();
}

function applyGs1Fields(parsed, body) {
  let i = 0;
  let found = false;
  while (i < body.length) {
    if (body.charAt(i) === '\u001d') {
      i += 1;
    } else if (body.slice(i, i + 2) === '01' && /^\d{14}$/.test(body.slice(i + 2, i + 16))) {
      parsed.gtin = body.slice(i + 2, i + 16);
      parsed.kind = parsed.kind === 'unknown' ? 'gs1-128' : parsed.kind;
      found = true;
      i += 16;
    } else if (body.slice(i, i + 2) === '17' && /^\d{6}$/.test(body.slice(i + 2, i + 8))) {
      parsed.expiry = body.slice(i + 2, i + 8);
      parsed.kind = parsed.kind === 'unknown' ? 'gs1-128' : parsed.kind;
      found = true;
      i += 8;
    } else if (body.slice(i, i + 2) === '10') {
      i += 2;
      let lot = '';
      while (i < body.length && body.charAt(i) !== '\u001d' && body.charAt(i) !== '(') {
        lot += body.charAt(i);
        i += 1;
      }
      parsed.lot = lot;
      parsed.kind = parsed.kind === 'unknown' ? 'gs1-128' : parsed.kind;
      found = true;
    } else {
      break;
    }
  }
  return found;
}

function parseParenthesizedGs1(parsed, body) {
  if (!body.includes('(01)') && !/\(\d{2,4}\)/.test(body)) return false;
  const gtinMatch = body.match(/\(01\)(\d{14})/);
  const expiryMatch = body.match(/\(17\)(\d{6})/);
  const lotMatch = body.match(/\(10\)([^(]+)/);
  if (gtinMatch) {
    const [, gtin] = gtinMatch;
    parsed.gtin = gtin;
  }
  if (expiryMatch) {
    const [, expiry] = expiryMatch;
    parsed.expiry = expiry;
  }
  if (lotMatch) {
    const [, lot] = lotMatch;
    parsed.lot = lot.trim();
  }
  if (gtinMatch || expiryMatch || lotMatch) {
    parsed.kind = 'gs1-128';
    return true;
  }
  return false;
}

// GS1-128 / GS1 element string. AI 01 is the GTIN, AI 17 is expiry YYMMDD,
// AI 10 is the lot. A GS character (ASCII 29) ends a variable-length lot.
export function parseBarcode(raw) {
  const original = String(raw || '').trim();
  const body = stripScannerPrefix(original);
  const parsed = {
    raw: original,
    gtin: '',
    usFoodsCode: '',
    lot: '',
    expiry: '',
    kind: 'unknown',
  };
  const usf = usFoodsItemCode(original) || usFoodsItemCode(body);
  if (usf) {
    parsed.kind = 'us-foods';
    parsed.usFoodsCode = usf;
    return parsed;
  }
  if (parseParenthesizedGs1(parsed, body)) return parsed;
  if (/^\d{14}$/.test(body)) {
    parsed.kind = 'itf-14';
    parsed.gtin = body;
    return parsed;
  }
  if (/^\d{12}$/.test(body)) {
    parsed.kind = 'upc-a';
    parsed.gtin = normalizeGtin(body);
    return parsed;
  }
  if (/^\d{13}$/.test(body)) {
    parsed.kind = 'ean-13';
    parsed.gtin = normalizeGtin(body);
    return parsed;
  }
  if (/^\d{8}$/.test(body)) {
    const expanded = expandUpcE(body);
    if (expanded) {
      parsed.kind = 'upc-e';
      parsed.gtin = normalizeGtin(expanded);
      return parsed;
    }
    parsed.kind = 'ean-8';
    parsed.gtin = normalizeGtin(body);
    return parsed;
  }
  applyGs1Fields(parsed, body);
  if (parsed.gtin) parsed.gtin = normalizeGtin(parsed.gtin) || parsed.gtin;
  return parsed;
}

function sameCode(a, b) {
  const left = String(a || '').trim();
  const right = String(b || '').trim();
  return Boolean(left) && left === right;
}

function sameGtin(a, b) {
  const left = normalizeGtin(a);
  const right = normalizeGtin(b);
  return Boolean(left) && left === right;
}

function catalogHit(item, parsed) {
  if (!item) return false;
  if (parsed.usFoodsCode && sameCode(item.usFoodsCode, parsed.usFoodsCode)) return true;
  if (parsed.raw && (sameCode(item.barcode, parsed.raw)
    || sameCode(item.usFoodsCode, parsed.raw))) {
    return true;
  }
  if (parsed.gtin && (sameGtin(item.barcode, parsed.gtin) || sameGtin(item.gtin, parsed.gtin))) {
    return true;
  }
  return false;
}

function mappingRows(logs) {
  const maps = [];
  (Array.isArray(logs) ? logs : []).forEach((row) => {
    if (!row) return;
    if (row.action === 'barcode_map' || row.action === 'label_product') {
      maps.push(row);
    }
  });
  return maps;
}

function findMappedProduct(parsed, maps, catalog) {
  const list = Array.isArray(maps) ? maps : [];
  let i = list.length - 1;
  while (i >= 0) {
    const row = list[i];
    i -= 1;
    const barcode = row.barcode || row.rawBarcode || '';
    const gtin = row.gtin || '';
    const rawHit = sameCode(barcode, parsed.raw) || sameCode(row.rawBarcode, parsed.raw);
    const gtinHit = parsed.gtin && (sameGtin(gtin, parsed.gtin) || sameGtin(barcode, parsed.gtin));
    if (rawHit || gtinHit) {
      const productId = row.productId || row.ingredientId || '';
      const named = (catalog || []).find((item) => item && item.id === productId);
      return {
        id: productId || (named ? named.id : ''),
        name: row.productName || row.ingredientName || (named ? named.name : '') || '',
      };
    }
  }
  return null;
}

function findReceivingProduct(parsed, receivingLogs, catalog) {
  const logs = Array.isArray(receivingLogs) ? receivingLogs : [];
  let i = logs.length - 1;
  while (i >= 0) {
    const row = logs[i];
    i -= 1;
    if (row && row.action === 'new_product') {
      const code = row.usFoodsCode || '';
      const barcode = row.barcode || '';
      const usfHit = parsed.usFoodsCode && sameCode(code, parsed.usFoodsCode);
      const rawHit = sameCode(barcode, parsed.raw) || sameCode(code, parsed.raw);
      const gtinHit = parsed.gtin && (sameGtin(barcode, parsed.gtin)
        || sameGtin(code, parsed.gtin));
      if ((usfHit || rawHit || gtinHit) && row.productName) {
        const id = `new-${code || barcode}`;
        const named = (catalog || []).find((item) => item && (item.id === id
          || sameCode(item.usFoodsCode, code) || sameCode(item.barcode, barcode)));
        return {
          id: named ? named.id : id,
          name: (named && named.name) || row.productName,
        };
      }
    } else if (row && row.action === 'receive' && row.productId && row.productName) {
      const rawHit = sameCode(row.barcode, parsed.raw) || sameCode(row.rawBarcode, parsed.raw);
      const gtinHit = parsed.gtin && (sameGtin(row.barcode, parsed.gtin)
        || sameGtin(row.gtin, parsed.gtin));
      const usfHit = parsed.usFoodsCode && (sameCode(row.usFoodsCode, parsed.usFoodsCode)
        || sameCode(row.barcode, parsed.usFoodsCode));
      if (rawHit || gtinHit || usfHit) {
        return { id: row.productId, name: row.productName };
      }
    }
  }
  return null;
}

export function matchIngredient(raw, catalog, sources = {}) {
  const parsed = parseBarcode(raw);
  const list = Array.isArray(catalog) ? catalog : [];
  const maps = mappingRows(sources.shapeLogs).concat(mappingRows(sources.receivingLogs))
    .concat(Array.isArray(sources.barcodeMaps) ? sources.barcodeMaps : []);
  const mapped = findMappedProduct(parsed, maps, list);
  if (mapped && (mapped.id || mapped.name)) {
    return {
      ...parsed,
      id: mapped.id || '',
      name: mapped.name || PENDING_INGREDIENT,
      status: 'matched',
    };
  }
  const found = list.find((item) => catalogHit(item, parsed));
  if (found) {
    return {
      ...parsed,
      id: found.id,
      name: found.name,
      status: 'matched',
    };
  }
  const received = findReceivingProduct(parsed, sources.receivingLogs, list);
  if (received && received.id) {
    return {
      ...parsed,
      id: received.id,
      name: received.name,
      status: 'matched',
    };
  }
  return {
    ...parsed,
    id: '',
    name: PENDING_INGREDIENT,
    status: 'pending',
  };
}

// True when this read should be logged. The same code within a short window
// is the camera seeing one package twice, not a second item.
export function acceptScan(code, recent, now, windowMs = REPEAT_WINDOW_MS) {
  const key = String(code || '');
  if (!key) return false;
  const prev = recent && recent.get(key);
  if (prev != null && now - prev < windowMs) return false;
  if (recent) recent.set(key, now);
  return true;
}
