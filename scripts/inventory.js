/* eslint-disable
   no-underscore-dangle,
   no-empty,
   no-plusplus,
   no-continue,
   no-restricted-syntax,
   no-await-in-loop,
   max-len
*/
// ╔══════════════════════════════════════════════════════════════════════════╗
// ║ SHARED INVENTORY + DELIVERY COVERAGE MODULE                              ║
// ╠══════════════════════════════════════════════════════════════════════════╣
// ║                                                                          ║
// ║ Single source of truth for inventory math. Both the production app       ║
// ║ (static/production/) and the delivery planner (static/delivery-planner/) ║
// ║ import from here so their numbers can never diverge.                     ║
// ║                                                                          ║
// ║ All functions are pure. No DOM. No globals. The caller provides log      ║
// ║ rows, the module returns structured state.                               ║
// ║                                                                          ║
// ║ INVENTORY LEDGER (events after snapshot timestamp)                       ║
// ║   shape_done +N      → cf += N×bs (also pushed to dough age queue)       ║
// ║   bfp_done   +N      → up to the ship-out tab, moves nothing             ║
// ║                      → the rest: cf -= N×bs (cap 0, FIFO oldest)         ║
// ║                      → fr += that rest                                   ║
// ║   foh_transfer +N    → cf -= N×ts (cap 0, FIFO oldest first; NO fr)      ║
// ║                        then frozen. Unchanged.                           ║
// ║   dough_discard +N   → cf -= pieces (cap 0, FIFO oldest; NO frozen)      ║
// ║                        Undo is negative pieces and restores those piles. ║
// ║   confirmed delivery → pretzels: frozen, then cold-ferment dough         ║
// ║                        dips: on hand, then the made bucket (cf)          ║
// ║                        shape-only (catering, FOH Placeholder): unchanged ║
// ║                        never below 0                                     ║
// ║                                                                          ║
// ║ COVERAGE ATTRIBUTION                                                     ║
// ║   For each SKU, walk active deliveries by date. Draw down effective      ║
// ║   frozen first, then cold-ferment. Per-delivery output:                  ║
// ║     frozenP    pretzels covered by frozen (ready to ship)                ║
// ║     doughP     pretzels covered by dough  (just needs BFP)               ║
// ║     needShape  pretzels still requiring shape work                       ║
// ║     needBfp    pretzels still requiring BFP work                         ║
// ║     status     'ready' | 'baking' | 'partial' | 'unstarted'              ║
// ║                                                                          ║
// ╚══════════════════════════════════════════════════════════════════════════╝

// ─── BUSINESS RULES ───────────────────────────────────────────────────────
// Edit these to match operational reality. Each is a single source of truth.

export const DOUGH_AGE_WARN_DAYS = 3; // yellow aging-dough banner threshold
export const DOUGH_AGE_FAIL_DAYS = 4; // red banner — bake or discard. Dough is good for 4 days from shaping.

// Shop closures. Full ISO dates, one entry per date — the same shape as
// Inventory's closed_days list. Update this list each year (add the next
// Christmas Eve, Christmas Day, and New Year's Day). Do not hardcode these
// dates in the scheduler. Nothing here moves a customer order's date or
// case count; the planner only refuses to schedule production and shows a flag.
export const CLOSED_DAYS = [
  '2026-12-24', // Christmas Eve
  '2026-12-25', // Christmas Day
  // New Year's Eve is likely closed. Delete this one line to open the day.
  '2026-12-31',
  '2027-01-01', // New Year's Day
];

// Older lead windows. The scheduler no longer caps shaping at 2–7 days
// before delivery. Dough can be shaped any open day from today through
// the delivery date, and the bake is within 4 days of that shape.
// These constants stay so a caller can still ask for the old lead.
export const SHAPE_MIN_LEAD = 2;
export const SHAPE_MAX_LEAD = 7;
export const BFP_MIN_LEAD = 1;
export const BFP_MAX_LEAD = 3;
// Product has to be shaped and baked at least this many days before it
// ships, so it can sit in the freezer. 1 means the day before delivery.
export const SHAPE_TO_DELIVERY_LEAD = 1;
// How far before a delivery the closed-day check looks for an open make-day.
export const PLANNING_LEAD_DAYS = 14;

export const CLOSED_DAY_NEEDS_DATE = 'Needs new date: closed day';
export const CLOSED_DAY_PRODUCTION = 'production lands on closed day';

// FOH dip production rules — one entry per SKU made by the FOH cheese maker.
// Lead-time: a batch must be ready ≥ minLead days before consumption, but
// can be made up to maxLead days ahead. Past maxLead the batch goes stale.
//   - cheese is one batch size only (150 dips); single/double map to same value
//   - retail dips have a single (35) or double (70) batch size — the scheduler
//     picks single by default, upgrades to double if the same-day deficit
//     exceeds singleBatchSize
//   - all dips share the same FOH cheese maker (dailyCap=1 across the lane;
//     enforcement in scheduleDip is per-SKU for now — Phase 4 cross-dip cap
//     deferred)
// Retail walk-in dip demand. The shop is closed, so nothing should be made
// for walk-in sales. While false, scheduleDip adds 0 walk-in demand for every
// dip. Set to true to turn the 28-day Square average back on (for example if
// retail reopens for a weekend). The /dip-consumption reads stay either way.
export const WALK_IN_DIP_DEMAND_ENABLED = false;

export const DIP_CONFIG = {
  '3oz cheese dip': {
    key: 'cheese',
    emoji: '🧀',
    label: 'cheese dip',
    minLead: 2,
    maxLead: 5,
    singleBatchSize: 150,
    doubleBatchSize: 150, // cheese has only one size
    dailyCap: 1,
    shelfLifeDays: 5,
    // Square match patterns — used by the worker's /dip-consumption endpoint.
    squareNames: [/^dangerous\s*dip(\s*-\s*catering)?$/i],
    squareModifiers: [/^dangerous\s*dip$/i],
  },
  'hot ranch dip': {
    key: 'hot-ranch',
    orderDriven: true, // made only for planner/wholesale orders while walk-in demand is off
    emoji: '🌶',
    label: 'hot ranch',
    minLead: 1,
    maxLead: 7,
    singleBatchSize: 35,
    doubleBatchSize: 70,
    dailyCap: 1,
    shelfLifeDays: 7,
    squareNames: [/^hot\s*ranch(\s*-\s*catering)?$/i],
    squareModifiers: [/^hot\s*ranch$/i],
  },
  'sweet cream dip': {
    key: 'sweet-cream',
    orderDriven: true, // made only for planner/wholesale orders while walk-in demand is off
    emoji: '🥛',
    label: 'sweet cream',
    minLead: 1,
    maxLead: 7,
    singleBatchSize: 35,
    doubleBatchSize: 70,
    dailyCap: 1,
    shelfLifeDays: 7,
    squareNames: [/^sweet\s*cream(\s*-\s*catering)?$/i],
    squareModifiers: [/^sweet\s*cream$/i],
  },
  'house mustard dip': {
    key: 'house-mustard',
    orderDriven: true, // made only for planner/wholesale orders while walk-in demand is off
    emoji: '💛',
    label: 'house mustard',
    minLead: 1,
    maxLead: 7,
    singleBatchSize: 35,
    doubleBatchSize: 70,
    dailyCap: 1,
    shelfLifeDays: 7,
    squareNames: [/^house\s*mustard(\s*-\s*catering)?$/i],
    squareModifiers: [/^house\s*mustard$/i],
  },
};

// True when this dip is made only for real orders. Cheese is not listed:
// it keeps its always-on Dips card.
export function dipIsOrderDriven(dipSku) {
  return !WALK_IN_DIP_DEMAND_ENABLED && !!DIP_CONFIG[dipSku]?.orderDriven;
}

// Order-driven dips with nothing on hand get no card unless a batch is
// coming up. Cups still on hand stay on the stocked card so they can be tapped.
export function hideOrderDrivenDipCard(dipSku, onHand) {
  return dipIsOrderDriven(dipSku) && !(Number(onHand) > 0);
}

// Honey mustard was discontinued 2026-11-23. It stays out of DIP_CONFIG so
// nothing schedules a batch. Old log rows still name the SKU; callers match
// with isDiscontinuedDipSku and render the name instead of planning it.
export function isDiscontinuedDipSku(sku) {
  return /honey\s*mustard/i.test(String(sku || ''));
}

// 7oz Bootlegger left the menu 2026-11-23 (6.5oz is the same product).
// Batch, case, and tray sizes stay in the maps below so old orders,
// snapshots, and Spanish names still resolve. Callers skip scheduling,
// counting, and new orders the same way honey mustard is skipped.
export function isDiscontinuedPretzelSku(sku) {
  return /bootlegger/i.test(String(sku || ''));
}

// Wholesale bulk cheese. "bulk dangerous dip (25 srv)" × 12 = 300 servings.
// N comes from "(N srv)" in the SKU; packets without a count are 25.
export function bulkCheeseDipServings(sku, quantity) {
  const name = String(sku || '').trim();
  const qty = Number(quantity) || 0;
  if (!name || qty <= 0) return 0;
  if (!/bulk dangerous dip/i.test(name) && !/bulk cheese dip/i.test(name)) return 0;
  const match = name.match(/\(\s*(\d+)\s*srv\s*\)/i);
  const per = match && Number(match[1]) > 0 ? Number(match[1]) : 25;
  return qty * per;
}

const warnedUnmappedDips = new Set();

function noteUnmappedDipSku(sku) {
  const name = String(sku || '').trim();
  if (!name) return;
  const key = name.toLowerCase();
  if (warnedUnmappedDips.has(key)) return;
  if (isDiscontinuedDipSku(name) || DIP_CONFIG[name]) return;
  if (/bulk dangerous dip/i.test(name) || /bulk cheese dip/i.test(name)) return;
  if (!/dip/i.test(name)) return;
  warnedUnmappedDips.add(key);
  // eslint-disable-next-line no-console
  console.warn(`Dips: planner SKU "${name}" was not counted on the Dips tab.`);
}

// Dip-like planner SKUs in upcoming deliveries that this scheduler will not
// turn into a batch. Used by the Dips tab to list what it is skipping.
export function unmappedDipSkus(deliveries, skuAliases = {}, today = '') {
  const found = new Set();
  (deliveries || []).forEach((d) => {
    if (['delivered', 'picked_up', 'cancelled'].includes(d.status)) return;
    if (today && (!d.date || d.date < today)) return;
    let items = [];
    try { items = JSON.parse(d.lineItems || '[]'); } catch { items = []; }
    if (!Array.isArray(items)) return;
    items.forEach((li) => {
      let name = String(li.sku || li.name || '').trim();
      if (!name) return;
      if (skuAliases[name]) name = skuAliases[name];
      if (isDiscontinuedDipSku(name) || DIP_CONFIG[name]) return;
      if (/bulk dangerous dip/i.test(name) || /bulk cheese dip/i.test(name)) return;
      if (/dip/i.test(name)) found.add(name);
    });
  });
  return [...found];
}

// Backward-compat shims — callers that imported the old constants still work.
// Phase 3b+ should read DIP_CONFIG['3oz cheese dip'] directly.
export const CHEESE_MIN_LEAD = DIP_CONFIG['3oz cheese dip'].minLead;
export const CHEESE_MAX_LEAD = DIP_CONFIG['3oz cheese dip'].maxLead;
export const CHEESE_BATCH_SIZE = DIP_CONFIG['3oz cheese dip'].singleBatchSize;
export const CHEESE_DAILY_CAP = DIP_CONFIG['3oz cheese dip'].dailyCap;

// Pretzels per batch (per-SKU; skuConfig override takes priority).
// 3oz cheese dip is in here at batchSize 150 — it's tracked production now,
// not FOH-excluded as before.
export const BATCH_SIZES = {
  '21oz mammoth pretzel': 24,
  '10oz mustache': 48,
  '10oz plain': 48,
  '10oz bbk': 48,
  '10oz spicy bee': 48,
  '10oz Vegan Pretzel': 48,
  '7oz plain': 72,
  '7oz bbk': 72,
  '7oz spicy bee': 72,
  '7oz bootlegger': 72,
  '7oz pepperoni': 72,
  // 2026-09: hot-dog-bun shape — same dough recipe + batch/tray math as the
  // matching 7oz pretzel flavor, just a different shape.
  '7oz hot dog plain': 72,
  '7oz hot dog bbk': 72,
  '7oz hot dog spicy bee': 72,
  'plain bombs': 432,
  'bees bats': 48,
  '3oz cheese dip': CHEESE_BATCH_SIZE,
  // 2026-09: the other FOH-made retail dips were missing here, which made
  // attributeDeliveryCoverage() treat them as FOH/unconfigured (getBatchSize
  // === 0) and skip them entirely — their delivery-planner line items showed
  // the generic "not produced in-house" gray pill instead of a real
  // ready/baking/partial/unstarted readiness indicator. Same fix as cheese
  // dip got: reference each dip's own DIP_CONFIG.singleBatchSize.
  'hot ranch dip': DIP_CONFIG['hot ranch dip'].singleBatchSize,
  'sweet cream dip': DIP_CONFIG['sweet cream dip'].singleBatchSize,
  'house mustard dip': DIP_CONFIG['house mustard dip'].singleBatchSize,
};

// Pretzels per case — wholesale shipping unit. Fallback when a saved
// planner line has no case size: 7oz is 32, 10oz is 12. Managers can
// pick another size from CASE_SIZE_OPTIONS per delivery.
export const CASE_SIZES = {
  '21oz mammoth pretzel': 25,
  '10oz mustache': 12,
  '10oz plain': 12,
  '10oz bbk': 12,
  '10oz spicy bee': 12,
  '10oz Vegan Pretzel': 12,
  '7oz plain': 32,
  '7oz bbk': 32,
  '7oz spicy bee': 32,
  '7oz bootlegger': 32,
  '7oz pepperoni': 32,
  '7oz hot dog plain': 32,
  '7oz hot dog bbk': 32,
  '7oz hot dog spicy bee': 32,
  '4oz twist plain': 40,
  '4oz twist bbk': 40,
  '4oz twist spicy bee': 40,
  'plain bombs': 0,
  'bees bats': 0,
};

// Bags inside one wholesale case. Only SKUs packed that way are listed.
// 7oz pretzels are 8 bags of 4, which is the 32-pretzel case. 10oz (12),
// mammoth (25), twists, hot-dog buns, bombs, and bats are not bagged.
export const BAGS_PER_CASE = {
  '7oz plain': { count: 8, each: 4 },
  '7oz bbk': { count: 8, each: 4 },
  '7oz spicy bee': { count: 8, each: 4 },
  '7oz bootlegger': { count: 8, each: 4 },
  '7oz pepperoni': { count: 8, each: 4 },
};

// English → Spanish display names for SKUs whose Spanish name differs from
// the SKU string (shared by the production app and the wholesale counts page).
export const SKU_NAMES_ES = {
  '7oz bootlegger': '7oz Tocino',
  // "Bats" here means baseball bats (the shape), not the animal — "bate/
  // bates" not "murciélago". Matches batch-tracking's existing Spanish
  // name for the same product.
  'bees bats': 'Bates de béisbol',
  // 2026-09: hot-dog-bun-shaped loaf, same dough as the 7oz pretzels. EN
  // calls the shape "hot dog", ES calls it "pan" — the shape name itself
  // changes language, not just the flavor word.
  '7oz hot dog plain': 'Pan Plain',
  '7oz hot dog bbk': 'Pan BBK',
  '7oz hot dog spicy bee': 'Pan Spicy Bee',
};

// Static legacy → canonical renames, always active regardless of any
// admin-configured sku_alias log entries. Used when a SKU's canonical name
// changes outright (not just merged with another SKU) so every historical
// order already logged under the old name still resolves correctly
// wherever case/batch/tray sizes are looked up.
// 2026-08: 6.5oz pretzels renamed to 7oz.
export const LEGACY_SKU_RENAMES = {
  '6.5oz plain': '7oz plain',
  '6.5oz bbk': '7oz bbk',
  '6.5oz spicy bee': '7oz spicy bee',
  '6.5oz bootlegger': '7oz bootlegger',
  '6.5oz pepperoni': '7oz pepperoni',
};

// Bags per case for display. A saved sku_config wins. Otherwise the
// static catalog above. Null means this product is not packed in bags.
export function bagsPerCaseFor(sku, skuConfig = {}) {
  const canonical = LEGACY_SKU_RENAMES[sku] || sku;
  const cfg = (skuConfig && (skuConfig[canonical] || skuConfig[sku])) || {};
  const count = Number(cfg.bagsPerCase) || 0;
  const each = Number(cfg.pretzelsPerBag) || 0;
  if (count > 0 && each > 0) return { count, each };
  const catalog = BAGS_PER_CASE[canonical];
  if (!catalog || !(catalog.count > 0) || !(catalog.each > 0)) return null;
  return { count: catalog.count, each: catalog.each };
}

// Per-SKU allowed case sizes. First value = default selection in dropdown.
// SKUs missing or empty array → no standard cases (pretzel-only entry).
// 10oz (12 or 48, default 12) and 7oz (32 or 72; default 32) pretzels
// ship in more than one size depending on the customer's order; manager
// picks per delivery line item in the planner form. 72 stays so
// existing 7oz planner lines still resolve. 2026-11-27: 7oz wholesale
// boxes are 32 per case.
export const CASE_SIZE_OPTIONS = {
  '21oz mammoth pretzel': [25],
  '10oz mustache': [12, 48],
  '10oz plain': [12, 48],
  '10oz bbk': [12, 48],
  '10oz spicy bee': [12, 48],
  '10oz Vegan Pretzel': [12, 48],
  '7oz plain': [32, 72],
  '7oz bbk': [32, 72],
  '7oz spicy bee': [32, 72],
  '7oz bootlegger': [32, 72],
  '7oz pepperoni': [32, 72],
  '7oz hot dog plain': [32, 72],
  '7oz hot dog bbk': [32, 72],
  '7oz hot dog spicy bee': [32, 72],
  '4oz twist plain': [40],
  '4oz twist bbk': [40],
  '4oz twist spicy bee': [40],
};

/**
 * Allowed case sizes for an SKU (after alias resolution if applicable).
 * Returns [] when the SKU has no standard case (pretzel-only entry).
 */
export function caseSizeOptionsFor(sku) {
  const canonical = LEGACY_SKU_RENAMES[sku] || sku;
  return CASE_SIZE_OPTIONS[canonical] || [];
}

/**
 * Case count for a fixed pretzel quantity at a case size.
 * Exact multiples stay exact. Anything else rounds up — the same
 * reconciliation the planner uses on save, so quantity is never rewritten
 * to make the triple divide evenly.
 */
export function caseCountForQuantity(quantity, caseSize) {
  const qty = Number(quantity) || 0;
  const cs = Number(caseSize) || 0;
  if (qty <= 0 || cs <= 0) return 0;
  return Math.ceil(qty / cs);
}

/**
 * Overlay the fields the planner line form edits onto an existing line.
 * `note` and any other key the form does not edit are kept.
 * Case size and count are removed when the form has no case entry.
 */
export function mergePlannerLineItem(existing, fields = {}) {
  const line = (existing && typeof existing === 'object') ? { ...existing } : {};
  line.sku = fields.sku;
  line.quantity = Number(fields.quantity) || 0;
  const caseSize = Number(fields.caseSize) || 0;
  const caseCount = Number(fields.caseCount) || 0;
  if (caseSize > 0 && caseCount > 0) {
    line.caseSize = caseSize;
    line.caseCount = caseCount;
  } else {
    delete line.caseSize;
    delete line.caseCount;
  }
  return line;
}

// Keys the order edit form writes. Everything else on the saved delivery
// (deliveryNote, Square notes, contact, address) is copied through.
const PLANNER_EDIT_FIELDS = new Set([
  'action', 'deliveryId', 'customer', 'date', 'type', 'orderCategory',
  'lineItems', 'status', 'timeStamp',
]);
// Computed while rendering. Never written back to the log.
const PLANNER_RESOLVED_FIELDS = new Set([
  'confirmation', 'barcodes', '_coverage', '_aliases', '_shapeOnly',
  '_deleted', '_confirmedAt', '_scannedAt',
]);

/**
 * Build an update row from the delivery already on screen plus the fields
 * the edit form changed. Blank form-less fields stay as they were.
 */
export function mergePlannerDeliveryUpdate(existing, edits) {
  const payload = { ...edits };
  if (!existing || typeof existing !== 'object') return payload;
  Object.entries(existing).forEach(([key, value]) => {
    if (PLANNER_EDIT_FIELDS.has(key) || PLANNER_RESOLVED_FIELDS.has(key)) return;
    if (value == null || value === '') return;
    if (typeof value === 'object') return;
    payload[key] = value;
  });
  return payload;
}

function foldCustomer(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ');
}

/** sku + quantity, order-independent. Case size is not part of the identity. */
export function orderItemSignature(lineItems) {
  let items = lineItems;
  if (typeof lineItems === 'string') {
    try { items = JSON.parse(lineItems || '[]'); } catch (err) { items = []; }
  }
  if (!Array.isArray(items)) return '';
  return items.map((it) => {
    const sku = String((it && (it.sku || it.name)) || '').trim().toLowerCase();
    const qty = Number(it && it.quantity) || 0;
    if (!sku || qty <= 0) return '';
    return `${sku}\t${qty}`;
  }).filter(Boolean).sort().join('|');
}

/**
 * Live delivery with the same customer, date, and sku/quantity set.
 * `ignoreId` is the row being edited, so a save of that row is not a duplicate of itself.
 */
export function findSameOrder(existingLines, {
  customer, date, lineItems, ignoreId,
} = {}) {
  const wantItems = orderItemSignature(lineItems);
  const wantName = foldCustomer(customer);
  const day = String(date || '').slice(0, 10);
  if (!wantName || !day || !wantItems) return null;
  return (Array.isArray(existingLines) ? existingLines : []).find((line) => {
    if (!line || line._deleted) return false;
    if (ignoreId && line.deliveryId === ignoreId) return false;
    if (foldCustomer(line.customer || line.location) !== wantName) return false;
    if (String(line.date || '').slice(0, 10) !== day) return false;
    return orderItemSignature(line.lineItems) === wantItems;
  }) || null;
}

/**
 * What the standing-order generator should do for one recurrence date.
 * A delivery already stored for that recurrence and date, or for the same
 * customer + date + sku/quantity set, wins over the marker. The marker is
 * written after the line, so a failed marker write must not cause a second
 * line on the next load.
 *
 * @returns {'create'|'mark'|'skip'}
 */
export function planRecurringOccurrence({
  recurrenceId, date, existingLines, generated, customer, lineItems,
}) {
  const id = String(recurrenceId || '');
  const day = String(date || '').slice(0, 10);
  const key = `${id}:${day}`;
  if (!id || !day) return 'skip';
  const lines = Array.isArray(existingLines) ? existingLines : [];
  const hasRecurrenceLine = lines.some((line) => {
    if (!line || line._deleted) return false;
    return String(line.recurrenceId || '') === id
      && String(line.date || '').slice(0, 10) === day;
  });
  const hasSameOrder = Boolean(findSameOrder(lines, { customer, date: day, lineItems }));
  const hasLine = hasRecurrenceLine || hasSameOrder;
  const hasMarker = Boolean(generated && generated[key]);
  if (hasLine) return hasMarker ? 'skip' : 'mark';
  if (hasMarker) return 'skip';
  return 'create';
}

/**
 * One standing-order generation pass at a time in this page session.
 * A second call waits and runs after the first, so two reloads of the
 * generator cannot both pass the "no line yet" check and both write.
 */
export function createGenerationLock() {
  let tail = Promise.resolve();
  return {
    run(task) {
      const run = tail.then(() => task());
      tail = run.then(() => {}, () => {});
      return run;
    },
  };
}

// Pretzels per baking sheet (tray) — BFP team's natural unit.
export const TRAY_SIZES = {
  '21oz mammoth pretzel': 2,
  '10oz mustache': 4,
  '10oz plain': 4,
  '10oz bbk': 4,
  '10oz spicy bee': 4,
  '10oz Vegan Pretzel': 4,
  '7oz plain': 9,
  '7oz bbk': 9,
  '7oz spicy bee': 9,
  '7oz bootlegger': 9,
  '7oz pepperoni': 9,
  '7oz hot dog plain': 9,
  '7oz hot dog bbk': 9,
  '7oz hot dog spicy bee': 9,
  '4oz twist plain': 12,
  '4oz twist bbk': 12,
  '4oz twist spicy bee': 12,
  'bees bats': 6,
  // 54 bombs per sheet pan (confirmed by FOH May 2026). Sold as 6/order
  // regular or 18/order party, but both pull from the same 54-per-sheet
  // dough inventory.
  'plain bombs': 54,
};

// SKUs that aren't produced in-house (front-of-house pre-made / sourced).
// Note: `3oz cheese dip` USED to be here but is now tracked production
// (FOH makes it on-site in batches of 150). Only the bulk pre-mixed dip
// is still FOH-external. Individual dip portions (cheese / sweet cream /
// hot ranch / mustards) live in DIP_CONFIG and are production-scheduled
// so FOH gets lead-time visibility for catering events.
export const FOH_SKUS = new Set([
  'bulk dangerous dip (25 srv)',
]);

// SKUs that need a coating step at BFP (cheese on top during bake).
export const BAKE_GROUPS = {
  coating: ['10oz bbk', '7oz bbk', '4oz twist bbk', '7oz hot dog bbk'],
};

// ─── CUSTOMER NAME NORMALIZATION ───────────────────────────────────────────
// Shared with delivery-planner AND the commissions/CRM pricing views — a
// typo'd/variant customer name here would silently fail to match its
// configured price/rep, so every consumer normalizes identically.
// Maps known aliases (lowercase key) → canonical name. `null` = drop from the
// customer list (planner dropdown + pricing pickers); it does NOT delete any
// CRM account or delivery-planner history row.
//
// The bulk of these came out of the 2026-09-10 CRM ↔ delivery-planner
// reconciliation: the canonical spellings match CRM account names that now
// exist, and the excluded names are events / placeholders / one-off
// individuals that were never wholesale accounts.
export const CUSTOMER_ALIASES = {
  test: null,

  // ── spelling / variant → canonical CRM account name ──
  bees: 'SLC Bees',
  'the bees': 'SLC Bees',
  'handle bar': 'HandleBar',
  hopkins: 'Hopkins Brewing',
  'thieve’s guild': "Thieve's Guild", // curly apostrophe in planner history
  willies: 'Willies Lounge',
  roha: 'RoHa Brewing',
  'woodward park city': 'Woodward Park City', // planner had "WoodWard"
  'base camp gj': 'Base Camp',
  hk: "Han's Kombucha", // same customer as HK Brewing; CRM account is "Han's Kombucha"
  'hk brewing': "Han's Kombucha", // planner name; CRM account is "Han's Kombucha"
  alta: "Alta - Gold Miner's Daughter",
  'sip-n highland': 'Twisted Sugar - Highland', // rebranded location
  tf: 'TF Brewing',
  'the lab': 'The Lab', // planner has "The LAB"; CRM account is "The Lab" (Emery)
  'talisman brewing': 'Talisman Taproom', // planner name; CRM account is "Talisman Taproom" (Emery)
  'us foods - warehouse': 'US Foods', // planner name; CRM account is "US Foods"

  // ── not a wholesale customer → drop from the customer list ──
  'sip-n': null,
  stadler: null,
  'delta center event': null,
  'mountain america': null,
  'cassie · biomerieux': null,
  'lindsay hunt': null,
  'libby snethen': null,
  'bianca soriano': null,
  'kristina whitney': null,
  'caitlin askew': null,
  'ts - placeholder': null,
  'offsite event': null,
  'salt palace - event': null,
  'salt palace': null,
  daybreak: null,
  'intermountain health': null,
};
export function normalizeCustomerName(name) {
  if (!name) return null;
  const key = name.trim().toLowerCase();
  if (key in CUSTOMER_ALIASES) return CUSTOMER_ALIASES[key]; // null = excluded
  return name.trim();
}

// ─── SHAPE-ONLY (CATERING / FOH) RULES ────────────────────────────────────
// Some deliveries leave the production pipeline at the dough stage:
//   - Catering boxes are baked + boxed fresh in the FOH store at fulfillment.
//   - The "FOH Placeholder" customer represents FOH retail walk-in stock.
// For those, shape team makes the dough; BFP team does NOT bake/freeze them.
// Detection is automatic — any of:
//   - the order's category (delivery-planner's Order Category field) is "Catering"
//   - any line item starting with "Catering:" (case-insensitive)
//   - a customer name matching FOH_PLACEHOLDER_NAME (case-insensitive)

export const FOH_PLACEHOLDER_NAME = 'FOH Placeholder';

// Default catering box → pretzel expansions, used when a per-box override
// hasn't been written to skuConfig yet. Manager can override via the
// production app's "Box mapping" tab — those entries take priority.
//
// User-confirmed mappings:
//   Catering: Salty Pretzel Box      → 15 × 7oz plain     (2026-05-05)
//   Catering: BBK Pretzel Box - 15   → 15 × 7oz bbk       (2026-05-05)
//   Catering: Saint Pretzel Box      → 15 × 7oz plain     (2026-05-07; FOH tops w/ cinn sugar)
//   Catering: Dangerous Dip Box      → 15 × 3oz cheese dip  (2026-05-07; "dangerous dip" is the external name for the internal cheese-dip SKU)
//   Catering: Swell Cream Box - 15   → 15 × sweet cream dip (2026-05-07; production-tracked via DIP_CONFIG so FOH gets lead-time visibility)
export const DEFAULT_BOX_EXPANSIONS = {
  'Catering: Salty Pretzel Box': [{ sku: '7oz plain', multiplier: 15 }],
  'Catering: BBK Pretzel Box - 15': [{ sku: '7oz bbk', multiplier: 15 }],
  'Catering: Saint Pretzel Box': [{ sku: '7oz plain', multiplier: 15 }],
  'Catering: Dangerous Dip Box': [{ sku: '3oz cheese dip', multiplier: 15 }],
  'Catering: Swell Cream Box - 15': [{ sku: 'sweet cream dip', multiplier: 15 }],
};

/**
 * True if a delivery should be classified as shape-only (skip BFP).
 * MUST be called BEFORE expanding box line items, since the line-item
 * check looks at the original "Catering: ..." prefixes.
 */
export function isShapeOnlyDelivery(d) {
  if (!d) return false;
  if ((d.orderCategory || '').trim().toLowerCase() === 'catering') return true;
  const customer = (d.customer || d.location || '').trim().toLowerCase();
  if (customer === FOH_PLACEHOLDER_NAME.toLowerCase()) return true;
  let items = [];
  try { items = JSON.parse(d.lineItems || '[]'); } catch (_) {}
  if (!Array.isArray(items)) return false;
  return items.some((li) => /^catering:/i.test((li.sku || li.name || '').trim()));
}

// ─── CLOSED DAYS ──────────────────────────────────────────────────────────
// A standing wholesale order whose delivery date is in CLOSED_DAYS stays on
// that date. Production is not scheduled, and the planner shows
// CLOSED_DAY_NEEDS_DATE so a manager can pick a new date.
// Shape and bake are never placed on a closed day. The lead windows above
// already allow an earlier make-day, so the scheduler uses the latest open
// day still inside the window. If that window has no open day left, the
// order is flagged CLOSED_DAY_PRODUCTION and that step is not scheduled.
// BUFFER (internal stock) lines on a closed day are skipped with no flag.

export function isClosedDay(date) {
  const day = String(date || '').slice(0, 10);
  return CLOSED_DAYS.includes(day);
}

// "BUFFER", "BUFFER - internal stock". Not "Buffalo".
export function isBufferName(value) {
  return /^buffer\b/i.test(String(value || '').trim());
}

// Christkindlmarkt orders are produced on their own. Unbaked dough is
// not applied to them. Frozen pretzels still cover them. "Christkindl"
// in the customer or location name is enough; the order row is not edited.
export function isChristkindlCustomer(name) {
  return /christkindl/i.test(String(name || ''));
}

export function isBufferLine(order, line) {
  if (isBufferName(order?.customer) || isBufferName(order?.location)) return true;
  if (!line) return false;
  if (isBufferName(line.sku) || isBufferName(line.name)) return true;
  if (isBufferName(line.lineType) || isBufferName(line.kind)) return true;
  return false;
}

function readOrderItems(order) {
  let items = order?.lineItems;
  if (typeof items === 'string') {
    try { items = JSON.parse(items || '[]'); } catch { items = []; }
  }
  return Array.isArray(items) ? items : [];
}

export function orderIsBuffer(order) {
  if (!order) return false;
  if (isBufferName(order.customer) || isBufferName(order.location)) return true;
  const items = readOrderItems(order);
  if (!items.length) return false;
  return items.every((li) => isBufferName(li?.sku) || isBufferName(li?.name)
    || isBufferName(li?.lineType) || isBufferName(li?.kind));
}

function shiftISODate(iso, days) {
  const [y, m, d] = String(iso || '').split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/**
 * Open make-days for a delivery, earliest first. Closed days are left out.
 * Empty when the delivery itself is closed, or every day in the lead
 * window is closed. Does not rewrite the delivery.
 */
export function openProductionDates(deliveryDate, minLead, maxLead) {
  const day = String(deliveryDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || isClosedDay(day)) return [];
  const hi = Number(maxLead);
  const lo = Number(minLead);
  const max = Number.isFinite(hi) ? hi : 0;
  const min = Number.isFinite(lo) ? lo : 0;
  const from = Math.max(max, min);
  const to = Math.min(max, min);
  const dates = [];
  for (let lead = from; lead >= to; lead -= 1) {
    const prod = shiftISODate(day, -lead);
    if (!isClosedDay(prod)) dates.push(prod);
  }
  return dates;
}

function lineIsBufferSku(line) {
  return isBufferName(line?.sku) || isBufferName(line?.name)
    || isBufferName(line?.lineType) || isBufferName(line?.kind);
}

function lanesForOrder(order) {
  const date = String(order?.date || '').slice(0, 10);
  const items = readOrderItems(order);
  const lanes = {};
  let pretzel = false;
  items.forEach((li) => {
    if (lineIsBufferSku(li)) return;
    const key = String((li && (li.sku || li.name)) || '').trim();
    if (!key) return;
    if (DIP_CONFIG[key]) {
      const cfg = DIP_CONFIG[key];
      lanes[cfg.key] = openProductionDates(date, cfg.minLead, cfg.maxLead);
      return;
    }
    if (isDiscontinuedDipSku(key) || isDiscontinuedPretzelSku(key)) return;
    if (FOH_SKUS.has(key) || FOH_SKUS.has(key.toLowerCase())) return;
    pretzel = true;
  });
  // No line items yet: still check shape and bake so a standing order
  // shell cannot land production on a closed day.
  if (pretzel || items.length === 0) {
    lanes.shape = openProductionDates(date, SHAPE_TO_DELIVERY_LEAD, PLANNING_LEAD_DAYS);
    if (!isShapeOnlyDelivery(order)) {
      lanes.bfp = openProductionDates(date, SHAPE_TO_DELIVERY_LEAD, PLANNING_LEAD_DAYS);
    }
  }
  return lanes;
}

function lanesFromSpecs(date, specs) {
  const lanes = {};
  (Array.isArray(specs) ? specs : []).forEach((spec) => {
    if (!spec || !spec.name) return;
    lanes[spec.name] = openProductionDates(date, spec.minLead, spec.maxLead);
  });
  return lanes;
}

/**
 * What to do with one order around CLOSED_DAYS. Reads the order only —
 * date and case counts stay as they are.
 *
 * `laneSpecs` overrides the shape/bake/dip windows ({ name, minLead, maxLead }).
 * Omit it to use the real leads and the order's line items.
 *
 * @returns {{ schedule: boolean, flag: string, lanes: Object<string, string[]> }}
 *   schedule false = do not schedule production for this order.
 *   flag is '' , CLOSED_DAY_NEEDS_DATE, or CLOSED_DAY_PRODUCTION.
 *   lanes[name] is the open make-days for that step (empty = do not schedule it).
 */
export function closedDayPlanForOrder(order, laneSpecs) {
  const date = String(order?.date || '').slice(0, 10);
  const buffer = orderIsBuffer(order);
  if (!date) return { schedule: true, flag: '', lanes: {} };

  if (isClosedDay(date)) {
    return {
      schedule: false,
      flag: buffer ? '' : CLOSED_DAY_NEEDS_DATE,
      lanes: {},
    };
  }

  const lanes = Array.isArray(laneSpecs) ? lanesFromSpecs(date, laneSpecs) : lanesForOrder(order);
  const keys = Object.keys(lanes);
  const openKeys = keys.filter((k) => lanes[k].length > 0);
  const blocked = keys.some((k) => lanes[k].length === 0);

  if (buffer) return { schedule: openKeys.length > 0, flag: '', lanes };
  if (blocked && openKeys.length === 0) {
    return { schedule: false, flag: CLOSED_DAY_PRODUCTION, lanes };
  }
  if (blocked) return { schedule: true, flag: CLOSED_DAY_PRODUCTION, lanes };
  return { schedule: true, flag: '', lanes };
}

/**
 * Badge text for one order. Delivered, picked-up, and cancelled orders
 * stay quiet. BUFFER on a closed day stays quiet. A one-off and a standing
 * order use the same words. Does not change the order.
 */
export function closedDayBadge(order) {
  if (!order) return '';
  const status = String(order.status || '').trim();
  if (['delivered', 'picked_up', 'cancelled'].includes(status)) return '';
  return closedDayPlanForOrder(order).flag;
}

/**
 * Shape or bake collapsed onto one day (overdue, or deferred onto a
 * closure). If that day is open, keep it. If it is closed, move the make
 * to the next open day that is still before the ship date. The ship date
 * itself is not a make-day and is never rewritten.
 *
 * @returns {{ date: string, flag: string }}
 *   date is the open make-day, or '' when none is left before the ship date.
 *   flag is CLOSED_DAY_PRODUCTION only in that empty case.
 */
export function relocateClosedMakeDay(landing, shipDate) {
  const day = String(landing || '').slice(0, 10);
  const ship = String(shipDate || '').slice(0, 10);
  if (!day) return { date: '', flag: '' };
  if (!isClosedDay(day)) return { date: day, flag: '' };
  let cursor = shiftISODate(day, 1);
  let guard = 0;
  while (ship && cursor < ship && guard < 400) {
    if (!isClosedDay(cursor)) return { date: cursor, flag: '' };
    cursor = shiftISODate(cursor, 1);
    guard += 1;
  }
  return { date: '', flag: CLOSED_DAY_PRODUCTION };
}

/**
 * Expand catering-box line items into their constituent pretzel/dip SKUs.
 * Pure function. Lookups: skuConfig[box].expandsTo first, then DEFAULT_BOX_EXPANSIONS.
 * Boxes with no mapping pass through unchanged (manager sees them as
 * "New SKU in orders" and can set up via the box-mapping tab).
 *
 * @param {Array} lineItems  [{sku|name, quantity}]
 * @param {Object} skuConfig
 * @returns {Array} new line item array (does not mutate input)
 */
export function expandBoxLineItems(lineItems, skuConfig = {}) {
  if (!Array.isArray(lineItems)) return [];
  const out = [];
  for (const li of lineItems) {
    const key = (li.sku || li.name || '').trim();
    const qty = Number(li.quantity) || 0;
    if (!key || qty <= 0) { out.push(li); continue; }
    const cfg = skuConfig[key];
    const expansion = (cfg?.expandsTo && cfg.expandsTo.length ? cfg.expandsTo : null)
      || DEFAULT_BOX_EXPANSIONS[key]
      || null;
    if (!expansion) { out.push(li); continue; }
    for (const { sku: targetSku, multiplier } of expansion) {
      const m = Number(multiplier) || 0;
      if (!targetSku || m <= 0) continue;
      out.push({ sku: targetSku, quantity: qty * m });
    }
  }
  // Dedupe pass: merge same-SKU line items by summing quantity. Avoids two
  // pills/coverage-lines for the same product when Square sends both a
  // catering box AND its constituent pretzels (the box's expansion
  // collides with the standalone line item). Case info preserved from the
  // FIRST occurrence of each SKU; later occurrences contribute only qty.
  const byKey = new Map();
  const merged = [];
  for (const li of out) {
    const k = (li.sku || li.name || '').trim();
    const q = Number(li.quantity) || 0;
    if (!k || q <= 0) { merged.push(li); continue; }
    if (!byKey.has(k)) {
      const idx = merged.length;
      const copy = { ...li, quantity: q };
      merged.push(copy);
      byKey.set(k, idx);
    } else {
      const idx = byKey.get(k);
      merged[idx].quantity = (Number(merged[idx].quantity) || 0) + q;
    }
  }
  return merged;
}

// ─── SKU META HELPER ──────────────────────────────────────────────────────

/**
 * Build accessors for SKU metadata. skuConfig (from log entries) overrides
 * the static defaults above. Pass into anything that needs to know batch
 * sizes etc.
 *
 * @param {Object} skuConfig  sku → {batchSize, traySize, caseSize, type}
 */
export function makeSkuMeta(skuConfig = {}) {
  return {
    getBatchSize: (sku) => (skuConfig[sku]?.batchSize > 0 ? skuConfig[sku].batchSize : 0) || BATCH_SIZES[sku] || 0,
    getTraySize: (sku) => (skuConfig[sku]?.traySize > 0 ? skuConfig[sku].traySize : 0) || TRAY_SIZES[sku] || 0,
    getCaseSize: (sku) => (skuConfig[sku]?.caseSize > 0 ? skuConfig[sku].caseSize : 0) || CASE_SIZES[sku] || 0,
    isFOH: (sku) => (skuConfig[sku] ? skuConfig[sku].type === 'foh' : FOH_SKUS.has((sku || '').toLowerCase()) || FOH_SKUS.has(sku)),
    isCoating: (sku) => (skuConfig[sku] ? skuConfig[sku].type === 'coating' : BAKE_GROUPS.coating.includes(sku)),
  };
}

// ─── DELIVERY LOG RESOLUTION ──────────────────────────────────────────────

/**
 * Reduce raw delivery-planner log rows to current state per delivery.
 * Last write wins. `_confirmedAt` set on confirm or status→delivered/picked_up.
 *
 * Note: this resolver does NOT include barcode handling — the planner has
 * its own resolver that adds barcodes for its UI. This shared resolver is
 * sufficient for inventory math (which only needs status, lineItems, date,
 * customer, _confirmedAt).
 *
 * @param {Array} logs
 * @param {Object} [options]
 * @param {boolean} [options.shapeOnlyEnabled=false]  Gate the new behavior.
 *   When true: each resolved delivery gets a `_shapeOnly` flag (computed
 *   BEFORE expansion, so "Catering:" prefix detection works), and box line
 *   items are expanded per skuConfig + DEFAULT_BOX_EXPANSIONS.
 * @param {Object} [options.skuConfig={}]  For box expansions.
 */
export function resolveDeliveries(logs, options = {}) {
  const { shapeOnlyEnabled = false, skuConfig = {} } = options;
  const byId = {};
  // Earliest barcode-save time per delivery. A scan can land before the
  // create row, so collect these separately and attach them at the end.
  const scannedAt = {};
  if (!Array.isArray(logs)) return [];
  logs.forEach((row, idx) => {
    const id = row.deliveryId || `legacy-${idx}`;
    if (row.action === 'delete') {
      const prev = byId[id];
      // If the delivery was already confirmed (pretzels physically left
      // the building), preserve a "ghost" record so inventory deductions
      // stick. Active-delivery views filter on `_deleted`. Without this,
      // Square cancellations after fulfillment would silently restore the
      // delivery's pretzels to the system view.
      if (prev && ['delivered', 'picked_up'].includes(prev.status)) {
        prev._deleted = true;
        return;
      }
      delete byId[id];
      return;
    }
    if (row.action === 'barcodes') {
      const ts = row.timeStamp || '';
      if (ts && (!scannedAt[id] || ts < scannedAt[id])) scannedAt[id] = ts;
      return;
    }
    if (row.action === 'note') {
      // A note row carries only { deliveryId, deliveryNote } — no date, no
      // lineItems. Without this branch it falls through to the generic
      // handler below and REPLACES the whole delivery with those empty
      // fields, so the order silently drops out of the schedule and every
      // inventory calc. Mirror the delivery-planner's own reducer: attach
      // the text, touch nothing else.
      if (byId[id]) byId[id].deliveryNote = row.deliveryNote || '';
      return;
    }
    if (row.action === 'confirm') {
      if (byId[id]) {
        byId[id].status = (byId[id].type || 'delivery').toLowerCase() === 'pickup'
          ? 'picked_up' : 'delivered';
        byId[id]._confirmedAt = row.timeStamp || '';
      }
      return;
    }
    if (row.action === 'status') {
      if (byId[id]) {
        byId[id].status = row.status || 'scheduled';
        if (['delivered', 'picked_up'].includes(byId[id].status)) byId[id]._confirmedAt = row.timeStamp || '';
      }
      return;
    }
    if (row.action === 'update') {
      const prev = byId[id];
      byId[id] = { ...row, deliveryId: id, status: row.status || 'scheduled' };
      if (prev?.barcodes) byId[id].barcodes = prev.barcodes;
      // Preserve confirmation state across update events. Square re-syncs
      // hit this path whenever a customer touches their order (notes, times,
      // any line item edit) — without this preservation, a delivery that
      // had been confirmed silently flips back to `scheduled` and its
      // inventory deduction reverses, inflating stock. Manager can still
      // explicitly un-confirm via the planner if a Square edit really
      // means "this won't ship after all".
      if (prev && ['delivered', 'picked_up'].includes(prev.status) && prev._confirmedAt) {
        byId[id].status = prev.status;
        byId[id]._confirmedAt = prev._confirmedAt;
      }
      if (prev && prev._scannedAt) byId[id]._scannedAt = prev._scannedAt;
      return;
    }
    byId[id] = { ...row, deliveryId: id, status: row.status || 'scheduled' };
  });
  Object.entries(scannedAt).forEach(([id, ts]) => {
    if (byId[id]) byId[id]._scannedAt = ts;
  });
  const out = Object.values(byId);
  if (shapeOnlyEnabled) {
    for (const d of out) {
      // Detect BEFORE expansion so the "Catering:" prefix check still matches.
      d._shapeOnly = isShapeOnlyDelivery(d);
      // Expand box line items in place. Original sheet row stays untouched;
      // this only mutates the resolved record's lineItems string.
      try {
        const items = JSON.parse(d.lineItems || '[]');
        const expanded = expandBoxLineItems(items, skuConfig);
        if (expanded !== items) d.lineItems = JSON.stringify(expanded);
      } catch (_) {}
    }
  }
  return out;
}

// ─── PRODUCTION LOG RESOLUTION ────────────────────────────────────────────

/**
 * Reduce production-log rows into per-date state + global skuConfig + skuAliases.
 * Returns { state, skuConfig, skuAliases, latestInventoryTs, productionLogs,
 * packedCases, deferrals }. `productionLogs` is the input array — kept for
 * callers that need raw rows (e.g. timestamp-precise event accounting in
 * getInventoryReport). `deferrals` maps `${team}|${sku}|${deliveryDate}` →
 * the date that work was pushed to ('' = cleared). A dips row with
 * deliveryId uses `${team}|${sku}|${deliveryDate}|${deliveryId}` so one
 * order can move without taking the other orders on that ship date.
 */
export function resolveProductionLogs(logs) {
  const state = {};
  const skuConfig = {};
  const skuAliases = { ...LEGACY_SKU_RENAMES };
  const productionLogs = Array.isArray(logs) ? logs : [];
  // packedCases keyed by deliveryId → { canonicalSku → { caseIndex → {packed, ts} } }
  // Last-write-wins per (deliveryId, sku, caseIndex). Tap to pack, tap again
  // to unpack. Display-side counts entries where packed === true.
  const packedCases = {};
  let latestInventoryTs = null;

  // Pass 1: collect skuConfig + skuAliases. We need ALL aliases known
  // before walking shape_done/bfp_done so completion entries logged under
  // OLD aliased names (e.g. "Twist - Plain") get canonicalized to
  // "4oz twist plain" — even if the alias row appears later in the log
  // than the completion row.
  productionLogs.forEach((row) => {
    if (row.action === 'sku_config') {
      if (row.sku) {
        // Optional `expandsTo` JSON column — used for catering box → pretzel
        // expansion mappings. Parse safely; bad JSON falls back to no expansion.
        let expandsTo = null;
        if (row.expandsTo) {
          try {
            const parsed = JSON.parse(row.expandsTo);
            if (Array.isArray(parsed)) expandsTo = parsed;
          } catch (_) {}
        }
        const bagsPerCase = Number(row.bagsPerCase) || 0;
        const pretzelsPerBag = Number(row.pretzelsPerBag) || 0;
        skuConfig[row.sku] = {
          batchSize: Number(row.batchSize) || 0,
          traySize: Number(row.traySize) || 0,
          caseSize: Number(row.caseSize) || 0,
          type: row.type || 'standard',
          ...(expandsTo ? { expandsTo } : {}),
          ...(bagsPerCase > 0 && pretzelsPerBag > 0 ? { bagsPerCase, pretzelsPerBag } : {}),
        };
      }
    } else if (row.action === 'sku_alias') {
      const from = (row.from || '').trim();
      const to = (row.to || '').trim();
      if (from && to) skuAliases[from] = to;
    }
  });

  // Helper: canonicalize a sku via the now-fully-populated skuAliases.
  const canonicalSku = (raw) => {
    const k = (raw || '').trim();
    return skuAliases[k] || k;
  };

  // Pass 2: walk events with aliases applied. Per-date state aggregates
  // shape_done/bfp_done by canonical sku so the display layer never sees
  // duplicate cards for the same product under old + new names.
  productionLogs.forEach((row) => {
    const { date, action } = row;
    if (!action) return;
    if (action === 'sku_config' || action === 'sku_alias') return; // handled in pass 1

    if (!date) return;
    if (!state[date]) state[date] = {};
    const s = state[date];

    if (action === 'inventory' || action === 'weekly_count') {
      // Per-SKU merge into the day's state. Multiple inventory rows on the
      // same date (e.g. Stock-tab Save All in the morning, then a per-dip
      // saveDipOnHand at noon) each update only their own SKUs without
      // wiping unrelated ones. Each SKU's value is still last-write-wins
      // across rows; rows just don't blow each other away.
      try {
        const snaps = JSON.parse(row.snapshots || '[]');
        if (!s.coldFerment) s.coldFerment = {};
        if (!s.frozen) s.frozen = {};
        if (!s.onHand) s.onHand = {};
        snaps.forEach((sn) => {
          const k = canonicalSku(sn.sku);
          if (!k) return;
          s.coldFerment[k] = Number(sn.coldFerment) || 0;
          s.frozen[k] = Number(sn.frozen) || 0;
          s.onHand[k] = Number(sn.onHand) || 0;
        });
      } catch {}
      if (row.timeStamp && (!latestInventoryTs || row.timeStamp > latestInventoryTs)) {
        latestInventoryTs = row.timeStamp;
      }
      return;
    }
    if (action === 'shape_done') {
      try {
        const incoming = JSON.parse(row.completions || '[]');
        const merged = {};
        (s.shapeDone || []).forEach((c) => { merged[c.sku] = (merged[c.sku] || 0) + (Number(c.batches) || 0); });
        incoming.forEach((c) => {
          const k = canonicalSku(c.sku);
          if (!k) return;
          merged[k] = (merged[k] || 0) + (Number(c.batches) || 0);
        });
        s.shapeDone = Object.entries(merged).map(([sku, batches]) => ({ sku, batches }));
        s.shapeWorkers = Number(row.workers) || 1;
        s.shapeTime = row.timeStamp;
      } catch {}
      return;
    }
    if (action === 'bfp_done') {
      try {
        const incoming = JSON.parse(row.completions || '[]');
        const merged = {};
        (s.bfpDone || []).forEach((c) => { merged[c.sku] = (merged[c.sku] || 0) + (Number(c.batches) || 0); });
        incoming.forEach((c) => {
          const k = canonicalSku(c.sku);
          if (!k) return;
          merged[k] = (merged[k] || 0) + (Number(c.batches) || 0);
        });
        s.bfpDone = Object.entries(merged).map(([sku, batches]) => ({ sku, batches }));
        s.bfpWorkers = Number(row.workers) || 1;
        s.bfpTime = row.timeStamp;
      } catch {}
      return;
    }
    if (action === 'cheese_done') {
      // FOH dip maker logs a batch (single or double) via the Dips-tab
      // stepper. Inventory math (getInventoryReport) reads the raw log
      // row directly and credits cf based on size; this per-date
      // aggregation is for the Dips-tab "DIPS MADE today" display.
      //
      // Merge key includes size so doubles and singles tally separately —
      // 1 single + 1 double for hot ranch = 35 + 70 = 105 dips made
      // (was incorrectly 70 = 2 × 35 before).
      try {
        const incoming = JSON.parse(row.completions || '[]');
        const merged = {};
        (s.cheeseDone || []).forEach((c) => {
          const sz = c.size || 'single';
          const k = `${c.sku}|${sz}`;
          merged[k] = (merged[k] || 0) + (Number(c.batches) || 0);
        });
        incoming.forEach((c) => {
          const sk = canonicalSku(c.sku);
          if (!sk) return;
          const sz = c.size || 'single';
          const k = `${sk}|${sz}`;
          merged[k] = (merged[k] || 0) + (Number(c.batches) || 0);
        });
        s.cheeseDone = Object.entries(merged).map(([key, batches]) => {
          const [sku, size] = key.split('|');
          return { sku, batches, size };
        });
        s.cheeseWorkers = Number(row.workers) || 1;
        s.cheeseTime = row.timeStamp;
      } catch {}
      return;
    }
    if (action === 'workers_config') {
      const n = Number(row.workers);
      const minVal = row.type === 'shape' ? 0 : 1;
      const v = Number.isNaN(n) ? minVal : Math.max(minVal, n);
      if (row.type === 'shape') s.shapeWorkers = v;
      else if (row.type === 'bfp') s.bfpWorkers = v;
    }
  });

  // Pass 3: case_packed events. These are NOT date-keyed because a tap
  // packing a case can happen on a different day than the delivery.
  // Stored top-level keyed by deliveryId. Last-write-wins per case.
  productionLogs.forEach((row) => {
    if (row.action !== 'case_packed') return;
    const deliveryId = row.deliveryId || '';
    if (!deliveryId) return;
    const sku = canonicalSku(row.sku);
    if (!sku) return;
    const caseIndex = Number(row.caseIndex) || 0;
    if (caseIndex <= 0) return;
    if (!packedCases[deliveryId]) packedCases[deliveryId] = {};
    if (!packedCases[deliveryId][sku]) packedCases[deliveryId][sku] = {};
    const prev = packedCases[deliveryId][sku][caseIndex];
    const ts = row.timeStamp || '';
    // Only overwrite if this row is newer (defensive against out-of-order logs).
    if (!prev || (prev.ts || '') < ts) {
      packedCases[deliveryId][sku][caseIndex] = {
        packed: row.packed === 'true' || row.packed === true,
        ts,
      };
    }
  });

  // Pass 4: defer events. NOT date-keyed — a defer decision applies to a
  // (team, sku, deliveryDate) tuple regardless of the day it was logged.
  // Last-write-wins by timeStamp; deferTo:'' is a tombstone that clears it.
  // Shape/BFP rows have no deliveryId, so their key stays
  // `${team}|${sku}|${deliveryDate}`. A dips row names one order
  // (deliveryId) so two cheese orders on the same ship date can move
  // separately. Same `defer` action either way.
  const deferrals = {};
  const deferralTs = {};
  productionLogs.forEach((row) => {
    if (row.action !== 'defer') return;
    const team = (row.team || '').trim();
    const sku = canonicalSku(row.sku);
    const deliveryDate = (row.deliveryDate || '').trim();
    if (!team || !sku || !deliveryDate) return;
    const deliveryId = (row.deliveryId || '').trim();
    const key = deliveryId
      ? `${team}|${sku}|${deliveryDate}|${deliveryId}`
      : `${team}|${sku}|${deliveryDate}`;
    const ts = row.timeStamp || '';
    if (!(key in deferrals) || (deferralTs[key] || '') <= ts) {
      deferrals[key] = (row.deferTo || '').trim();
      deferralTs[key] = ts;
    }
  });

  return {
    state, skuConfig, skuAliases, latestInventoryTs, productionLogs, packedCases, deferrals,
  };
}

// ─── INVENTORY HELPERS ────────────────────────────────────────────────────

/**
 * Last-counted state across all snapshots. Internal helper —
 * callers should use getInventoryReport().
 */
export function getLatestInventory(productionState) {
  const cf = {};
  const fr = {};
  const oh = {};
  Object.keys(productionState).sort().forEach((ds) => {
    const s = productionState[ds];
    Object.entries(s.coldFerment || {}).forEach(([sku, n]) => { cf[sku] = Number(n) || 0; });
    Object.entries(s.frozen || {}).forEach(([sku, n]) => { fr[sku] = Number(n) || 0; });
    Object.entries(s.onHand || {}).forEach(([sku, n]) => { oh[sku] = Number(n) || 0; });
  });
  return { coldFerment: cf, frozen: fr, onHand: oh };
}

// FOH retail sales (Square) dated before this don't draw down inventory. The
// nightly worker cron only writes `foh_sale` rows going forward, so this is a
// backstop against a backfill double-applying. Parallels RECIPE_USAGE_SINCE.
export const FOH_SALES_SINCE = '2026-09-11';

function canonicalSkuKey(raw, skuAliases) {
  const key = String(raw || '').trim();
  if (!key) return '';
  return (skuAliases && skuAliases[key]) || key;
}

function isDipSkuKey(sku) {
  const key = String(sku || '');
  return !!DIP_CONFIG[key] || isDiscontinuedDipSku(key) || /dip/i.test(key);
}

function parseSnapshotList(row) {
  try {
    const snaps = JSON.parse((row && row.snapshots) || '[]');
    return Array.isArray(snaps) ? snaps : [];
  } catch (err) {
    return [];
  }
}

export function parseAlreadyLoadedIds(value) {
  if (Array.isArray(value)) return value.map((id) => String(id || '').trim()).filter(Boolean);
  if (value == null || value === '') return [];
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) {
        return parsed.map((id) => String(id || '').trim()).filter(Boolean);
      }
    } catch (err) {
      return value.split(',').map((id) => id.trim()).filter(Boolean);
    }
  }
  return [];
}

// One-time, idempotent backfill for the 2026-12-21 count. The physical
// count was 17:39 America/Denver; the save landed at 20:43. Every delivery
// dated 12/21 or 12/22 was already on truck #18140, including orders moved
// from 12/21 to 12/22 and Sysco. Keyed by count date so replaying logs
// never deducts those orders twice. Does not edit planner or BUFFER rows.
export const COUNT_ALREADY_LOADED_BACKFILL = {
  '2026-12-21': {
    countedAt: '2026-12-22T00:39:00.000Z',
    deliveryDates: ['2026-12-21', '2026-12-22'],
  },
};

function countMetaByDate(productionLogs) {
  const meta = {};
  const touch = (date) => {
    if (!date) return null;
    if (!meta[date]) meta[date] = { countedAt: '', alreadyLoadedIds: new Set() };
    return meta[date];
  };
  (productionLogs || [])
    .slice()
    .sort((a, b) => String((a && a.timeStamp) || '').localeCompare(String((b && b.timeStamp) || '')))
    .forEach((row) => {
      if (!row) return;
      if (row.action !== 'inventory' && row.action !== 'weekly_count'
        && row.action !== 'weekly_count_loaded') return;
      const date = row.date || (row.timeStamp ? String(row.timeStamp).slice(0, 10) : '');
      const bucket = touch(date);
      if (!bucket) return;
      const countedAt = String(row.countedAt || '');
      if (countedAt && (!bucket.countedAt || countedAt < bucket.countedAt)) {
        bucket.countedAt = countedAt;
      }
      if (Object.prototype.hasOwnProperty.call(row, 'alreadyLoadedIds')) {
        bucket.alreadyLoadedIds = new Set(parseAlreadyLoadedIds(row.alreadyLoadedIds));
      }
    });
  Object.entries(COUNT_ALREADY_LOADED_BACKFILL).forEach(([date, spec]) => {
    const bucket = touch(date);
    if (!bucket || !spec) return;
    if (spec.countedAt) bucket.countedAt = spec.countedAt;
  });
  return meta;
}

function attachCountMeta(base, metaByDate) {
  const meta = (metaByDate && metaByDate[base.countDate]) || null;
  const backfill = COUNT_ALREADY_LOADED_BACKFILL[base.countDate];
  return {
    ...base,
    countedAt: (meta && meta.countedAt) || base.countedAt || '',
    alreadyLoadedIds: meta ? [...meta.alreadyLoadedIds] : parseAlreadyLoadedIds(base.alreadyLoadedIds),
    alreadyLoadedDates: (backfill && backfill.deliveryDates) || [],
  };
}

// One row per SKU. A later count that repeats the same dough number keeps
// the earlier age. A changed number, or a first count, dates the dough then.
function buildCountBaselines(productionLogs, skuAliases) {
  const metaByDate = countMetaByDate(productionLogs);
  const rows = (productionLogs || [])
    .filter((row) => row && (row.action === 'inventory' || row.action === 'weekly_count'))
    .slice()
    .sort((a, b) => String(a.timeStamp || '').localeCompare(String(b.timeStamp || '')));
  const bySku = {};
  rows.forEach((row) => {
    const ts = row.timeStamp || '';
    const date = row.date || (ts ? String(ts).slice(0, 10) : '');
    parseSnapshotList(row).forEach((sn) => {
      const key = canonicalSkuKey(sn && sn.sku, skuAliases);
      if (!key) return;
      const cf = Math.round(Number(sn.coldFerment) || 0);
      const fr = Math.round(Number(sn.frozen) || 0);
      const oh = Math.round(Number(sn.onHand) || 0);
      const prev = bySku[key];
      const sameDough = !!(prev && prev.coldFerment === cf);
      bySku[key] = attachCountMeta({
        coldFerment: cf,
        frozen: fr,
        onHand: oh,
        countTs: ts,
        countDate: date,
        countedAt: row.countedAt || '',
        alreadyLoadedIds: row.alreadyLoadedIds || [],
        ageTs: sameDough ? prev.ageTs : (ts || new Date(0).toISOString()),
      }, metaByDate);
    });
  });
  return bySku;
}

function consumeDoughQueue(doughQueue, key, amount) {
  if (!doughQueue[key]) doughQueue[key] = [];
  let left = Math.max(0, amount);
  const taken = [];
  while (left > 0 && doughQueue[key].length > 0) {
    const oldest = doughQueue[key][0];
    const take = Math.min(oldest.pretzels, left);
    oldest.pretzels -= take;
    left -= take;
    taken.push({
      ts: oldest.ts,
      pretzels: take,
      fromCount: !!oldest.fromCount,
    });
    if (oldest.pretzels <= 0) doughQueue[key].shift();
  }
  return taken;
}

function restoreDoughSlices(doughQueue, key, slices) {
  if (!doughQueue[key]) doughQueue[key] = [];
  (slices || []).slice().reverse().forEach((slice) => {
    if (!slice || !(slice.pretzels > 0)) return;
    doughQueue[key].unshift({
      ts: slice.ts || '',
      pretzels: slice.pretzels,
      fromCount: !!slice.fromCount,
    });
  });
}

function restoreDoughQueue(doughQueue, key, amount, ts) {
  if (!doughQueue[key]) doughQueue[key] = [];
  if (amount > 0) doughQueue[key].unshift({ ts: ts || '', pretzels: amount });
}

function countedBefore(baselines, key, ts) {
  const base = baselines[key];
  if (!base || !base.countTs) return false;
  return String(ts || '') <= base.countTs;
}

// Last physical/weekly count for one SKU, including PR #284 countedAt and
// alreadyLoadedIds. Callers that rebuild usable dip stock read this instead
// of inventing a second count parser.
export function getSkuCountBaseline(productionLogs, sku, skuAliases = {}) {
  const key = String(sku || '');
  if (!key) return null;
  return buildCountBaselines(productionLogs, skuAliases)[key] || null;
}

function deliveryGoneAt(delivery) {
  const confirmed = String((delivery && delivery._confirmedAt) || '');
  const scanned = String((delivery && delivery._scannedAt) || '');
  if (confirmed && scanned) return confirmed < scanned ? confirmed : scanned;
  return confirmed || scanned || '';
}

function deliveryAlreadyLoaded(delivery, base) {
  if (!delivery || !base) return false;
  const ids = parseAlreadyLoadedIds(base.alreadyLoadedIds);
  if (delivery.deliveryId && ids.includes(String(delivery.deliveryId))) return true;
  const dates = Array.isArray(base.alreadyLoadedDates) ? base.alreadyLoadedDates : [];
  return !!(delivery.date && dates.includes(delivery.date));
}

// Per item, so a one-SKU count does not throw away every other item's logs.
// A confirmed order leaves stock only when it was confirmed or barcode-
// scanned AFTER the physical count. Anything that left between the physical
// count and the save was already loaded, so it is not deducted again.
// alreadyLoadedIds and the 2026-12-21 date backfill skip the deduction even
// when the confirm landed later. Deliveries dated before the count stay skipped.
export function deliveryApplies(delivery, base) {
  if (!delivery || !['delivered', 'picked_up'].includes(delivery.status)) return false;
  if (!base || !base.countTs) return true;
  if (deliveryAlreadyLoaded(delivery, base)) return false;
  const { countDate = '', countTs } = base;
  if (delivery.date && countDate && delivery.date < countDate) return false;
  const goneAt = deliveryGoneAt(delivery);
  const physicalTs = base.countedAt || countTs;
  if (!goneAt) {
    if (!delivery.date || !countDate) return false;
    return delivery.date > countDate;
  }
  if (base.countedAt && goneAt > base.countedAt && goneAt <= countTs) return false;
  return goneAt > physicalTs;
}

function takeBucket(map, key, remaining) {
  const avail = Math.max(0, map[key] || 0);
  const n = Math.min(avail, Math.max(0, remaining));
  if (n > 0) map[key] = avail - n;
  return n;
}

/**
 * SINGLE SOURCE OF TRUTH for inventory state. Returns the current effective
 * state plus the FIFO dough age queue, "since-snapshot" flow breakdown, and
 * aging-dough alerts.
 *
 * Counts are per item. A count that saves the same dough number keeps that
 * dough's age. Ship-outs of pretzels take frozen first, then cold-ferment
 * dough, and remember the dough portion so a later bake is not counted twice.
 * Dip ship-outs take on-hand, then the bucket dip-made logs add to.
 * Catering and FOH Placeholder orders stay on the old dough-first path.
 *
 * @param {Object} args
 * @param {Array}  args.productionLogs        Raw production rows.
 * @param {Object} args.productionState       From resolveProductionLogs.
 * @param {Array}  args.allDeliveries         Resolved deliveries (for delivery deductions).
 * @param {Object} args.skuAliases
 * @param {string|null} args.latestInventoryTs
 * @param {(sku: string) => number} args.getBatchSize
 * @param {(sku: string) => number} [args.getTraySize]   Required for foh_transfer
 *        events (sheets → pretzels). If omitted, defaults to TRAY_SIZES lookup.
 */
export function getInventoryReport(args) {
  const {
    productionLogs, productionState, allDeliveries,
    skuAliases, latestInventoryTs, getBatchSize,
    getTraySize: getTraySizeArg,
  } = args;
  const getTraySize = getTraySizeArg || ((sku) => TRAY_SIZES[sku] || 0);
  const aliases = skuAliases || {};
  const stateFallback = productionState || {};
  const passedSnapshotTs = latestInventoryTs || '';

  const baselines = buildCountBaselines(productionLogs, aliases);
  if (Object.keys(baselines).length === 0) {
    const inv = getLatestInventory(stateFallback);
    const dates = Object.keys(stateFallback).filter((ds) => {
      const bucket = stateFallback[ds] || {};
      return Object.keys(bucket.coldFerment || {}).length > 0
        || Object.keys(bucket.frozen || {}).length > 0
        || Object.keys(bucket.onHand || {}).length > 0;
    }).sort();
    const countDate = dates.length ? dates[dates.length - 1] : '';
    const names = new Set([
      ...Object.keys(inv.coldFerment || {}),
      ...Object.keys(inv.frozen || {}),
      ...Object.keys(inv.onHand || {}),
    ]);
    const metaByDate = countMetaByDate(productionLogs);
    names.forEach((sku) => {
      baselines[sku] = attachCountMeta({
        coldFerment: Math.round(Number(inv.coldFerment?.[sku]) || 0),
        frozen: Math.round(Number(inv.frozen?.[sku]) || 0),
        onHand: Math.round(Number(inv.onHand?.[sku]) || 0),
        countTs: passedSnapshotTs,
        countDate,
        ageTs: passedSnapshotTs || new Date(0).toISOString(),
      }, metaByDate);
    });
  }

  const cf = {};
  const fr = {};
  const oh = {};
  const snapshotRaw = { coldFerment: {}, frozen: {}, onHand: {} };
  const perSku = {};
  const doughQueue = {};
  let latestInvDate = null;
  let latestTs = '';
  Object.entries(baselines).forEach(([sku, base]) => {
    cf[sku] = base.coldFerment;
    fr[sku] = base.frozen;
    oh[sku] = base.onHand;
    snapshotRaw.coldFerment[sku] = base.coldFerment;
    snapshotRaw.frozen[sku] = base.frozen;
    snapshotRaw.onHand[sku] = base.onHand;
    perSku[sku] = {
      coldFerment: base.coldFerment,
      frozen: base.frozen,
      onHand: base.onHand,
      date: base.countDate || '',
      timestamp: base.countTs || '',
      ageTs: base.ageTs || '',
    };
    const ageTs = base.ageTs || base.countTs || new Date(0).toISOString();
    doughQueue[sku] = base.coldFerment > 0
      ? [{
        ts: ageTs, pretzels: base.coldFerment, fromCount: true,
      }]
      : [];
    if (base.countDate && (!latestInvDate || base.countDate > latestInvDate)) latestInvDate = base.countDate;
    if (base.countTs && base.countTs > latestTs) latestTs = base.countTs;
  });

  const flowShape = {};
  const flowBfp = {};
  const flowFoh = {};
  const flowDelivered = {};
  const bfpOverbakeEvents = [];
  const fohOverPullEvents = [];
  const fohSaleShortfallEvents = [];
  const doughDiscardEvents = [];
  const credits = [];
  const bakeStack = [];
  const discardStack = [];
  const noStock = [];
  const deductionExplanations = [];

  const fohSaleLatestTsByDate = {};
  (productionLogs || []).forEach((row) => {
    if (!row || row.action !== 'foh_sale' || !row.date) return;
    const ts = row.timeStamp || '';
    if (ts >= (fohSaleLatestTsByDate[row.date] || '')) fohSaleLatestTsByDate[row.date] = ts;
  });

  const events = [];
  (productionLogs || []).forEach((row) => {
    if (!row || !row.action) return;
    if (row.action === 'shape_done' || row.action === 'bfp_done' || row.action === 'cheese_done'
      || row.action === 'foh_transfer' || row.action === 'foh_sale'
      || row.action === 'dough_discard') {
      events.push(row);
    }
  });
  (allDeliveries || []).forEach((delivery) => {
    if (!delivery || !['delivered', 'picked_up'].includes(delivery.status)) {
      if (delivery && ['delivered', 'picked_up', 'cancelled'].includes(delivery.status)) {
        deductionExplanations.push({
          deliveryId: delivery.deliveryId || '',
          customer: delivery.customer || delivery.location || '?',
          date: delivery.date || '',
          status: delivery.status || 'scheduled',
          confirmedAt: delivery._confirmedAt || '',
          decision: 'skipped',
          reason: `status="${delivery.status || 'scheduled'}" (not confirmed)`,
          deleted: !!delivery._deleted,
          items: [],
        });
      }
      return;
    }
    const stamp = delivery._confirmedAt || (delivery.date ? `${delivery.date}T12:00:00.000Z` : '');
    events.push({ action: '__delivery', timeStamp: stamp, delivery });
  });
  const eventRank = (action) => {
    if (action === '__delivery') return 2;
    if (action === 'bfp_done' || action === 'dough_discard') return 1;
    return 0;
  };
  events.sort((a, b) => {
    const byTime = String(a.timeStamp || '').localeCompare(String(b.timeStamp || ''));
    if (byTime !== 0) return byTime;
    return eventRank(a.action) - eventRank(b.action);
  });

  const stampOf = (delivery) => delivery._confirmedAt
    || (delivery.date ? `${delivery.date}T12:00:00.000Z` : '');

  events.forEach((row) => {
    const ts = row.timeStamp || '';
    if (row.action === '__delivery') {
      const { delivery } = row;
      let items = [];
      try { items = JSON.parse(delivery.lineItems || '[]'); } catch (err) { items = []; }
      const cust = delivery.customer || delivery.location || '?';
      const shapeOnly = !!delivery._shapeOnly;
      const itemTrail = [];
      let anyApplied = false;
      let skipReason = '';
      items.forEach(({ sku, quantity }) => {
        const key = canonicalSkuKey(sku, aliases);
        if (!key) return;
        const qty = Number(quantity) || 0;
        if (qty <= 0) return;
        const base = baselines[key];
        if (!deliveryApplies(delivery, base)) {
          if (!skipReason) {
            if (deliveryAlreadyLoaded(delivery, base)) {
              skipReason = 'already loaded, not in count';
            } else if (base && base.countDate && delivery.date && delivery.date < base.countDate) {
              skipReason = `delivery date ${delivery.date} < count date ${base.countDate} (count already excludes)`;
            } else {
              skipReason = `confirmedAt ${delivery._confirmedAt || delivery._scannedAt || '(none)'} ≤ count`;
            }
          }
          itemTrail.push({
            sku: key, qty, fromOh: 0, fromCf: 0, fromFr: 0, shortage: 0, applied: false,
          });
          return;
        }
        anyApplied = true;
        const dip = isDipSkuKey(key);
        let fromOh = 0;
        let fromCf = 0;
        let fromFr = 0;
        let remaining = qty;
        if (shapeOnly) {
          fromOh = takeBucket(oh, key, remaining);
          remaining -= fromOh;
          fromCf = takeBucket(cf, key, remaining);
          remaining -= fromCf;
          consumeDoughQueue(doughQueue, key, fromCf);
          fromFr = takeBucket(fr, key, remaining);
          remaining -= fromFr;
        } else if (dip) {
          fromOh = takeBucket(oh, key, remaining);
          remaining -= fromOh;
          fromCf = takeBucket(cf, key, remaining);
          remaining -= fromCf;
          consumeDoughQueue(doughQueue, key, fromCf);
          fromFr = takeBucket(fr, key, remaining);
          remaining -= fromFr;
          if (remaining > 0) {
            noStock.push({
              deliveryId: delivery.deliveryId || '',
              customer: cust,
              date: delivery.date || '',
              sku: key,
              shortage: remaining,
              kind: 'dip',
              confirmedAt: delivery._confirmedAt || stampOf(delivery),
            });
          }
        } else {
          fromFr = takeBucket(fr, key, remaining);
          remaining -= fromFr;
          fromCf = takeBucket(cf, key, remaining);
          remaining -= fromCf;
          consumeDoughQueue(doughQueue, key, fromCf);
          if (fromCf > 0) {
            credits.push({
              deliveryId: delivery.deliveryId || '',
              customer: cust,
              date: delivery.date || '',
              sku: key,
              remaining: fromCf,
              original: fromCf,
              confirmedAt: delivery._confirmedAt || stampOf(delivery),
            });
          }
          fromOh = takeBucket(oh, key, remaining);
          remaining -= fromOh;
          if (remaining > 0) {
            noStock.push({
              deliveryId: delivery.deliveryId || '',
              customer: cust,
              date: delivery.date || '',
              sku: key,
              shortage: remaining,
              kind: 'pretzel',
              confirmedAt: delivery._confirmedAt || stampOf(delivery),
            });
          }
        }
        if (!flowDelivered[key]) flowDelivered[key] = [];
        flowDelivered[key].push({
          customer: cust,
          qty,
          fulfilled: qty - remaining,
          shortage: remaining,
          confirmedAt: delivery._confirmedAt || '',
        });
        itemTrail.push({
          sku: key, qty, fromOh, fromCf, fromFr, shortage: remaining, applied: true,
        });
      });
      deductionExplanations.push({
        deliveryId: delivery.deliveryId || '',
        customer: cust,
        date: delivery.date || '',
        status: delivery.status || 'scheduled',
        confirmedAt: delivery._confirmedAt || '',
        decision: anyApplied ? 'deducted' : 'skipped',
        reason: anyApplied ? 'confirmed after this item\'s count' : (skipReason || 'no countable lines'),
        deleted: !!delivery._deleted,
        items: itemTrail,
      });
      return;
    }

    if (row.action === 'shape_done') {
      let comps = [];
      try { comps = JSON.parse(row.completions || '[]'); } catch (err) { comps = []; }
      comps.forEach((c) => {
        const key = canonicalSkuKey(c.sku, aliases);
        if (!key || countedBefore(baselines, key, ts)) return;
        const bs = getBatchSize(key);
        if (!bs) return;
        const batches = Number(c.batches) || 0;
        const p = batches * bs;
        cf[key] = (cf[key] || 0) + p;
        flowShape[key] = (flowShape[key] || 0) + batches;
        if (!doughQueue[key]) doughQueue[key] = [];
        if (p >= 0) {
          doughQueue[key].push({ ts, pretzels: p });
        } else {
          let toRemove = -p;
          while (toRemove > 0 && doughQueue[key].length > 0) {
            const last = doughQueue[key][doughQueue[key].length - 1];
            const take = Math.min(last.pretzels, toRemove);
            last.pretzels -= take;
            toRemove -= take;
            if (last.pretzels <= 0) doughQueue[key].pop();
          }
        }
      });
      return;
    }

    if (row.action === 'bfp_done') {
      let comps = [];
      try { comps = JSON.parse(row.completions || '[]'); } catch (err) { comps = []; }
      comps.forEach((c) => {
        const key = canonicalSkuKey(c.sku, aliases);
        if (!key || countedBefore(baselines, key, ts)) return;
        const bs = getBatchSize(key);
        if (!bs) return;
        const batches = Number(c.batches) || 0;
        const p = batches * bs;
        if (!p) return;
        if (p > 0) {
          let left = p;
          let absorbed = 0;
          credits.forEach((credit) => {
            if (left <= 0 || credit.sku !== key || credit.remaining <= 0) return;
            const take = Math.min(credit.remaining, left);
            credit.remaining -= take;
            absorbed += take;
            left -= take;
          });
          const real = left;
          if (real > 0 && (cf[key] || 0) < real) {
            bfpOverbakeEvents.push({
              sku: key,
              batches,
              attributedPretzels: real,
              availableBeforeBake: Math.max(0, cf[key] || 0),
              phantomPretzels: real - Math.max(0, cf[key] || 0),
              ts: ts || '',
            });
          }
          cf[key] = Math.max(0, (cf[key] || 0) - real);
          fr[key] = (fr[key] || 0) + real;
          flowBfp[key] = (flowBfp[key] || 0) + (real / bs);
          consumeDoughQueue(doughQueue, key, real);
          bakeStack.push({ sku: key, absorbed, real });
          return;
        }
        let toUndo = -p;
        while (toUndo > 0) {
          let idx = -1;
          for (let i = bakeStack.length - 1; i >= 0; i -= 1) {
            const effect = bakeStack[i];
            if (effect.sku === key && (effect.absorbed > 0 || effect.real > 0)) {
              idx = i;
              break;
            }
          }
          if (idx === -1) {
            cf[key] = (cf[key] || 0) + toUndo;
            fr[key] = (fr[key] || 0) - toUndo;
            restoreDoughQueue(doughQueue, key, toUndo, ts);
            flowBfp[key] = (flowBfp[key] || 0) - (toUndo / bs);
            toUndo = 0;
            break;
          }
          const effect = bakeStack[idx];
          const undoReal = Math.min(effect.real, toUndo);
          effect.real -= undoReal;
          toUndo -= undoReal;
          cf[key] = (cf[key] || 0) + undoReal;
          fr[key] = (fr[key] || 0) - undoReal;
          if (undoReal > 0) restoreDoughQueue(doughQueue, key, undoReal, ts);
          flowBfp[key] = (flowBfp[key] || 0) - (undoReal / bs);
          const undoAbs = Math.min(effect.absorbed, toUndo);
          effect.absorbed -= undoAbs;
          toUndo -= undoAbs;
          let restore = undoAbs;
          for (let i = credits.length - 1; i >= 0 && restore > 0; i -= 1) {
            const credit = credits[i];
            if (credit.sku !== key) continue;
            const room = credit.original - credit.remaining;
            const give = Math.min(Math.max(0, room), restore);
            credit.remaining += give;
            restore -= give;
          }
          if (effect.absorbed <= 0 && effect.real <= 0) bakeStack.splice(idx, 1);
        }
      });
      return;
    }

    if (row.action === 'dough_discard') {
      const key = canonicalSkuKey(row.sku, aliases);
      if (!key || countedBefore(baselines, key, ts)) return;
      const pieces = Math.round(Number(row.pieces) || 0);
      if (!pieces) return;
      if (pieces > 0) {
        const real = Math.min(pieces, Math.max(0, cf[key] || 0));
        cf[key] = Math.max(0, (cf[key] || 0) - real);
        const slices = consumeDoughQueue(doughQueue, key, real);
        discardStack.push({
          sku: key,
          pieces: real,
          slices,
          trays: Number(row.trays) || 0,
          note: row.note || '',
          date: row.date || '',
          ts: ts || '',
          id: row.id || '',
        });
        doughDiscardEvents.push({
          sku: key,
          pieces: real,
          trays: Number(row.trays) || 0,
          note: row.note || '',
          date: row.date || '',
          ts: ts || '',
          id: row.id || '',
        });
        return;
      }
      let toUndo = -pieces;
      while (toUndo > 0) {
        let idx = -1;
        for (let i = discardStack.length - 1; i >= 0; i -= 1) {
          if (discardStack[i].sku === key && discardStack[i].pieces > 0) {
            idx = i;
            break;
          }
        }
        if (idx === -1) {
          cf[key] = (cf[key] || 0) + toUndo;
          restoreDoughQueue(doughQueue, key, toUndo, ts);
          toUndo = 0;
          break;
        }
        const effect = discardStack[idx];
        const undoReal = Math.min(effect.pieces, toUndo);
        const restored = [];
        let left = undoReal;
        while (left > 0 && effect.slices.length > 0) {
          const last = effect.slices[effect.slices.length - 1];
          const take = Math.min(last.pretzels, left);
          last.pretzels -= take;
          left -= take;
          restored.push({
            ts: last.ts,
            pretzels: take,
            fromCount: !!last.fromCount,
          });
          if (last.pretzels <= 0) effect.slices.pop();
        }
        restoreDoughSlices(doughQueue, key, restored.reverse());
        cf[key] = (cf[key] || 0) + undoReal;
        effect.pieces -= undoReal;
        toUndo -= undoReal;
        if (effect.pieces <= 0) discardStack.splice(idx, 1);
      }
      return;
    }

    if (row.action === 'cheese_done') {
      let comps = [];
      try { comps = JSON.parse(row.completions || '[]'); } catch (err) { comps = []; }
      comps.forEach((c) => {
        const key = canonicalSkuKey(c.sku, aliases);
        if (!key || countedBefore(baselines, key, ts)) return;
        const cfg = DIP_CONFIG[key];
        let bs;
        if (isDiscontinuedDipSku(key)) return;
        if (cfg) {
          bs = c.size === 'double' ? cfg.doubleBatchSize : cfg.singleBatchSize;
        } else {
          bs = getBatchSize(key);
          if (!bs) {
            // eslint-disable-next-line no-console
            console.warn(`cheese_done: unconfigured SKU "${key}" — batch not credited (add to DIP_CONFIG or sku_config).`);
            return;
          }
        }
        const batches = Number(c.batches) || 0;
        const made = batches * bs;
        cf[key] = (cf[key] || 0) + made;
        if (!doughQueue[key]) doughQueue[key] = [];
        if (made >= 0) {
          doughQueue[key].push({ ts, pretzels: made });
        } else {
          let toRemove = -made;
          while (toRemove > 0 && doughQueue[key].length > 0) {
            const last = doughQueue[key][doughQueue[key].length - 1];
            const take = Math.min(last.pretzels, toRemove);
            last.pretzels -= take;
            toRemove -= take;
            if (last.pretzels <= 0) doughQueue[key].pop();
          }
        }
      });
      return;
    }

    if (row.action === 'foh_transfer') {
      let xfers = [];
      try { xfers = JSON.parse(row.transfers || '[]'); } catch (err) { xfers = []; }
      xfers.forEach((x) => {
        const key = canonicalSkuKey(x.sku, aliases);
        if (!key || countedBefore(baselines, key, ts)) return;
        const tray = getTraySize(key);
        if (!tray) return;
        const sheets = Number(x.sheets) || 0;
        if (!sheets) return;
        const needed = sheets * tray;
        const cfAvail = Math.max(0, cf[key] || 0);
        const frAvail = Math.max(0, fr[key] || 0);
        const fromCf = Math.min(cfAvail, needed);
        const fromFr = Math.min(frAvail, needed - fromCf);
        const deficit = needed - fromCf - fromFr;
        cf[key] = cfAvail - fromCf;
        fr[key] = frAvail - fromFr;
        flowFoh[key] = (flowFoh[key] || 0) + sheets;
        if (deficit > 0) {
          fohOverPullEvents.push({
            sku: key,
            sheets,
            requestedPretzels: needed,
            availableCf: cfAvail,
            availableFr: frAvail,
            deficitPretzels: deficit,
            ts: ts || '',
          });
        }
        consumeDoughQueue(doughQueue, key, fromCf);
      });
      return;
    }

    if (row.action === 'foh_sale') {
      if (row.date && row.date < FOH_SALES_SINCE) return;
      if (row.date && (row.timeStamp || '') !== (fohSaleLatestTsByDate[row.date] || '')) return;
      let sales = [];
      try { sales = JSON.parse(row.completions || '[]'); } catch (err) { return; }
      sales.forEach((c) => {
        const key = canonicalSkuKey(c.sku, aliases);
        if (!key || countedBefore(baselines, key, ts)) return;
        const units = Number(c.units) || 0;
        if (units <= 0) return;
        const dip = !!DIP_CONFIG[key] || key.toLowerCase().includes('dip');
        const cfAvail = Math.max(0, cf[key] || 0);
        const fromCf = Math.min(cfAvail, units);
        const ohAvail = dip ? Math.max(0, oh[key] || 0) : 0;
        const fromOh = Math.min(ohAvail, units - fromCf);
        const deficit = units - fromCf - fromOh;
        cf[key] = cfAvail - fromCf;
        if (dip) oh[key] = ohAvail - fromOh;
        flowFoh[key] = (flowFoh[key] || 0) + units;
        if (deficit > 0) {
          fohSaleShortfallEvents.push({
            sku: key,
            date: row.date || '',
            soldUnits: units,
            availableCf: cfAvail,
            availableOh: ohAvail,
            deficit,
            ts: ts || '',
          });
        }
        consumeDoughQueue(doughQueue, key, fromCf);
      });
    }
  });

  Object.keys(cf).forEach((k) => { cf[k] = Math.max(0, Math.round(cf[k])); });
  Object.keys(fr).forEach((k) => { fr[k] = Math.max(0, Math.round(fr[k])); });
  Object.keys(oh).forEach((k) => { oh[k] = Math.max(0, Math.round(oh[k])); });
  credits.forEach((credit) => {
    credit.remaining = Math.max(0, Math.round(credit.remaining));
  });

  const checks = {};
  (productionLogs || []).forEach((row) => {
    if (!row || row.action !== 'missed_log_checked') return;
    const kind = row.kind || 'unlogged_bake';
    const sku = canonicalSkuKey(row.sku, aliases);
    const id = `${kind}|${row.deliveryId || ''}|${sku}`;
    const when = row.timeStamp || '';
    if (!checks[id] || when >= checks[id]) checks[id] = when;
  });
  const hiddenByCheck = (kind, deliveryId, sku, confirmedAt) => {
    const when = checks[`${kind}|${deliveryId || ''}|${sku}`];
    if (!when) return false;
    return when >= (confirmedAt || '');
  };

  // Pretzel dough stays in the queue past 4 days so the bake screen can warn
  // and still count it. Dips keep their shelf-life prune.
  const pruneNow = Date.now();
  Object.keys(doughQueue).forEach((sku) => {
    const dipCfg = DIP_CONFIG[sku];
    doughQueue[sku] = (doughQueue[sku] || []).filter((entry) => {
      if (!entry || entry.pretzels <= 0) return false;
      if (!dipCfg) return true;
      const dropMs = (dipCfg.shelfLifeDays + 3) * 86400000;
      const ageMs = pruneNow - new Date(entry.ts).getTime();
      return ageMs < dropMs;
    });
  });

  const now = Date.now();
  const agingDough = [];
  Object.entries(doughQueue).forEach(([sku, queue]) => {
    if (isDiscontinuedDipSku(sku) || isDiscontinuedPretzelSku(sku)) return;
    const dipCfg = DIP_CONFIG[sku];
    const failAt = dipCfg ? dipCfg.shelfLifeDays : DOUGH_AGE_FAIL_DAYS;
    const warnAt = dipCfg ? Math.max(1, dipCfg.shelfLifeDays - 1) : DOUGH_AGE_WARN_DAYS;
    queue.forEach((entry) => {
      if (entry.pretzels <= 0) return;
      const ageMs = now - new Date(entry.ts).getTime();
      const ageDays = ageMs / 86400000;
      if (ageDays >= warnAt) {
        agingDough.push({
          sku,
          ageDays: Math.floor(ageDays),
          pretzels: Math.round(entry.pretzels),
          critical: ageDays >= failAt,
          shelfLifeDays: failAt,
        });
      }
    });
  });
  agingDough.sort((a, b) => b.ageDays - a.ageDays);

  const unloggedBakes = credits.filter((credit) => credit.remaining > 0
    && !hiddenByCheck('unlogged_bake', credit.deliveryId, credit.sku, credit.confirmedAt))
    .map((credit) => ({
      deliveryId: credit.deliveryId,
      customer: credit.customer,
      date: credit.date,
      sku: credit.sku,
      pretzels: credit.remaining,
      confirmedAt: credit.confirmedAt,
    }));
  const noStockShipments = noStock.filter((row) => !hiddenByCheck(
    row.kind === 'dip' ? 'no_stock_dip' : 'no_stock',
    row.deliveryId,
    row.sku,
    row.confirmedAt,
  ));
  const shipOutTabs = {};
  credits.forEach((credit) => {
    if (credit.remaining > 0) shipOutTabs[credit.sku] = (shipOutTabs[credit.sku] || 0) + credit.remaining;
  });
  const openTabs = {};
  unloggedBakes.forEach((row) => {
    openTabs[row.sku] = (openTabs[row.sku] || 0) + row.pretzels;
  });

  return {
    effective: { coldFerment: cf, frozen: fr, onHand: oh },
    doughQueue,
    flowsSinceSnapshot: {
      shape: flowShape, bfp: flowBfp, foh: flowFoh, delivered: flowDelivered,
    },
    alerts: {
      agingDough,
      bfpOverbake: bfpOverbakeEvents,
      fohOverPull: fohOverPullEvents,
      fohSaleShortfall: fohSaleShortfallEvents,
      unloggedBakes,
      noStockShipments,
      openTabs,
      doughDiscards: discardStack.filter((entry) => entry.pieces > 0).map((entry) => ({
        sku: entry.sku,
        pieces: entry.pieces,
        trays: entry.trays || 0,
        note: entry.note || '',
        date: entry.date || '',
        ts: entry.ts || '',
        id: entry.id || '',
      })),
    },
    shipOutTabs,
    snapshot: {
      date: latestInvDate,
      timestamp: latestTs || passedSnapshotTs || null,
      raw: snapshotRaw,
      perSku,
    },
    deductionExplanations,
  };
}

// ─── DELIVERY COVERAGE ATTRIBUTION ────────────────────────────────────────

const STATUS_RANK = {
  ready: 0, baking: 1, partial: 2, unstarted: 3,
};
const WORST_STATUS = (a, b) => (STATUS_RANK[a] >= STATUS_RANK[b] ? a : b);

function statusFor(qty, frozenP, doughP, shapeOnly = false) {
  if (qty <= 0) return 'ready';
  if (shapeOnly) {
    // FOH bakes from dough at fulfillment time, so dough alone counts as ready.
    // 'baking' isn't a meaningful state here — there's no BFP step to wait on.
    if (frozenP + doughP >= qty) return 'ready';
    if (frozenP + doughP > 0) return 'partial';
    return 'unstarted';
  }
  if (frozenP >= qty) return 'ready';
  if (frozenP + doughP >= qty) return 'baking';
  if (frozenP + doughP > 0) return 'partial';
  return 'unstarted';
}

/**
 * FIFO attribute current effective inventory across active deliveries.
 * Returns Map<deliveryId, {sku→{qty, frozenP, doughP, needShapeP, needBfpP, status}, aggregateStatus}>.
 *
 * Each delivery may have multiple SKUs. `aggregateStatus` is the worst child
 * status — used for one-line UI badges. Lines whose SKU has no batchSize
 * (FOH or unconfigured) are excluded entirely — they shouldn't drag the
 * aggregate to "to make" since they aren't produced in-house.
 *
 * @param {Object} args
 * @param {Array}  args.activeDeliveries   Deliveries with status NOT in delivered/picked_up/cancelled.
 * @param {Object} args.inventoryReport    From getInventoryReport.
 * @param {Object} args.skuAliases
 * @param {(sku: string) => number} [args.getBatchSize]  If provided, lines where
 *        getBatchSize(canonicalSku) === 0 are skipped (FOH/unconfigured).
 */
export function attributeDeliveryCoverage({
  activeDeliveries, inventoryReport, skuAliases, getBatchSize,
}) {
  // Build per-SKU FIFO queue of {deliveryId, qty}, sorted by date then timestamp.
  const sortedDeliveries = [...activeDeliveries].sort((a, b) => {
    const d = (a.date || '').localeCompare(b.date || '');
    return d !== 0 ? d : (a.timeStamp || '').localeCompare(b.timeStamp || '');
  });

  // Track per-SKU remaining inventory as we walk deliveries
  const frozenLeft = { ...inventoryReport.effective.frozen };
  const doughLeft = { ...inventoryReport.effective.coldFerment };

  // onHand items are immediately ready (inventory snapshots / manual stock counts).
  // Include them in frozenLeft so they register as "ready" coverage.
  for (const [k, v] of Object.entries(inventoryReport.effective.onHand || {})) {
    if (v > 0) frozenLeft[k] = (frozenLeft[k] || 0) + v;
  }
  // Dip SKUs have no BFP step — cheese_done credits coldFerment (refrigerated)
  // but the product is immediately ready. Move dip coldFerment into frozenLeft
  // so coverage shows "ready" rather than "baking".
  for (const dipKey of Object.keys(DIP_CONFIG)) {
    const cf = doughLeft[dipKey] || 0;
    if (cf > 0) {
      frozenLeft[dipKey] = (frozenLeft[dipKey] || 0) + cf;
      doughLeft[dipKey] = 0;
    }
  }

  const coverage = new Map();

  sortedDeliveries.forEach((delivery) => {
    const id = delivery.deliveryId;
    if (!id) return;
    let lineItems = [];
    try { lineItems = JSON.parse(delivery.lineItems || '[]'); } catch {}
    const lines = {};
    let aggregate = 'ready';
    let hasProductionSku = false;

    lineItems.forEach(({ sku, quantity }) => {
      let key = (sku || '').trim();
      if (!key) return;
      if (skuAliases[key]) key = skuAliases[key];
      const qty = Number(quantity) || 0;
      if (qty <= 0) return;
      // Discontinued dips and pretzels still show on the order. They are
      // not production work, so they must not pull the order toward "to make".
      if (isDiscontinuedDipSku(key) || isDiscontinuedPretzelSku(key)) return;
      // Skip FOH/unconfigured SKUs — they aren't produced in-house, so
      // they shouldn't drag the aggregate to "to make".
      if (getBatchSize && getBatchSize(key) === 0) return;
      hasProductionSku = true;

      const fAvail = frozenLeft[key] || 0;
      const dAvail = doughLeft[key] || 0;
      // Frozen still covers Christkindl. Unbaked dough does not, so a
      // Christkindl line cannot take dough a customer order still needs.
      const skipDough = isChristkindlCustomer(delivery.customer)
        || isChristkindlCustomer(delivery.location);

      const frozenP = Math.min(fAvail, qty);
      frozenLeft[key] = fAvail - frozenP;

      const remainingAfterFrozen = qty - frozenP;
      const doughP = skipDough ? 0 : Math.min(dAvail, remainingAfterFrozen);
      if (!skipDough) doughLeft[key] = dAvail - doughP;

      const needShapeP = Math.max(0, qty - frozenP - doughP);
      // Shape-only deliveries skip BFP: the FOH bakes them fresh, so once
      // dough exists they're satisfied. needBfpP collapses to 0.
      const needBfpP = delivery._shapeOnly ? 0 : Math.max(0, qty - frozenP);
      const lineStatus = statusFor(qty, frozenP, doughP, delivery._shapeOnly);

      lines[key] = {
        sku: key,
        qty,
        frozenP,
        doughP,
        needShapeP,
        needBfpP,
        status: lineStatus,
      };
      aggregate = WORST_STATUS(aggregate, lineStatus);
    });

    coverage.set(id, {
      deliveryId: id,
      date: delivery.date || '',
      customer: delivery.customer || delivery.location || '',
      shapeOnly: !!delivery._shapeOnly,
      lines,
      aggregateStatus: hasProductionSku ? aggregate : null,
    });
  });

  return coverage;
}

// ─── CHEESE-DIP PRODUCTION SCHEDULING ─────────────────────────────────────

const CHEESE_SKU_KEY = '3oz cheese dip';

// ISO-date helpers — keep cheese math purely string-based to avoid TZ pitfalls.
function parseISODate(s) {
  const [y, m, d] = (s || '').split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
}
function addDaysISO(s, n) {
  const dt = parseISODate(s);
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
}

/**
 * Schedule batches for any FOH dip (cheese, hot ranch, sweet cream, etc).
 *
 * Phantom-delivery model: combines per-day delivery demand (line items
 * matching this dip's SKU) with a constant FOH walk-in rate, walks
 * forward day-by-day, and when inventory would dip negative, schedules
 * one batch on the LATEST valid day inside the [day − maxLead, day − minLead]
 * window. Honors the dailyCap cap. Single batch by default; upgrades to
 * double when same-day deficit exceeds singleBatchSize.
 *
 * Used by:
 *   - production app (Dips tab) — manager sees per-day "make a batch" cards.
 *   - worker (/foh-cal.ics) — emits an iCalendar VEVENT per scheduled batch.
 * Both call this exact function so the calendar and the manager view never
 * disagree.
 *
 * @param {Object} args
 * @param {string} args.dipSku              Key into DIP_CONFIG (e.g. '3oz cheese dip').
 * @param {Array}  args.deliveries          Resolved deliveries (active + confirmed).
 * @param {Object} args.inventoryReport     From getInventoryReport.
 * @param {number} args.fohDailyAvg         Average FOH walk-in units/day for this dip (Square).
 *   Only used when walk-in demand is on (WALK_IN_DIP_DEMAND_ENABLED, or
 *   args.walkInEnabled); otherwise walk-in demand is 0.
 * @param {boolean} [args.walkInEnabled]    Override WALK_IN_DIP_DEMAND_ENABLED.
 * @param {string} args.today               'YYYY-MM-DD' (Mountain TZ).
 * @param {Object} args.skuAliases          From resolveProductionLogs.
 * @param {Object} [args.deferrals]         From resolveProductionLogs. A dips
 *   entry (`dips|sku|deliveryDate|deliveryId`) moves that order's make-day
 *   to deferTo. Shape/BFP keys are ignored here. Omitted = no moves.
 * @param {number} [args.lookaheadDays=14]  How far forward to plan.
 * @returns {{
 *   dipSku: string,
 *   batches: Array<{date, dayIndex, covers, foh, overdue, fillsDay, size: 'single'|'double', units: number}>,
 *     Cheese covers also carry cups (3oz) and bulkBags (25-srv) beside qty.
 *   demandByDate: Array<{date, delivery, foh, total, covers}>,
 *   startInventory: number,
 *   fohDailyAvg: number,
 * }}
 */
// Make-day a dips defer log pushed this order to. '' when it was never
// deferred or the latest row cleared it (deferTo:''). Shape keys are a
// different team, so they do not match.
export function dipDeferTo(deferrals, dipSku, delivery) {
  if (!deferrals || !delivery) return '';
  const date = String(delivery.date || '').trim();
  if (!date) return '';
  const id = String(delivery.deliveryId || '').trim();
  if (id) {
    const perOrder = `dips|${dipSku}|${date}|${id}`;
    if (Object.hasOwn(deferrals, perOrder)) return String(deferrals[perOrder] || '').trim();
  }
  const perDate = `dips|${dipSku}|${date}`;
  if (Object.hasOwn(deferrals, perDate)) return String(deferrals[perDate] || '').trim();
  return '';
}

export function scheduleDip({
  dipSku, deliveries, inventoryReport, fohDailyAvg, today, skuAliases, deferrals = null, lookaheadDays = 14,
  walkInEnabled = WALK_IN_DIP_DEMAND_ENABLED,
}) {
  const cfg = DIP_CONFIG[dipSku];
  // FOH-only dips (e.g. portion-served dangerous/sweet cream dips) aren't
  // production-scheduled — return an empty result instead of throwing so
  // accidental callers (typo, future feature, manual invocation) don't kill
  // production-app rendering. Configured dips still flow through normally.
  if (!cfg) {
    // eslint-disable-next-line no-console
    console.warn(`scheduleDip: dipSku "${dipSku}" not in DIP_CONFIG — returning empty schedule (FOH or unconfigured?)`);
    return {
      dipSku,
      batches: [],
      demandByDate: [],
      startInventory: 0,
      fohDailyAvg: Math.max(0, Number(fohDailyAvg) || 0),
    };
  }
  const dailyAvg = walkInEnabled ? Math.max(0, Number(fohDailyAvg) || 0) : 0;
  // Look further than the user-visible horizon so the algorithm "sees" deliveries
  // whose window straddles the edge (e.g. a delivery on day 16 has a window
  // ending on day 14, which we still need to plan for).
  const dayCount = lookaheadDays + cfg.maxLead + 1;

  const demand = Array.from({ length: dayCount }, (_, i) => ({
    date: addDaysISO(today, i),
    delivery: 0,
    foh: dailyAvg,
    total: dailyAvg,
    covers: [],
    deferred: [],
  }));
  // Orders we may still need to name on their make-day when a deferral
  // left them covered by surplus instead of their own batch.
  const planned = [];
  const indexOf = (date) => Math.round((parseISODate(date) - parseISODate(today)) / 86400000);

  (deliveries || []).forEach((d) => {
    if (['delivered', 'picked_up', 'cancelled'].includes(d.status)) return;
    if (!d.date || d.date < today) return;
    // Closed delivery date: do not make the dip. Customer orders are flagged
    // by closedDayPlanForOrder; BUFFER lines are skipped with no flag.
    // A delivery on an open day whose only legal make-day is closed is the
    // same: leave it out of demand so it is not pushed onto another date.
    const closedPlan = closedDayPlanForOrder(d);
    if (!closedPlan.schedule) return;
    const dipLane = closedPlan.lanes[cfg.key];
    if (dipLane && dipLane.length === 0) return;
    let lineItems = [];
    try { lineItems = JSON.parse(d.lineItems || '[]'); } catch {}
    let qtyForDip = 0;
    // Pack split is display-only. qty stays servings so leftover on-hand
    // cups and batch rounding keep the same math as before.
    let cupsForDip = 0;
    let bulkBagsForDip = 0;
    lineItems.forEach(({ sku, quantity }) => {
      let key = (sku || '').trim();
      if (isBufferName(key)) return;
      if (skuAliases && skuAliases[key]) key = skuAliases[key];
      if (!key || isDiscontinuedDipSku(key)) return;
      const bulkServings = bulkCheeseDipServings(key, quantity);
      if (bulkServings > 0) {
        if (dipSku === CHEESE_SKU_KEY) {
          qtyForDip += bulkServings;
          bulkBagsForDip += Number(quantity) || 0;
        }
        return;
      }
      if (key !== dipSku) {
        noteUnmappedDipSku(key);
        return;
      }
      const units = Number(quantity) || 0;
      qtyForDip += units;
      if (dipSku === CHEESE_SKU_KEY) cupsForDip += units;
    });
    if (qtyForDip <= 0) return;
    const dayIdx = indexOf(d.date);
    if (dayIdx < 0 || dayIdx >= dayCount) return;
    const cover = {
      customer: d.customer || d.location || '?',
      qty: qtyForDip,
      cups: cupsForDip,
      bulkBags: bulkBagsForDip,
      deliveryDate: d.date,
      deliveryId: d.deliveryId || '',
    };
    // Staff moved this order's make to a later day (still before it ships).
    // It stays out of today's count and is produced on deferTo instead.
    // A deferral onto a closed day is ignored. The make stays on an open
    // day inside the lead window. The order's ship date is not changed.
    let deferTo = dipDeferTo(deferrals, dipSku, d);
    if (deferTo && isClosedDay(deferTo)) deferTo = '';
    const deferIndex = deferTo ? indexOf(deferTo) : -1;
    const deferActive = !!deferTo && deferTo > today && deferTo < d.date
      && deferIndex >= 0 && deferIndex < dayCount;
    if (deferActive) {
      demand[dayIdx].deferred.push({ qty: qtyForDip, makeIndex: deferIndex, covers: [cover] });
      planned.push({ makeIndex: deferIndex, cover });
      return;
    }
    const natural = dayIdx - cfg.minLead;
    planned.push({ makeIndex: natural < 0 ? 0 : natural, cover });
    demand[dayIdx].delivery += qtyForDip;
    demand[dayIdx].total += qtyForDip;
    demand[dayIdx].covers.push(cover);
  });

  // Starting inventory = sum across all three buckets. Pre-Phase-3a snapshots
  // wrote to `fr`; Phase-3a+ writes to `oh`; cheese_done credits `cf`.
  const cfStart = inventoryReport?.effective?.coldFerment?.[dipSku] || 0;
  const frStart = inventoryReport?.effective?.frozen?.[dipSku] || 0;
  const ohStart = inventoryReport?.effective?.onHand?.[dipSku] || 0;
  const startInventory = cfStart + frStart + ohStart;

  const batches = [];
  // How many batches are already on a day. A normal lead window still gets
  // one batch per day. A one-day window, or a window that has already
  // passed, can stack more batches on that day so a 300-serving wholesale
  // order is not left as a single 150 batch.
  const batchCounts = new Map();
  const countOn = (dayIdx) => batchCounts.get(dayIdx) || 0;
  // Make-days that already hold a deferred order. Later demand whose
  // latest legal day is one of these stacks here, so Fisher's Thursday
  // batch stays on Tuesday with the Wednesday orders moved onto it.
  const forcedStack = new Set();
  let inv = startInventory;
  // Pick batch size at placement time. If the immediate deficit (-inv at the
  // time we decide to place) exceeds a single, upgrade to double.
  const pickSize = (deficit) => {
    if (cfg.doubleBatchSize === cfg.singleBatchSize) return { size: 'single', units: cfg.singleBatchSize };
    if (deficit > cfg.singleBatchSize) return { size: 'double', units: cfg.doubleBatchSize };
    return { size: 'single', units: cfg.singleBatchSize };
  };
  const place = (j, overdue, demandDay, coversOverride) => {
    if (j < 0 || j >= demand.length || isClosedDay(demand[j].date)) return false;
    const { size, units } = pickSize(-inv);
    if (!(units > 0)) return false;
    const covers = coversOverride || demand[demandDay].covers;
    batches.push({
      date: demand[j].date,
      dayIndex: j,
      covers: [...covers],
      foh: demand[demandDay].foh,
      overdue,
      fillsDay: demandDay,
      size,
      units,
    });
    batchCounts.set(j, countOn(j) + 1);
    inv += units;
    return true;
  };

  for (let i = 0; i < dayCount; i++) {
    inv -= demand[i].total;
    let guard = 0;
    while (inv < 0 && guard < 40) {
      guard += 1;
      let placed = false;
      const earliest = Math.max(0, i - cfg.maxLead);
      const latest = i - cfg.minLead;
      // One legal make-day (or the make-by day is today): keep adding
      // batches there until this day's deficit is covered.
      const singleDay = latest >= 0 && (latest === earliest || forcedStack.has(latest));
      if (latest >= earliest) {
        // Walk from the latest legal day backward. Closed days are skipped
        // so the batch lands on the previous open day still inside the
        // lead window (the scheduler already supports that shift).
        for (let j = latest; j >= earliest; j--) {
          if (j < 0) break;
          if (isClosedDay(demand[j].date)) continue;
          if (!singleDay && countOn(j) > 0) continue;
          placed = place(j, false, i);
          break;
        }
      }
      // Lead window is entirely before today. Make it today, and keep
      // going until the servings fit. Tuesday's order viewed on Monday
      // lands here. A today-only FOH deficit (no delivery) is left for a
      // later day to place inside its own window, so retail dips don't
      // flip to "overdue" just because walk-in demand starts this morning.
      // Never make it on a closed today — that would schedule production
      // on a day the shop is shut.
      if (!placed && latest < 0 && !(i === 0 && demand[i].delivery <= 0)) {
        if (!isClosedDay(demand[0].date)) placed = place(0, true, i);
      }
      if (!placed) {
        for (let j = 0; j < i; j++) {
          if (isClosedDay(demand[j].date)) continue;
          if (countOn(j) === 0) {
            placed = place(j, true, i);
            break;
          }
        }
      }
      if (!placed) break;
    }
    // Deferred orders are consumed on the ship date but made on deferTo.
    // Stacking is allowed there: the worker asked for one make-day.
    for (const portion of demand[i].deferred) {
      inv -= portion.qty;
      let guard2 = 0;
      while (inv < 0 && guard2 < 40) {
        guard2 += 1;
        const placed = place(portion.makeIndex, false, i, portion.covers);
        if (!placed) break;
        forcedStack.add(portion.makeIndex);
      }
    }
  }

  // A deferred make-day's surplus can feed the order that already belonged
  // on that day (Fisher, made two days before Thursday). Name it on the
  // batch. With no deferrals this does not run, so an untouched schedule
  // stays the same.
  if (demand.some((day) => day.deferred.length)) {
    const seen = new Set();
    batches.forEach((b) => {
      (b.covers || []).forEach((c) => {
        seen.add(`${c.deliveryId}|${c.deliveryDate}|${c.qty}`);
      });
    });
    planned.forEach((p) => {
      const c = p.cover;
      const k = `${c.deliveryId}|${c.deliveryDate}|${c.qty}`;
      if (seen.has(k)) return;
      if (p.makeIndex < 0 || p.makeIndex >= dayCount) return;
      const host = batches.find((b) => b.dayIndex === p.makeIndex);
      if (!host) return;
      host.covers.push(c);
      seen.add(k);
    });
  }

  return {
    dipSku,
    batches: batches.sort((a, b) => a.dayIndex - b.dayIndex),
    demandByDate: demand.slice(0, lookaheadDays + 1),
    startInventory,
    fohDailyAvg: dailyAvg,
  };
}

// Backward-compat shim — existing callers still work, get the same output
// with size:'single' on every batch (cheese has only one size).
export function scheduleCheese(args) {
  return scheduleDip({ dipSku: CHEESE_SKU_KEY, ...args });
}

export const CHEESE_KEY = CHEESE_SKU_KEY; // exported for callers that need the canonical SKU name

// FOH/DAY and RUNWAY on the cheese stocked card are the 28-day Square
// average. Christkindlmarkt sales inflate that number, so both stay off
// the card while walk-in demand is off. Other dips keep the figures.
export function hideCheeseWalkInMetrics(dipSku) {
  return !WALK_IN_DIP_DEMAND_ENABLED && dipSku === CHEESE_KEY;
}

// ─── INGREDIENT INVENTORY: RECIPE CONSUMPTION + STOCK ─────────────────────────
// The ingredient-inventory pages (static/inventory/, static/inventory-forecast/)
// draw stock down automatically as the shape team and dip maker log batches.
//
// Model (all derived, no per-batch writes):
//   stock = { set_stock anchor, or 0 }
//         + Σ receive packs after the anchor
//         + Σ manual adjust after the anchor  − Σ manual use after the anchor
//         − Σ recipe consumption of shape_done/cheese_done batches dated after
//           max(anchor date, RECIPE_USAGE_SINCE)
//   then floored at 0 — a physical count that reads low just means we miscounted.

// Batches shaped/made before this date don't deduct — the feature went live
// here, and applying it to all history would zero every ingredient out.
export const RECIPE_USAGE_SINCE = '2026-09-11';

const GRAMS_PER = { LB: 453.592, OZ: 28.3495 };

// Grams in one stock unit of a pack. Stock unit = the pack's inner unit
// (parsePackSize innerUnitLabel), e.g. one "1 LB" piece or one "50 LB" bag.
// GAL needs a per-product density (ingredient_density recipe rows); count
// units (EA/CT) and blank pack sizes can't be converted → 0.
export function gramsPerStockUnit(packSize, density = 0) {
  const parts = String(packSize || '').split('/');
  if (parts.length < 3) return 0;
  const qty = parseFloat(parts[1]);
  const unit = parts[2].trim().toUpperCase();
  if (!(qty > 0)) return 0;
  if (GRAMS_PER[unit]) return qty * GRAMS_PER[unit];
  if (unit === 'GAL') return density > 0 ? density : 0; // density is g per 1 GAL
  return 0;
}

// Shared recipe-log reducer — was copy-pasted into the recipes and forecast
// pages. { scaleMap: sku→{pretzelsPerTray,traysPerBatch},
//          recipeMap: sku→{productId→gramsPerBatch},
//          densityMap: productId→gramsPerInnerUnit }.
export function resolveRecipes(recipeLogs) {
  const scaleMap = {};
  const recipeMap = {};
  const densityMap = {};
  (Array.isArray(recipeLogs) ? recipeLogs : []).forEach((r) => {
    if (r.action === 'sku_scale' && r.sku) {
      const ppt = Number(r.pretzelsPerTray);
      const tpb = Number(r.traysPerBatch);
      if (ppt > 0 && tpb > 0) scaleMap[r.sku] = { pretzelsPerTray: ppt, traysPerBatch: tpb };
    } else if (r.action === 'recipe_v2' && r.sku && r.productId) {
      if (!recipeMap[r.sku]) recipeMap[r.sku] = {};
      const v = Number(r.gramsPerBatch);
      if (!Number.isNaN(v)) recipeMap[r.sku][r.productId] = v;
    } else if (r.action === 'ingredient_density' && r.productId) {
      const v = Number(r.gramsPerInnerUnit);
      if (v > 0) densityMap[r.productId] = v;
    }
  });
  return { scaleMap, recipeMap, densityMap };
}

function waitMs(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

function sameNumber(a, b) {
  const na = Number(a);
  const nb = Number(b);
  return !Number.isNaN(na) && !Number.isNaN(nb) && na === nb;
}

// Grams the Save button should trust. A focused number input on mobile can
// still report "" when the button's click runs, even after the cook typed a
// value — the input events already saw it, so `tracked` (productId → last
// typed string) fills that gap. A non-empty DOM value always wins.
export function readRecipeLineGrams(domLines, tracked = {}) {
  const out = [];
  const seen = new Set();
  (Array.isArray(domLines) ? domLines : []).forEach((line) => {
    if (!line || !line.productId || seen.has(line.productId)) return;
    seen.add(line.productId);
    const domValue = line.value == null ? '' : String(line.value).trim();
    const remembered = Object.hasOwn(tracked, line.productId) ? tracked[line.productId] : undefined;
    let grams = domValue;
    if (grams === '' && remembered != null) grams = String(remembered).trim();
    out.push({ productId: line.productId, grams });
  });
  return out;
}

// Rows to append for one Save Recipe click.
//   - New or edited lines only. Re-posting every flour/water/yeast line is
//     what made the logger 500 under a burst of parallel writes, and a
//     rejected line never appeared in the log (the new cheese line vanished
//     on reload).
//   - Lines the cook explicitly removed are written as 0. Lines that are
//     simply not on screen (archived ingredients the editor hid) are left
//     alone — treating "not in the DOM" as delete would wipe them on every save.
//   - Blank new lines are not written.
export function planRecipeWrites({
  sku,
  previousRecipe = {},
  previousScale = null,
  previousDensity = {},
  pretzelsPerTray,
  traysPerBatch,
  lines = [],
  removedProductIds = [],
  densities = [],
  timeStamp,
  updatedBy = '',
} = {}) {
  const writes = [];
  const seen = new Set();

  (Array.isArray(lines) ? lines : []).forEach((line) => {
    if (!line || !line.productId || seen.has(line.productId)) return;
    seen.add(line.productId);
    const grams = parseFloat(line.grams);
    const prevRaw = Object.hasOwn(previousRecipe, line.productId) ? previousRecipe[line.productId] : null;
    const prevNum = prevRaw == null || prevRaw === '' ? null : Number(prevRaw);
    if (Number.isNaN(grams) || grams < 0) {
      // Cleared field on a line that used to have grams → retire it.
      if (prevNum != null && prevNum !== 0) {
        writes.push({
          action: 'recipe_v2', sku, productId: line.productId, gramsPerBatch: '0', timeStamp, updatedBy,
        });
      }
      return;
    }
    if (grams === 0 && (prevNum == null || prevNum === 0)) return;
    if (prevNum != null && prevNum === grams) return;
    writes.push({
      action: 'recipe_v2', sku, productId: line.productId, gramsPerBatch: String(grams), timeStamp, updatedBy,
    });
  });

  (Array.isArray(removedProductIds) ? removedProductIds : []).forEach((productId) => {
    if (!productId || seen.has(productId)) return;
    const prevNum = Number(previousRecipe[productId]);
    if (Number.isNaN(prevNum) || prevNum === 0) return;
    seen.add(productId);
    writes.push({
      action: 'recipe_v2', sku, productId, gramsPerBatch: '0', timeStamp, updatedBy,
    });
  });

  const ppt = Number(pretzelsPerTray);
  const tpb = Number(traysPerBatch);
  const scaleOk = ppt > 0 && tpb > 0;
  const scaleChanged = !previousScale
    || !sameNumber(previousScale.pretzelsPerTray, ppt)
    || !sameNumber(previousScale.traysPerBatch, tpb);
  if (scaleOk && scaleChanged) {
    writes.push({
      action: 'sku_scale',
      sku,
      pretzelsPerTray: String(ppt),
      traysPerBatch: String(tpb),
      timeStamp,
      updatedBy,
    });
  }

  (Array.isArray(densities) ? densities : []).forEach((d) => {
    if (!d || !d.productId) return;
    const v = parseFloat(d.gramsPerInnerUnit);
    if (Number.isNaN(v) || v <= 0) return;
    if (sameNumber(previousDensity[d.productId], v)) return;
    writes.push({
      action: 'ingredient_density',
      productId: d.productId,
      gramsPerInnerUnit: String(v),
      timeStamp,
      updatedBy,
    });
  });

  return writes;
}

// One row at a time. Parallel POSTs to the log worker return HTTP 500 for
// some of the batch while others land, and Promise.all then reports the
// whole save as failed. Retries the failed row before moving on, and keeps
// going so one bad line doesn't drop the rest. Returns the rows that still
// failed after retries: { row, error }.
export async function writeLogRows(appendLog, logpath, rows, options = {}) {
  const retries = options.retries == null ? 2 : options.retries;
  const delayMs = options.delayMs == null ? 250 : options.delayMs;
  const failures = [];
  const list = Array.isArray(rows) ? rows : [];

  async function writeOne(row, attempt) {
    try {
      await appendLog(logpath, row);
      return null;
    } catch (err) {
      if (attempt >= retries) return err;
      if (delayMs > 0) await waitMs(delayMs * (attempt + 1));
      return writeOne(row, attempt + 1);
    }
  }

  let index = 0;
  while (index < list.length) {
    const row = list[index];
    index += 1;
    const error = await writeOne(row, 0);
    if (error) failures.push({ row, error });
  }
  return failures;
}

const SIZE_MULT = { single: 1, double: 2, triple: 3 };

// Recipe consumption from the production log. Returns per-product usage as
// [{date, units}] entries (not a single total) so the stock calc can drop the
// ones that predate a product's manual-count anchor.
//   { usageEntriesByProduct: { productId: [{date, units}] },
//     untracked: Set<productId> }  — untracked = referenced by a batched recipe
//   but with no gram→unit conversion (needs a pack size or density).
export function computeRecipeUsage({
  productionLogs, recipeMap = {}, densityMap = {}, catalog = [],
  since = RECIPE_USAGE_SINCE, skuAliases = LEGACY_SKU_RENAMES,
} = {}) {
  const packById = {};
  (Array.isArray(catalog) ? catalog : []).forEach((p) => { packById[p.id] = p.packSize || ''; });
  const canonical = (raw) => {
    const k = String(raw || '').trim();
    return skuAliases[k] || k;
  };

  // One entry per batch, with the production row's timestamp, so a physical
  // count can ignore batches made earlier that same day and still deduct
  // batches made after the count.
  const eventsByProduct = {};
  (Array.isArray(productionLogs) ? productionLogs : []).forEach((row) => {
    if (row.action !== 'shape_done' && row.action !== 'cheese_done') return;
    if (!row.date || row.date < since) return;
    let completions = [];
    try { completions = JSON.parse(row.completions || '[]'); } catch (_) { return; }
    if (!Array.isArray(completions)) return;
    completions.forEach((c) => {
      const recipe = recipeMap[canonical(c.sku)];
      if (!recipe) return;
      const mult = (Number(c.batches) || 0) * (SIZE_MULT[c.size || 'single'] || 1);
      if (!mult) return;
      Object.entries(recipe).forEach(([pid, grams]) => {
        if (!grams) return;
        if (!eventsByProduct[pid]) eventsByProduct[pid] = [];
        eventsByProduct[pid].push({
          date: row.date,
          timeStamp: row.timeStamp || '',
          grams: grams * mult,
        });
      });
    });
  });

  const usageEntriesByProduct = {};
  const untracked = new Set();
  Object.entries(eventsByProduct).forEach(([pid, events]) => {
    const gpu = gramsPerStockUnit(packById[pid], densityMap[pid]);
    const totalGrams = events.reduce((s, e) => s + e.grams, 0);
    if (!(gpu > 0)) {
      if (totalGrams > 0) untracked.add(pid);
      return;
    }
    usageEntriesByProduct[pid] = events
      .map((e) => ({ date: e.date, timeStamp: e.timeStamp, units: e.grams / gpu }))
      .sort((a, b) => (a.timeStamp || a.date).localeCompare(b.timeStamp || b.date));
  });

  return { usageEntriesByProduct, untracked };
}

// Compare vendor codes with or without leading zeros (0877506 vs 877506).
export function vendorCodeKey(code) {
  const s = String(code || '').trim();
  if (!s) return '';
  const stripped = s.replace(/^0+/, '');
  return stripped || s;
}

// Active-catalog id for a log productId.
//   - An id that is already in the catalog stays put (including a real
//     new-<code> product added from Receiving).
//   - new-<code> that is NOT its own catalog row maps onto the catalog item
//     with that vendor code. Old flour / cup / lid receives were logged as
//     new-8091092, new-1851438, new-2939411 and showed up as extra rows.
//   - Anything else (and an archived id, which is not in `catalog`) is
//     dropped. Archiving the phantom row never removed it, because the row
//     was invented here from the receive log rather than from the catalog.
export function resolveStockProductId(rawId, catalog) {
  const list = Array.isArray(catalog) ? catalog : [];
  if (!rawId) return null;
  if (list.some((p) => p && p.id === rawId)) return rawId;
  const match = /^new-(.+)$/.exec(String(rawId));
  if (!match) return null;
  const key = vendorCodeKey(match[1]);
  if (!key) return null;
  const hit = list.find((p) => p && vendorCodeKey(p.usFoodsCode) === key);
  return hit ? hit.id : null;
}

// The ingredient-inventory table state. Replaces the copy of computeInventory()
// that lived in both inventory pages.
//   catalog: resolveIngredients(receivingLogs) output ({id,name,packSize,par?})
//   receivingLogs: /dangpretz/receiving   inventoryLogs: /dangpretz/inventory
//   usageEntriesByProduct: from computeRecipeUsage
// Returns Map(productId -> { productId, productName, packSize, stock, par,
//   lastReceived, lastUsed }). stock is floored at 0.
export function computeIngredientStock({
  catalog = [], receivingLogs = [], inventoryLogs = [],
  usageEntriesByProduct = {}, since = RECIPE_USAGE_SINCE,
} = {}) {
  const map = new Map();
  const seed = (id, extra) => {
    if (!map.has(id)) {
      map.set(id, {
        productId: id,
        productName: id,
        packSize: '',
        stock: 0,
        par: null,
        lastReceived: null,
        lastUsed: null,
        lastUpdated: null,
        _anchorTs: '',
        _anchorDate: '',
      });
    }
    if (extra) Object.assign(map.get(id), extra);
  };

  (Array.isArray(catalog) ? catalog : []).forEach((p) => {
    seed(p.id, {
      productName: p.name || p.id,
      packSize: p.packSize || '',
      par: p.par !== undefined ? p.par : null,
    });
  });

  const idOf = (raw) => resolveStockProductId(raw, catalog);

  // Pass 1 — latest set_stock anchor per product (a physical count that
  // discards everything before it for that ingredient).
  (Array.isArray(inventoryLogs) ? inventoryLogs : []).forEach((r) => {
    if (r.action !== 'set_stock' || !r.productId) return;
    const id = idOf(r.productId);
    if (!id || !map.has(id)) return;
    const row = map.get(id);
    const ts = r.timeStamp || '';
    if (ts >= row._anchorTs) {
      row._anchorTs = ts;
      row._anchorDate = r.date || ts.slice(0, 10);
      row.stock = Number(r.quantity) || 0;
      if (ts) row.lastUpdated = ts;
    }
  });

  // Pass 2 — receiving after the anchor. Unknown ids are not seeded.
  (Array.isArray(receivingLogs) ? receivingLogs : []).forEach((r) => {
    if (r.action !== 'receive' || !r.productId) return;
    const id = idOf(r.productId);
    if (!id || !map.has(id)) return;
    const row = map.get(id);
    if ((r.timeStamp || '') <= row._anchorTs) return;
    const parts = String(r.packSize || '').split('/');
    row.stock += parts.length >= 3 && parseFloat(parts[0]) > 0 ? parseFloat(parts[0]) : 1;
    if (r.date && (!row.lastReceived || r.date > row.lastReceived)) row.lastReceived = r.date;
    if (r.timeStamp && r.timeStamp > (row.lastUpdated || '')) row.lastUpdated = r.timeStamp;
  });

  // Pass 3 — manual use / adjust after the anchor; par any time.
  (Array.isArray(inventoryLogs) ? inventoryLogs : []).forEach((r) => {
    const id = idOf(r.productId);
    if (!id || !map.has(id)) return;
    const row = map.get(id);
    if (r.action === 'par') {
      const v = Number(r.par);
      if (!Number.isNaN(v)) row.par = v;
      return;
    }
    if ((r.timeStamp || '') <= row._anchorTs) return;
    if (r.action === 'use') {
      row.stock -= Number(r.quantity) || 0;
      if (r.date && (!row.lastUsed || r.date > row.lastUsed)) row.lastUsed = r.date;
      if (r.timeStamp && r.timeStamp > (row.lastUpdated || '')) row.lastUpdated = r.timeStamp;
    } else if (r.action === 'adjust') {
      row.stock += Number(r.quantity) || 0;
      if (r.timeStamp && r.timeStamp > (row.lastUpdated || '')) row.lastUpdated = r.timeStamp;
    }
  });

  // Pass 4 — recipe consumption after max(anchor date, RECIPE_USAGE_SINCE).
  Object.entries(usageEntriesByProduct).forEach(([pid, entries]) => {
    if (!map.has(pid)) return;
    const row = map.get(pid);
    entries.forEach((e) => {
      // On or before the day recipe draw-down shipped: never deduct.
      if (!e.date || e.date <= since) return;
      if (row._anchorTs) {
        if (e.timeStamp) {
          if (e.timeStamp <= row._anchorTs) return;
        } else if (e.date <= row._anchorDate) {
          // Undated same-day batches stay out — we can't tell if they were
          // already in the count.
          return;
        }
      }
      row.stock -= e.units;
      if (!row.lastUsed || e.date > row.lastUsed) row.lastUsed = e.date;
      if (e.timeStamp && e.timeStamp > (row.lastUpdated || '')) row.lastUpdated = e.timeStamp;
    });
  });

  map.forEach((row) => {
    row.stock = Math.max(0, row.stock);
    delete row._anchorTs;
    delete row._anchorDate;
  });
  return map;
}

// Rows for the ingredient "Contar" save. Same set_stock shape the per-row
// editor writes. Empty inputs are left alone. Unchanged numbers are not written.
export function collectIngredientCountWrites(entries, { date, timeStamp } = {}) {
  const writes = [];
  const invalid = [];
  (Array.isArray(entries) ? entries : []).forEach((entry) => {
    const raw = String(entry.value ?? '').trim();
    if (raw === '') return;
    const qty = Number(raw);
    if (!Number.isFinite(qty) || qty < 0) {
      invalid.push(entry.productId);
      return;
    }
    const rounded = Math.round(qty * 1000) / 1000;
    const current = Number(entry.current);
    if (Number.isFinite(current) && Math.abs(current - rounded) < 0.0005) return;
    writes.push({
      action: 'set_stock',
      productId: entry.productId,
      quantity: String(rounded),
      date,
      timeStamp,
      note: 'physical count',
    });
  });
  return { writes, invalid };
}

// Calendar date at the shop (America/Denver), YYYY-MM-DD. toISOString() is
// UTC, so an evening count in Salt Lake City was landing on the next day.
// This is the date to *record* on a new count. Reading old rows is unchanged.
export function denverCalendarDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Denver',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const value = (type) => {
    const part = parts.find((p) => p.type === type);
    return part ? part.value : '';
  };
  return `${value('year')}-${value('month').padStart(2, '0')}-${value('day').padStart(2, '0')}`;
}
