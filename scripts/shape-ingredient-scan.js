// Shape-day ingredient scan rows: schema, grouping, and undo.
// Readers of /dangpretz/shape-ingredients still key off action, itemId,
// barcode, ingredientName, date, and timeStamp.

import { PENDING_INGREDIENT, lotCodeFromDate } from './barcode-parse.js';

export const INGREDIENT_NAMES_ES = {
  'usf-8091092': 'Harina',
  'usf-1008416': 'Harina de pan',
  'usf-0877506': 'Mantequilla',
  'usf-3022647': 'Levadura',
  'usf-2373579': 'Sal de pretzel',
  'usf-0033858': 'Sal de mar',
  'usf-4005906': 'Azúcar',
  'usf-7016876': 'Azúcar glass',
  'usf-1324079': 'Crema',
  'usf-7635246': 'Crema agria',
  'usf-1332642': 'Queso cheddar',
  'usf-6401780': 'Queso cheddar fuerte',
  'usf-4922290': 'Aceite en aerosol',
  'recipe-water': 'Agua',
};

export function denverScanDate(when = new Date()) {
  return when.toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
}

export function newScanId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `ing-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function ingredientDisplayName(item, lang) {
  if (!item) return '';
  if (item.status === 'pending' || item.productName === PENDING_INGREDIENT) {
    return lang === 'es' ? 'Pendiente' : 'Pending';
  }
  const id = item.productId || item.ingredientId || '';
  if (lang === 'es' && INGREDIENT_NAMES_ES[id]) return INGREDIENT_NAMES_ES[id];
  return item.productName || item.ingredientName || item.name || '';
}

export function buildScanRow({
  raw, match, date, session, now = new Date(),
}) {
  const id = newScanId();
  const pending = !match || match.status === 'pending';
  const stamp = now.toISOString();
  const day = date || denverScanDate(now);
  return {
    action: 'scan',
    id,
    itemId: id,
    date: day,
    team: 'shape',
    staffName: (session && (session.name || session.staffRef)) || '',
    staffRef: (session && session.staffRef) || '',
    barcode: match && match.raw ? match.raw : String(raw || ''),
    rawBarcode: match && match.raw ? match.raw : String(raw || ''),
    gtin: (match && match.gtin) || '',
    productId: pending ? '' : (match.id || ''),
    ingredientId: pending ? '' : (match.id || ''),
    ingredientName: pending ? PENDING_INGREDIENT : (match.name || ''),
    status: pending ? 'pending' : 'matched',
    qty: 1,
    lot: lotCodeFromDate(day),
    supplierLot: (match && match.lot) || '',
    expiry: (match && match.expiry) || '',
    timeStamp: stamp,
  };
}

export function buildUndoRow(item, now = new Date()) {
  const stamp = now.toISOString();
  return {
    action: 'void',
    id: newScanId(),
    itemId: item.itemId || item.id,
    rawBarcode: item.rawBarcode || item.barcode || '',
    gtin: item.gtin || '',
    productId: item.productId || item.ingredientId || '',
    status: item.status || '',
    qty: -1,
    date: item.date || denverScanDate(now),
    timeStamp: stamp,
  };
}

function scanQty(row) {
  const qty = Number(row && row.qty);
  if (Number.isFinite(qty) && qty !== 0) return qty;
  return 1;
}

export function resolveShapeIngredients(logs) {
  const voided = new Set();
  const labels = {};
  const items = [];
  (Array.isArray(logs) ? logs : []).forEach((row) => {
    if (!row) return;
    if (row.action === 'void') {
      if (row.itemId) voided.add(row.itemId);
      return;
    }
    if (row.action === 'label_product' || row.action === 'barcode_map') {
      if (row.barcode) labels[row.barcode] = row.productName || labels[row.barcode] || '';
      if (row.rawBarcode) labels[row.rawBarcode] = row.productName || labels[row.rawBarcode] || '';
      return;
    }
    if (row.action === 'scan') {
      const qty = scanQty(row);
      if (qty < 0 && (row.itemId || row.id)) {
        voided.add(row.itemId || row.id);
        return;
      }
      const rawBarcode = row.rawBarcode || row.barcode || '';
      const productId = row.productId || row.ingredientId || '';
      const pending = row.status === 'pending' || (!productId && (!row.ingredientName
        || row.ingredientName === PENDING_INGREDIENT
        || row.ingredientName === 'sin identificar'));
      items.push({
        id: row.id || row.itemId,
        itemId: row.itemId || row.id,
        date: row.date || '',
        team: row.team || '',
        staffName: row.staffName || '',
        barcode: row.barcode || rawBarcode,
        rawBarcode,
        gtin: row.gtin || '',
        productId,
        ingredientId: productId,
        ingredientName: row.ingredientName || '',
        status: pending ? 'pending' : (row.status || 'matched'),
        qty: qty > 0 ? qty : 1,
        lot: row.lot || '',
        supplierLot: row.supplierLot || '',
        expiry: row.expiry || '',
        timeStamp: row.timeStamp || '',
      });
    }
  });
  return items.filter((item) => !voided.has(item.itemId)).map((item) => {
    const labeled = labels[item.rawBarcode] || labels[item.barcode] || '';
    const pending = item.status === 'pending' && !labeled;
    return {
      ...item,
      productName: labeled || (pending ? PENDING_INGREDIENT : (item.ingredientName || '')),
      status: labeled ? 'matched' : item.status,
    };
  });
}

function groupKey(item) {
  if (item.status === 'pending') return `pending:${item.rawBarcode || item.barcode || item.itemId}`;
  return `matched:${item.productId || item.productName || item.itemId}`;
}

export function groupShapeIngredients(items, dateStr) {
  const todays = (Array.isArray(items) ? items : [])
    .filter((item) => !dateStr || item.date === dateStr)
    .slice()
    .sort((a, b) => String(b.timeStamp || '').localeCompare(String(a.timeStamp || '')));
  const groups = [];
  const index = {};
  todays.forEach((item) => {
    const key = groupKey(item);
    if (index[key] == null) {
      index[key] = groups.length;
      groups.push({
        key,
        status: item.status,
        productId: item.productId || '',
        productName: item.productName || item.ingredientName || '',
        rawBarcode: item.rawBarcode || item.barcode || '',
        gtin: item.gtin || '',
        count: 0,
        latestItemId: item.itemId,
        latestTimeStamp: item.timeStamp,
        items: [],
      });
    }
    const group = groups[index[key]];
    group.count += Number(item.qty) || 1;
    group.items.push(item);
  });
  return groups;
}

export function latestGroupItem(group) {
  if (!group || !group.items || !group.items.length) return null;
  return group.items[0];
}

export function matchedCountToday(items, productId, dateStr) {
  return (Array.isArray(items) ? items : [])
    .filter((item) => item.date === dateStr && item.status !== 'pending'
      && item.productId === productId)
    .reduce((sum, item) => sum + (Number(item.qty) || 1), 0);
}
