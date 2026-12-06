/* eslint-disable
   no-underscore-dangle, no-empty, no-plusplus, no-continue, no-await-in-loop,
   no-restricted-syntax, max-len, no-multi-spaces, key-spacing, no-confusing-arrow,
   arrow-parens, comma-spacing, quotes, brace-style, no-use-before-define,
   no-unused-vars, no-console, prefer-const, prefer-destructuring,
   operator-linebreak, no-nested-ternary, prefer-template, no-mixed-operators,
   default-case, consistent-return, padded-blocks, semi-style, no-multi-str,
   no-template-curly-in-string, indent, camelcase, function-paren-newline,
   quote-props,
   implicit-arrow-linebreak, object-curly-newline, import/no-relative-packages
*/
// Cloudflare Worker — DPC catering checkout, Square sync, FOH cheese feed.
// Style intentionally pragmatic; algorithm clarity prioritized over Airbnb idioms.
import {
  resolveDeliveries,
  resolveProductionLogs,
  getInventoryReport,
  makeSkuMeta,
  scheduleCheese,
  scheduleDip,
  CHEESE_BATCH_SIZE,
  CHEESE_KEY,
  CHEESE_MAX_LEAD,
  DIP_CONFIG,
  isDiscontinuedDipSku,
} from '../../scripts/inventory.js';

const SQUARE_BASE = 'https://connect.squareup.com/v2';

/**
 * Convert a form date (YYYY-MM-DD) + time (H:MM AM/PM) into an RFC 3339 datetime
 * anchored to America/Denver, with the correct DST-aware offset (MST or MDT).
 * Throws on malformed input — caller should catch.
 */
function toDenverISO(dateStr, timeStr) {
  const [yy, mm, dd] = dateStr.split('-').map(Number);
  const match = timeStr.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!match) throw new Error(`Bad time: ${timeStr}`);
  let h = Number(match[1]);
  const min = Number(match[2]);
  const pm = match[3].toUpperCase() === 'PM';
  if (pm && h !== 12) h += 12;
  if (!pm && h === 12) h = 0;

  // Derive America/Denver offset for the given date via Intl (handles MST/MDT)
  const probe = new Date(Date.UTC(yy, mm - 1, dd, 12, 0, 0));
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Denver',
    timeZoneName: 'shortOffset',
  }).formatToParts(probe);
  const offPart = parts.find((p) => p.type === 'timeZoneName').value; // "GMT-6"
  const offHours = Number(offPart.match(/GMT([+-]\d+)/)[1]);
  const sign = offHours < 0 ? '-' : '+';
  const offset = `${sign}${String(Math.abs(offHours)).padStart(2, '0')}:00`;

  const pad = (n) => String(n).padStart(2, '0');
  return `${dateStr}T${pad(h)}:${pad(min)}:00${offset}`;
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...CORS_HEADERS,
    },
  });
}

// ════════════════════════════════════════════════════════════════════
// TEMP: one-off admin endpoints to backfill SCHEDULED fulfillment on
// recently-paid catering orders that were created before this fix shipped.
// REMOVE this whole block + the routing in fetch() after cleanup is done.
// ════════════════════════════════════════════════════════════════════

function checkAdminToken(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get('token');
  if (!env.ADMIN_TOKEN || token !== env.ADMIN_TOKEN) {
    return json({ error: 'Unauthorized' }, 401);
  }
  return null;
}

function parseOrderNote(note) {
  if (!note) return null;
  const out = { type: null, date: null, time: null, address: null, notes: null, iso_scheduled_at: null };
  for (const raw of note.split('\n')) {
    const line = raw.trim();
    const m = line.match(/^([^:]+):\s*(.+)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2];
    if (key === 'fulfillment') out.type = val.toLowerCase();
    else if (key === 'date/time') {
      const dm = val.match(/^(\d{4}-\d{2}-\d{2})\s+at\s+(\d{1,2}:\d{2}\s*[AP]M)$/i);
      if (dm) {
        out.date = dm[1];
        out.time = dm[2];
      }
    } else if (key === 'delivery address') out.address = val;
    else if (key === 'notes') out.notes = val;
  }
  if (out.date && out.time) {
    try {
      out.iso_scheduled_at = toDenverISO(out.date, out.time);
    } catch (_) {
      out.iso_scheduled_at = null;
    }
  }
  return out;
}

async function handleListRecentCatering(request, env) {
  const authErr = checkAdminToken(request, env);
  if (authErr) return authErr;

  const locationId = env.SQUARE_LOCATION_ID || 'LEJ3PDZ9V6NYN';
  const startAt = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();

  const url = new URL(request.url);
  const raw = url.searchParams.get('raw') === '1';

  // Paginate through orders for the last 14 days. Square caps limit at 500.
  const allOrders = [];
  let cursor;
  let pageCount = 0;
  do {
    const sqRes = await fetch(`${SQUARE_BASE}/orders/search`, {
      method: 'POST',
      headers: {
        'Square-Version': '2025-01-23',
        Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        location_ids: [locationId],
        query: {
          filter: {
            date_time_filter: { created_at: { start_at: startAt } },
            state_filter: { states: ['OPEN', 'COMPLETED', 'CANCELED'] },
          },
          sort: { sort_field: 'CREATED_AT', sort_order: 'DESC' },
        },
        limit: 500,
        cursor,
      }),
    });
    const sqData = await sqRes.json();
    if (!sqRes.ok) return json({ error: 'Square search failed', details: sqData }, 500);
    allOrders.push(...(sqData.orders || []));
    cursor = sqData.cursor;
    pageCount += 1;
    if (pageCount > 20) break; // safety: max 10k orders
  } while (cursor);

  // Catering orders come through our Payment Links → source.name = "DPC Website"
  const orders = raw
    ? allOrders
    : allOrders.filter((o) => o.source?.name === 'DPC Website');

  const summary = orders.map((o) => {
    const parsed = parseOrderNote(o.note);
    const hasScheduled = (o.fulfillments || []).some((f) =>
      f?.pickup_details?.schedule_type === 'SCHEDULED'
      || f?.delivery_details?.schedule_type === 'SCHEDULED',
    );
    return {
      order_id: o.id,
      version: o.version,
      state: o.state,
      created_at: o.created_at,
      total: o.total_money,
      source_name: o.source?.name || null,
      buyer_email: o.tenders?.[0]?.buyer_email_address || null,
      already_scheduled: hasScheduled,
      parsed,
      note: o.note || null,
      current_fulfillments: o.fulfillments || [],
    };
  });

  return json({
    count: summary.length,
    total_returned_by_square: allOrders.length,
    location_id: locationId,
    since: startAt,
    raw_mode: raw,
    orders: summary,
  });
}

async function handleFixFulfillment(request, env) {
  const authErr = checkAdminToken(request, env);
  if (authErr) return authErr;

  let body;
  try { body = await request.json(); } catch (_) { return json({ error: 'Invalid JSON' }, 400); }

  const { order_id, type, scheduled_at, name, email, phone, address } = body;
  if (!order_id) return json({ error: 'order_id required' }, 400);
  if (!type || !['pickup', 'delivery'].includes(type)) return json({ error: 'type must be pickup or delivery' }, 400);
  if (!scheduled_at) return json({ error: 'scheduled_at required (ISO 8601)' }, 400);
  if (!name || !email || !phone) return json({ error: 'name, email, phone required' }, 400);

  const phoneDigits = phone.replace(/\D/g, '');
  let e164Phone;
  if (phoneDigits.length === 10) e164Phone = `+1${phoneDigits}`;
  else if (phoneDigits.length === 11 && phoneDigits.startsWith('1')) e164Phone = `+${phoneDigits}`;
  else e164Phone = `+${phoneDigits}`;

  // Fetch current order to get the version (required for UpdateOrder)
  const fetchRes = await fetch(`${SQUARE_BASE}/orders/${order_id}`, {
    headers: {
      'Square-Version': '2025-01-23',
      Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}`,
    },
  });
  const fetchData = await fetchRes.json();
  if (!fetchRes.ok) return json({ error: 'Could not fetch order', details: fetchData }, 500);
  const currentVersion = fetchData.order?.version;
  if (currentVersion == null) return json({ error: 'Could not determine order version' }, 500);

  const recipient = {
    display_name: name,
    email_address: email,
    phone_number: e164Phone,
  };

  let fulfillments;
  if (type === 'delivery') {
    fulfillments = [
      {
        type: 'DELIVERY',
        state: 'PROPOSED',
        delivery_details: {
          schedule_type: 'SCHEDULED',
          deliver_at: scheduled_at,
          recipient: {
            ...recipient,
            ...(address ? { address: { address_line_1: address, country: 'US' } } : {}),
          },
        },
      },
    ];
  } else {
    fulfillments = [
      {
        type: 'PICKUP',
        state: 'PROPOSED',
        pickup_details: {
          schedule_type: 'SCHEDULED',
          pickup_at: scheduled_at,
          recipient,
        },
      },
    ];
  }

  const updateRes = await fetch(`${SQUARE_BASE}/orders/${order_id}`, {
    method: 'PUT',
    headers: {
      'Square-Version': '2025-01-23',
      Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      idempotency_key: crypto.randomUUID(),
      order: {
        location_id: env.SQUARE_LOCATION_ID || 'LEJ3PDZ9V6NYN',
        version: currentVersion,
        fulfillments,
      },
    }),
  });
  const updateData = await updateRes.json();
  if (!updateRes.ok) return json({ error: 'Update failed', details: updateData }, 500);

  return json({ ok: true, order_id, new_version: updateData.order?.version, fulfillments: updateData.order?.fulfillments });
}

// ════════════════════════════════════════════════════════════════════
// END TEMP admin endpoints
// ════════════════════════════════════════════════════════════════════

// ════════════════════════════════════════════════════════════════════
// SQUARE → DELIVERY PLANNER SYNC
// ────────────────────────────────────────────────────────────────────
// Pulls catering orders from Square (any with a PICKUP/DELIVERY
// fulfillment) and writes them to the delivery-planner sheet log so
// they appear in the planner UI and downstream production calendar.
//
// Two entry points share one sync function:
//   POST /admin/import-catering   — backfill / on-demand sync (token-protected)
//   POST /webhooks/square         — real-time webhook (signature-verified)
//
// Idempotent — uses `sq_<order_id>` as the deliveryId, so re-runs and
// webhook re-deliveries don't create duplicates. resolveDeliveriesFromLogs
// in the planner does last-write-wins per deliveryId.
// ════════════════════════════════════════════════════════════════════

let SHEET_LOGGER_BASE = 'https://dpc-log.drew-f39.workers.dev';
let SHEET_LOGGER_TOKEN = '';
const DELIVERY_LOG_PATH = '/dangpretz/delivery-planner';
const FOH_SALES_LOG_PATH = '/dangpretz/foh-sales';

// env.DPC_LOG_URL overrides the base (trailing slash stripped). The write
// token comes only from env.DPC_LOG_WRITE_TOKEN — never hardcode it here.
function configureSheetLogger(env) {
  if (env.DPC_LOG_URL) {
    SHEET_LOGGER_BASE = env.DPC_LOG_URL.replace(/\/$/, '');
  }
  SHEET_LOGGER_TOKEN = env.DPC_LOG_WRITE_TOKEN || '';
}

function sheetLoggerFetch(pathAndQuery, init = {}) {
  const headers = { ...(init.headers || {}) };
  if (SHEET_LOGGER_TOKEN) headers.Authorization = `Bearer ${SHEET_LOGGER_TOKEN}`;
  return fetch(`${SHEET_LOGGER_BASE}${pathAndQuery}`, { ...init, headers });
}

// Append one row to a sheet-logger log. Same convention the rest of the
// worker uses (fields as query-string params, empty POST body, server sets
// the real timeStamp). Values are stringified; objects → JSON.
async function sheetAppend(path, fields) {
  const params = new URLSearchParams();
  Object.entries(fields).forEach(([k, v]) => {
    if (v === undefined || v === null) return;
    params.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  });
  const resp = await sheetLoggerFetch(`${path}?${params.toString()}`, { method: 'POST' });
  return { ok: resp.ok, status: resp.status };
}

// Square webhook signing key: env secret first (if an operator ever sets one),
// else the copy this worker persisted to KV via /admin/setup-sales-webhook —
// which keeps webhook provisioning to a single `wrangler deploy` with no
// follow-up `wrangler secret put`.
async function resolveWebhookSigningKey(env) {
  if (env.SQUARE_WEBHOOK_SIGNATURE_KEY) return env.SQUARE_WEBHOOK_SIGNATURE_KEY;
  if (env.FOH_CAL_STATE) {
    try { return (await env.FOH_CAL_STATE.get('sq-webhook-sig-key')) || null; }
    catch (_) { return null; }
  }
  return null;
}

// Is this Square order a real catering order (vs. a retail POS sale)?
// Same test fetchSquareCateringOrders uses — lifted here so the webhook and
// the /foh-sales scan can share it.
function isCateringOrder(o) {
  if (!o) return false;
  return o.source?.name === 'DPC Website'
    || (o.line_items || []).some((li) => /^catering:/i.test(li.name || ''));
}

// Square line-item display names → canonical SKUs in skus.json.
// Keys are lowercase + trimmed. Add entries here when an unmapped name
// shows up in the import response.
const SQUARE_NAME_MAP = {
  '10oz bbk':                    '10oz bbk',
  '10oz bbk pretzel':            '10oz bbk',
  '10oz plain':                  '10oz plain',
  '10oz plain pretzel':          '10oz plain',
  '10oz spicy bee':              '10oz spicy bee',
  '10oz spicy bee pretzel':      '10oz spicy bee',
  '10oz mustache':               '10oz mustache',
  '10oz mustache pretzel':       '10oz mustache',
  '21oz mammoth':                '21oz mammoth pretzel',
  '21oz mammoth pretzel':        '21oz mammoth pretzel',
  // Left side matches Square's actual catalog item names (still "6.5oz" there
  // as of this writing); right side is our canonical SKU, renamed to 7oz.
  // Update the left side too if the Square catalog itself is ever renamed.
  '6.5oz bbk':                   '7oz bbk',
  '6.5oz bbk pretzel':           '7oz bbk',
  '6.5oz plain':                 '7oz plain',
  '6.5oz plain pretzel':         '7oz plain',
  '6.5oz spicy bee':             '7oz spicy bee',
  '6.5oz spicy bee pretzel':     '7oz spicy bee',
  // Dropped from the menu 2026-11-23. Old Square names still resolve;
  // staff tools do not schedule or offer the SKU.
  '6.5oz bootlegger':            '7oz bootlegger',
  '6.5oz bootlegger pretzel':    '7oz bootlegger',
  '6.5oz pepperoni':             '7oz pepperoni',
  '6.5oz pepperoni pretzel':     '7oz pepperoni',
  '4oz twist plain':             '4oz twist plain',
  '4oz twist bbk':               '4oz twist bbk',
  '4oz twist spicy bee':         '4oz twist spicy bee',
  '3oz cheese dip':              '3oz cheese dip',
  'cheese dip':                  '3oz cheese dip',
  'cheese dip 3oz':              '3oz cheese dip',
  'dangerous dip':               'bulk dangerous dip (25 srv)',
  'bulk dangerous dip':          'bulk dangerous dip (25 srv)',
  'plain bombs':                 'plain bombs',
  'bees bats':                   'bees bats',
  // Retail counter names (signage menu) and Christkindlmarkt booth names.
  // Booth items are the ones Square sells as "(Market)". Salty and Saint Nick
  // are the plain pretzel; FOH finishes Saint with cinnamon sugar. BBK is the
  // 7oz garlic-parm pretzel. Devil's Delight is the 7oz pepperoni pretzel
  // (batch code PDD07, "Pepperoni chico"). Dangerous Dip cups are 3oz cheese;
  // the bulk key above stays for catering lines named exactly "dangerous dip".
  'salty':                       '7oz plain',
  'salty pretzel':               '7oz plain',
  'salty pretzel (market)':      '7oz plain',
  'saint':                       '7oz plain',
  'saint pretzel':               '7oz plain',
  'saint nick':                  '7oz plain',
  'saint nick pretzel':          '7oz plain',
  'saint nick pretzel (market)': '7oz plain',
  'bbk':                         '7oz bbk',
  'bbk pretzel':                 '7oz bbk',
  'bbk pretzel (market)':        '7oz bbk',
  'spicy bee':                   '7oz spicy bee',
  'spicy bee pretzel':           '7oz spicy bee',
  "devil's delight":             '7oz pepperoni',
  "devil's delight pretzel":     '7oz pepperoni',
  'salty bombs':                 'plain bombs',
  'bootlegger':                  '7oz bootlegger',
  'dangerous dip (market)':      '3oz cheese dip',
  'sweet cream (market)':        'sweet cream dip',
  'house mustard (market)':      'house mustard dip',
  'hot ranch (market)':          'hot ranch dip',
};

const BOOTH_WASTE_RATE = 0.05;

// Canonical SKU set for fuzzy fallback matching
const CANONICAL_SKUS = [...new Set(Object.values(SQUARE_NAME_MAP))];

function normalizeSquareLookup(value) {
  return String(value || '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

// Christkindlmarkt booth items are labeled "(Market)" in Square. A CKM or
// Christkindlmarkt tag counts too. Retail counter items do not.
export function isBoothSquareName(name) {
  const n = normalizeSquareLookup(name);
  return n.includes('(market)') || n.includes('christkindl') || /\bckm\b/.test(n);
}

// Nearest whole unit. A booth day under 10 of one SKU rounds to no waste row.
export function boothWasteUnits(sold) {
  const n = Number(sold) || 0;
  if (n <= 0) return 0;
  return Math.round(n * BOOTH_WASTE_RATE);
}

export function mapSquareToCanonicalSku(name, variation) {
  if (!name) return null;
  const base = normalizeSquareLookup(name);
  const tries = [];
  if (variation) tries.push(normalizeSquareLookup(`${name} ${variation}`));
  tries.push(base);
  for (const t of tries) {
    if (SQUARE_NAME_MAP[t]) return SQUARE_NAME_MAP[t];
  }
  // Fuzzy: substring match
  for (const canonical of CANONICAL_SKUS) {
    if (base.includes(canonical.toLowerCase())) return canonical;
  }
  return null;
}

function formatSquareAddress(addr) {
  if (!addr) return '';
  const parts = [
    addr.address_line_1,
    addr.address_line_2,
    [addr.locality, addr.administrative_district_level_1].filter(Boolean).join(', '),
    addr.postal_code,
  ].filter(Boolean);
  return parts.join(', ');
}

// Sync a single Square order to the delivery planner log.
// Optional invoiceCtx lets us sync invoiced orders that have no fulfillment
// — date/recipient come from the invoice instead.
async function syncSquareOrderToDelivery(squareOrder, invoiceCtx = null) {
  const id = squareOrder.id;
  if (!id) return { skipped: 'no order id' };

  // Find the first PICKUP or DELIVERY fulfillment if any
  const ful = (squareOrder.fulfillments || []).find(
    (f) => f && (f.type === 'PICKUP' || f.type === 'DELIVERY'),
  );

  // Resolve fulfillment date — fulfillment > invoice due_date > note
  const pickupAt = ful?.pickup_details?.pickup_at;
  const deliverAt = ful?.delivery_details?.deliver_at;
  let scheduledIso = pickupAt || deliverAt || null;
  if (!scheduledIso) {
    const parsed = parseOrderNote(squareOrder.note);
    if (parsed?.iso_scheduled_at) scheduledIso = parsed.iso_scheduled_at;
  }
  if (!scheduledIso && invoiceCtx?.dueDate) {
    // Invoice due_date is a YYYY-MM-DD string — anchor to noon Mountain
    scheduledIso = `${invoiceCtx.dueDate}T12:00:00-06:00`;
  }
  if (!scheduledIso) return { orderId: id, skipped: 'no fulfillment date' };
  const date = scheduledIso.slice(0, 10);

  // Customer / contact — prefer fulfillment recipient, fall back to invoice
  const recipient =
    ful?.pickup_details?.recipient ||
    ful?.delivery_details?.recipient ||
    invoiceCtx?.recipient ||
    {};
  // Drop placeholder family names like "NA" / "N/A" / "-"
  const cleanFamily = /^(na|n\/a|-+|none)$/i.test(recipient.family_name || '') ? '' : (recipient.family_name || '');
  const personName = [recipient.given_name, cleanFamily].filter(Boolean).join(' ').trim();
  const company = recipient.company_name || invoiceCtx?.recipient?.company_name || '';
  // For B2B catering, prefer "Person · Company" or just Company if no person
  const customer =
    recipient.display_name
    || (personName && company ? `${personName} · ${company}` : (personName || company))
    || invoiceCtx?.title
    || squareOrder.customer_id
    || 'Square Order';
  const phone = recipient.phone_number || '';
  const email = recipient.email_address || '';
  // Invoice orders without fulfillment default to delivery (caterings usually deliver)
  // unless an explicit pickup signal exists in the note
  const isPickup = ful?.type === 'PICKUP' || /pickup/i.test(squareOrder.note || '');
  const inferredType = ful?.type ? ful.type : (isPickup ? 'PICKUP' : 'DELIVERY');
  const address =
    inferredType === 'DELIVERY'
      ? formatSquareAddress(recipient.address)
      : '';

  // Map line items, dropping the synthetic "Delivery Fee"
  const rawItems = squareOrder.line_items || [];
  const mappedItems = [];
  const unmappedNames = [];
  for (const li of rawItems) {
    if (li.name === 'Delivery Fee') continue;
    const sku = mapSquareToCanonicalSku(li.name, li.variation_name);
    const quantity = parseInt(li.quantity, 10) || 0;
    if (quantity <= 0) continue;
    if (sku) {
      mappedItems.push({ sku, quantity });
    } else {
      // Still include with raw name — production app's "new SKU" prompt
      // will surface it for the manager to set up
      mappedItems.push({ sku: li.name, quantity });
      unmappedNames.push(li.name);
    }
  }
  if (mappedItems.length === 0) {
    return { orderId: id, skipped: 'no line items' };
  }

  // Status mapping
  let status = 'scheduled';
  let action = 'update'; // upsert via deliveryId
  if (squareOrder.state === 'CANCELED' || ful?.state === 'CANCELED') {
    action = 'delete'; // remove from planner active set
    status = 'cancelled';
  } else if (ful?.state === 'COMPLETED') {
    status = inferredType === 'PICKUP' ? 'picked_up' : 'delivered';
  }

  // Capture description / note for the planner (invoice description often
  // has setup-time hints e.g. "320 day - Setup by 1:55")
  const orderNote = squareOrder.note || invoiceCtx?.description || '';

  // Build URL params for sheet-logger (delivery-planner appendLog format)
  const params = new URLSearchParams({
    action,
    deliveryId: `sq_${id}`,
    customer,
    date,
    type: inferredType.toLowerCase(),
    lineItems: JSON.stringify(mappedItems),
    status,
    timeStamp: new Date().toISOString(),
    _source: invoiceCtx ? 'square-invoice' : 'square',
    _squareOrderId: id,
  });
  if (phone)     params.set('contactPhone', phone);
  if (email)     params.set('contactEmail', email);
  if (address)   params.set('address', address);
  if (orderNote) params.set('notes', orderNote.slice(0, 500));

  const resp = await sheetLoggerFetch(
    `${DELIVERY_LOG_PATH}?${params.toString()}`,
    { method: 'POST' },
  );

  return {
    orderId: id,
    deliveryId: `sq_${id}`,
    customer,
    date,
    type: inferredType.toLowerCase(),
    status,
    action,
    items: mappedItems.length,
    unmappedItems: unmappedNames,
    via: invoiceCtx ? 'invoice' : 'order',
    ok: resp.ok,
    httpStatus: resp.status,
  };
}

async function fetchSquareCateringOrders(env, { sinceDays = 90 } = {}) {
  // Wider window than recent-catering — backfill needs to catch the May-15
  // pending order which could have been created weeks ago. 90 days is the
  // pragmatic ceiling (Square's filter is created_at, not fulfilled_at).
  const locationId = env.SQUARE_LOCATION_ID || 'LEJ3PDZ9V6NYN';
  const startAt = new Date(Date.now() - sinceDays * 86400e3).toISOString();
  const all = [];
  let cursor;
  let pageCount = 0;
  do {
    const sqRes = await fetch(`${SQUARE_BASE}/orders/search`, {
      method: 'POST',
      headers: {
        'Square-Version': '2025-01-23',
        Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        location_ids: [locationId],
        query: {
          filter: {
            date_time_filter: { created_at: { start_at: startAt } },
            state_filter: { states: ['OPEN', 'COMPLETED', 'CANCELED'] },
          },
          sort: { sort_field: 'CREATED_AT', sort_order: 'DESC' },
        },
        limit: 500,
        cursor,
      }),
    });
    const data = await sqRes.json();
    if (!sqRes.ok) {
      throw new Error(`Square search failed: ${JSON.stringify(data).slice(0, 300)}`);
    }
    all.push(...(data.orders || []));
    cursor = data.cursor;
    pageCount += 1;
    if (pageCount > 20) break;
  } while (cursor);

  // Strict catering filter — retail Square POS orders also set schedule_type=SCHEDULED
  // for pickup, so that signal alone is too loose. Real catering signals:
  //   1. source.name === 'DPC Website' (our catering form / payment-link flow)
  //   2. Any line item name starts with "Catering:" (your catering catalog convention)
  // AND the fulfillment date (if present) is not in the past — manager doesn't
  // want past retail-style orders polluting the planner.
  // Invoice-flow orders are handled separately by fetchSquareInvoiceOrders.
  const todayStr = new Date().toISOString().slice(0, 10);
  return all.filter((o) => {
    if (!isCateringOrder(o)) return false;
    // Skip past fulfillments
    const ful = (o.fulfillments || []).find(
      (f) => f && (f.type === 'PICKUP' || f.type === 'DELIVERY'),
    );
    const at = ful?.pickup_details?.pickup_at || ful?.delivery_details?.deliver_at;
    if (at && at.slice(0, 10) < todayStr) return false;
    return true;
  });
}

// Search Square invoices and return paired (order, invoiceCtx) for each one
// linked to a real catering order. Status filter: SENT/SCHEDULED/PARTIALLY_PAID/PAID
// — anything that's still operationally pending fulfillment.
async function fetchSquareInvoiceOrders(env, { onlyFutureDays = null } = {}) {
  const locationId = env.SQUARE_LOCATION_ID || 'LEJ3PDZ9V6NYN';
  const out = [];
  let cursor;
  let pageCount = 0;
  do {
    const r = await fetch(`${SQUARE_BASE}/invoices/search`, {
      method: 'POST',
      headers: {
        'Square-Version': '2025-01-23',
        Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: { filter: { location_ids: [locationId] } },
        limit: 100,
        cursor,
      }),
    });
    const data = await r.json();
    if (!r.ok) {
      throw new Error(`Square invoices.search failed: ${JSON.stringify(data).slice(0, 300)}`);
    }
    for (const inv of (data.invoices || [])) {
      // Skip drafts / cancelled / failed — only sync invoices that represent real bookings
      if (!['UNPAID','SCHEDULED','PARTIALLY_PAID','PAID','PAYMENT_PENDING'].includes(inv.status)) continue;
      const dueDate = inv.payment_requests?.[0]?.due_date;
      if (!dueDate) continue;
      // Skip past deliveries by default (manager only cares about upcoming)
      if (onlyFutureDays != null) {
        const today = new Date().toISOString().slice(0, 10);
        if (dueDate < today) continue;
        // Cap at N days into the future so we don't sync invoices for events 6 months out
        const cap = new Date(Date.now() + onlyFutureDays * 86400e3).toISOString().slice(0, 10);
        if (dueDate > cap) continue;
      }
      if (!inv.order_id) continue;

      // Fetch the order
      const oRes = await fetch(`${SQUARE_BASE}/orders/${inv.order_id}`, {
        headers: {
          'Square-Version': '2025-01-23',
          Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}`,
        },
      });
      const oData = await oRes.json();
      if (!oRes.ok || !oData.order) continue;

      out.push({
        order: oData.order,
        invoiceCtx: {
          invoiceId: inv.id,
          dueDate,
          recipient: inv.primary_recipient || {},
          title: inv.title || '',
          description: inv.description || '',
          status: inv.status,
        },
      });
    }
    cursor = data.cursor;
    pageCount += 1;
    if (pageCount > 10) break; // safety cap
  } while (cursor);
  return out;
}

// TEMP debug helper — fetches a Square order or invoice for inspection.
// Remove once invoice import flow is dialed in.
async function handleInspectSquare(request, env) {
  const authErr = checkAdminToken(request, env);
  if (authErr) return authErr;
  const url = new URL(request.url);
  const orderId = url.searchParams.get('order');
  const invoiceId = url.searchParams.get('invoice');
  const webhooks = url.searchParams.get('webhooks');

  if (webhooks) {
    const r = await fetch(`${SQUARE_BASE}/webhooks/subscriptions`, {
      headers: { 'Square-Version': '2025-01-23', Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}` },
    });
    return json(await r.json());
  }

  if (orderId) {
    const r = await fetch(`${SQUARE_BASE}/orders/${orderId}`, {
      headers: { 'Square-Version': '2025-01-23', Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}` },
    });
    return json(await r.json());
  }
  if (invoiceId) {
    const r = await fetch(`${SQUARE_BASE}/invoices/${invoiceId}`, {
      headers: { 'Square-Version': '2025-01-23', Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}` },
    });
    return json(await r.json());
  }
  // List recent invoices
  const r = await fetch(`${SQUARE_BASE}/invoices/search`, {
    method: 'POST',
    headers: {
      'Square-Version': '2025-01-23',
      Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      query: { filter: { location_ids: [env.SQUARE_LOCATION_ID || 'LEJ3PDZ9V6NYN'] } },
      limit: 50,
    }),
  });
  return json(await r.json());
}

// Clean up planner entries from past too-loose syncs. Walks the delivery log,
// finds all sq_* entries, appends a `delete` action for each. Run once after
// fixing the filter; subsequent imports will only re-add true catering orders.
async function handleCleanupSquare(request, env) {
  const authErr = checkAdminToken(request, env);
  if (authErr) return authErr;

  // Pull all delivery log entries
  const logRes = await sheetLoggerFetch(DELIVERY_LOG_PATH);
  if (!logRes.ok) {
    return json({ error: 'failed to fetch delivery log' }, 502);
  }
  const logs = await logRes.json();

  // Resolve to current state, find sq_* entries that are still active
  const byId = {};
  for (const row of logs || []) {
    const id = row.deliveryId;
    if (!id || !id.startsWith('sq_')) continue;
    const action = row.action;
    if (action === 'delete') { delete byId[id]; continue; }
    byId[id] = row;
  }

  const toDelete = Object.keys(byId);
  const results = [];
  for (const deliveryId of toDelete) {
    const params = new URLSearchParams({
      action: 'delete',
      deliveryId,
      timeStamp: new Date().toISOString(),
      _source: 'square-cleanup',
    });
    try {
      const r = await sheetLoggerFetch(
        `${DELIVERY_LOG_PATH}?${params.toString()}`,
        { method: 'POST' },
      );
      results.push({ deliveryId, ok: r.ok, status: r.status });
    } catch (err) {
      results.push({ deliveryId, error: err.message });
    }
  }

  return json({
    cleaned: toDelete.length,
    results,
  });
}

// Core catering→planner import. Shared by the admin endpoint and the nightly
// cron. Returns the summary object (no Response).
async function importCateringOrders(env, { sinceDays = 90, futureDays = 60 } = {}) {
  // Two paths in parallel: catering-form orders + invoiced orders
  let orders = [];
  let invoiceItems = [];
  const errors = [];
  try {
    orders = await fetchSquareCateringOrders(env, { sinceDays });
  } catch (err) {
    errors.push(`orders: ${err.message}`);
  }
  try {
    invoiceItems = await fetchSquareInvoiceOrders(env, { onlyFutureDays: futureDays });
  } catch (err) {
    errors.push(`invoices: ${err.message}`);
  }

  const results = [];
  // Track which order IDs we've already synced (avoid double-sync if the same
  // order appears in both paths). Invoices first — they carry the date for
  // catering orders that have no fulfillment object.
  const seen = new Set();

  for (const { order, invoiceCtx } of invoiceItems) {
    if (seen.has(order.id)) continue;
    seen.add(order.id);
    try {
      const r = await syncSquareOrderToDelivery(order, invoiceCtx);
      results.push(r);
    } catch (err) {
      results.push({ orderId: order.id, error: err.message });
    }
  }
  for (const o of orders) {
    if (seen.has(o.id)) continue;
    seen.add(o.id);
    try {
      const r = await syncSquareOrderToDelivery(o);
      results.push(r);
    } catch (err) {
      results.push({ orderId: o.id, error: err.message });
    }
  }

  const synced  = results.filter((r) => r.ok).length;
  const skipped = results.filter((r) => r.skipped).length;
  const failed  = results.filter((r) => r.error || r.ok === false).length;
  const allUnmapped = [...new Set(results.flatMap((r) => r.unmappedItems || []))];

  return {
    sinceDays,
    futureDays,
    fetched: { orders: orders.length, invoices: invoiceItems.length },
    synced,
    skipped,
    failed,
    errors,
    unmappedNames: allUnmapped,
    results,
  };
}

async function handleImportCatering(request, env) {
  const authErr = checkAdminToken(request, env);
  if (authErr) return authErr;
  const url = new URL(request.url);
  const sinceDays  = Math.max(1, Math.min(365, parseInt(url.searchParams.get('days'), 10) || 90));
  const futureDays = Math.max(1, Math.min(365, parseInt(url.searchParams.get('futureDays'), 10) || 60));
  return json(await importCateringOrders(env, { sinceDays, futureDays }));
}

// Square events the webhook needs: order.* keeps the /foh-sales feed fresh and
// catches catering orders in real time; invoice.* covers invoiced caterings.
const SALES_WEBHOOK_EVENTS = [
  'order.created',
  'order.updated',
  'order.fulfillment.updated',
  'invoice.created',
  'invoice.updated',
  'invoice.payment_made',
];

// One-time (idempotent) setup: point a Square webhook subscription at
// …/webhooks/square with the events above, then persist its signing key to KV
// so verifySquareSignature can read it without a wrangler secret. Safe to
// re-run — it reuses an existing subscription and just refreshes the key.
async function handleSetupSalesWebhook(request, env) {
  const authErr = checkAdminToken(request, env);
  if (authErr) return authErr;
  if (!env.FOH_CAL_STATE) return json({ error: 'FOH_CAL_STATE KV not bound' }, 500);

  const notificationUrl = `${new URL(request.url).origin}/webhooks/square`;
  const sqHeaders = {
    'Square-Version': '2025-01-23',
    Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}`,
    'Content-Type': 'application/json',
  };

  // Find an existing subscription pointed at this worker
  const listRes = await fetch(`${SQUARE_BASE}/webhooks/subscriptions`, { headers: sqHeaders });
  const listData = await listRes.json();
  if (!listRes.ok) return json({ error: 'list failed', raw: listData }, 502);
  const existing = (listData.subscriptions || []).find(
    (s) => (s.notification_url || '').replace(/\/$/, '') === notificationUrl,
  );

  let subscriptionId;
  let signatureKey = null;
  let mode;

  if (existing) {
    subscriptionId = existing.id;
    mode = 'updated';
    // Ensure enabled + our event set + correct URL
    await fetch(`${SQUARE_BASE}/webhooks/subscriptions/${subscriptionId}`, {
      method: 'PUT',
      headers: sqHeaders,
      body: JSON.stringify({
        subscription: { enabled: true, event_types: SALES_WEBHOOK_EVENTS, notification_url: notificationUrl },
      }),
    });
    // Rotate to obtain a signature key we can store
    const keyRes = await fetch(`${SQUARE_BASE}/webhooks/subscriptions/${subscriptionId}/signature-key`, {
      method: 'POST',
      headers: sqHeaders,
      body: JSON.stringify({ idempotency_key: crypto.randomUUID() }),
    });
    const keyData = await keyRes.json();
    signatureKey = keyData?.signature_key || null;
  } else {
    mode = 'created';
    const createRes = await fetch(`${SQUARE_BASE}/webhooks/subscriptions`, {
      method: 'POST',
      headers: sqHeaders,
      body: JSON.stringify({
        idempotency_key: crypto.randomUUID(),
        subscription: {
          name: 'DPC FOH sales + catering sync',
          event_types: SALES_WEBHOOK_EVENTS,
          notification_url: notificationUrl,
          api_version: '2025-01-23',
          enabled: true,
        },
      }),
    });
    const createData = await createRes.json();
    if (!createRes.ok) return json({ error: 'create failed', raw: createData }, 502);
    subscriptionId = createData?.subscription?.id;
    signatureKey = createData?.subscription?.signature_key || null;
  }

  if (!signatureKey) {
    return json({ ok: false, mode, subscriptionId, error: 'no signature_key returned by Square' }, 502);
  }
  await env.FOH_CAL_STATE.put('sq-webhook-sig-key', signatureKey);

  return json({
    ok: true,
    mode,
    subscriptionId,
    notificationUrl,
    events: SALES_WEBHOOK_EVENTS,
    signatureKeyStored: true,
  });
}

// Nightly reconciliation: snapshot yesterday's FOH sales to /dangpretz/foh-sales
// (full totals) + a retail-only `foh_sale` row to /dangpretz/production (drives
// dough / completed-dip drawdown), then run the catering catch-up. Idempotent
// via a KV guard keyed on the sales date.
async function runNightlySync(env) {
  const out = { ok: true, steps: {} };

  // Yesterday, Mountain time
  const y = new Date(`${todayMountain()}T12:00:00-06:00`);
  y.setUTCDate(y.getUTCDate() - 1);
  const date = y.toLocaleDateString('en-CA', { timeZone: 'America/Denver' });

  try {
    const guardKey = `sq-foh-sync:${date}`;
    const already = env.FOH_CAL_STATE ? await env.FOH_CAL_STATE.get(guardKey) : null;
    if (already) {
      out.steps.sales = { skipped: 'already synced', date };
    } else {
      const sales = await fetchSquareFohSales(env, 2);
      const planned = planNightlySalesRows({
        date,
        tally: sales,
        ordersScanned: sales.ordersScanned,
      });
      for (const entry of planned.rows) {
        const path = entry.log === 'production' ? PRODUCTION_LOG_PATH : FOH_SALES_LOG_PATH;
        await sheetAppend(path, entry.row);
      }
      if (env.FOH_CAL_STATE) {
        await env.FOH_CAL_STATE.put(guardKey, new Date().toISOString(), { expirationTtl: 60 * 60 * 24 * 30 });
      }
      out.steps.sales = {
        date,
        skusAll: Object.keys(sales.byDate[date] || {}).length,
        skusRetail: planned.retailCount,
        orders: sales.ordersScanned,
        dayOrders: planned.dayOrders,
        wasteSkus: planned.wasteCount,
        alert: planned.alert,
      };
    }
  } catch (err) {
    out.ok = false;
    out.steps.sales = { error: err.message };
  }

  try {
    out.steps.catering = await importCateringOrders(env, { sinceDays: 7, futureDays: 60 });
  } catch (err) {
    out.ok = false;
    out.steps.catering = { error: err.message };
  }

  return out;
}

// ─── Webhook signature verification ───────────────────────────────
// Square signs each webhook payload with HMAC-SHA256 of (request URL + raw body),
// using the subscription's signature key. Returns the body string on success
// (caller re-uses it for parsing) or false on mismatch.
async function verifySquareSignature(request, signatureKey) {
  const sigHeader = request.headers.get('x-square-hmacsha256-signature');
  if (!sigHeader || !signatureKey) return false;
  const body = await request.text();
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(signatureKey),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, enc.encode(request.url + body));
  const expected = btoa(String.fromCharCode(...new Uint8Array(sig)));
  return expected === sigHeader ? body : false;
}

async function handleSquareWebhook(request, env) {
  const signingKey = await resolveWebhookSigningKey(env);
  if (!signingKey) {
    console.warn('[webhook] FAIL: no signing key (env secret or KV sq-webhook-sig-key) — run POST /admin/setup-sales-webhook');
    return json({ error: 'webhook key not configured' }, 503);
  }
  const body = await verifySquareSignature(request, signingKey);
  if (!body) {
    // Persistent bad-signature usually means Square rotated the subscription's
    // signing key without the stored copy being updated. Re-run
    // POST /admin/setup-sales-webhook (or /admin/rotate-webhook-key) to refresh
    // the KV copy.
    console.warn('[webhook] FAIL: bad signature — stored key may not match Square subscription key');
    return json({ error: 'bad signature' }, 401);
  }

  let payload;
  try { payload = JSON.parse(body); } catch (_) { return json({ error: 'bad json' }, 400); }

  // Idempotency: Square retries webhooks for up to 24h on non-2xx responses
  // AND occasionally double-fires for transient reasons. Dedupe by event_id
  // in KV so the same event doesn't sync (and overwrite manager edits) twice.
  // 7-day TTL covers the full retry window with margin.
  const eventId = payload.event_id || payload.id;
  if (eventId && env.FOH_CAL_STATE) {
    const stateKey = `sq-webhook:${eventId}`;
    try {
      const seen = await env.FOH_CAL_STATE.get(stateKey);
      if (seen) {
        return json({ ok: true, skipped: 'duplicate event', event_id: eventId, first_seen: seen });
      }
      // Fire-and-forget write so the response isn't blocked. Worst case (race
      // where two retries arrive simultaneously) both process, but that's no
      // worse than current behavior — KV is eventually consistent.
      env.FOH_CAL_STATE
        .put(stateKey, new Date().toISOString(), { expirationTtl: 60 * 60 * 24 * 7 })
        .catch((err) => console.warn('webhook dedupe KV put failed:', err.message));
    } catch (err) {
      // KV read fail — fall through to sync (eventual consistency safety net)
      console.warn('webhook dedupe KV get failed:', err.message);
    }
  }

  // Resolve order ID from event payload (varies by event type)
  const orderId =
    payload.data?.object?.order?.id              // order.* events
    || payload.data?.object?.invoice?.order_id   // invoice.* events
    || null;

  if (!orderId) {
    // Acknowledge so Square doesn't retry — nothing to do
    return json({ ok: true, skipped: 'no order id in payload', event_type: payload.type });
  }

  // Fetch fresh order state — webhook payloads are sometimes partial
  const sqRes = await fetch(`${SQUARE_BASE}/orders/${orderId}`, {
    headers: {
      'Square-Version': '2025-01-23',
      Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}`,
    },
  });
  const sqData = await sqRes.json();
  if (!sqRes.ok) {
    // eslint-disable-next-line no-console -- worker diagnostics
    console.error('Webhook order fetch failed:', orderId, sqData);
    // Return 200 anyway — Square retries non-2xx for 24h, we don't want a storm.
    // Manual sync button is the recovery path.
    return json({ ok: true, error: 'order fetch failed', orderId });
  }

  const order = sqData.order || sqData;

  // Only catering orders belong in the Delivery Planner. The subscription is
  // signed up for order.* events broadly (also feeding /foh-sales freshness),
  // so retail POS sales reach here too — drop them.
  if (!isCateringOrder(order)) {
    return json({ ok: true, eventType: payload.type, skipped: 'not catering', orderId });
  }

  let result;
  try {
    result = await syncSquareOrderToDelivery(order);
  } catch (err) {
    // eslint-disable-next-line no-console -- worker diagnostics
    console.error('Webhook sync failed:', orderId, err);
    return json({ ok: true, error: err.message, orderId });
  }
  // One log line per order-relevant sync. Lets future diagnosis see what
  // events landed and what they synced without flooding for the 200+
  // event types the subscription is signed up for.
  console.log('[webhook] synced', payload.type, JSON.stringify({ orderId, ...result }));

  return json({ ok: true, eventType: payload.type, ...result });
}

function cleanLeadSource(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, 500);
}

async function sendOrderAlert({
  customer,
  fulfillment,
  itemSummary,
  orderId,
  leadSource,
}) {
  const formData = new FormData();
  formData.append('_subject', `New Catering Order — ${customer.name}`);
  formData.append('Customer', customer.name);
  formData.append('Email', customer.email);
  formData.append('Phone', customer.phone);
  formData.append('Items', itemSummary);
  formData.append('Fulfillment', fulfillment.type.toUpperCase());
  formData.append('Date/Time', `${fulfillment.date} at ${fulfillment.time}`);
  if (fulfillment.type === 'delivery' && fulfillment.address) {
    formData.append('Delivery Address', fulfillment.address);
  }
  if (customer.business) formData.append('Business', customer.business);
  if (customer.headcount) formData.append('Headcount', customer.headcount);
  if (customer.notes) {
    formData.append('Notes', customer.notes);
  }
  const source = cleanLeadSource(leadSource);
  if (source) formData.append('Lead source', source);
  formData.append('Order ID', orderId);
  formData.append('_template', 'table');
  formData.append('_captcha', 'false');
  // info@ is the already-activated FormSubmit inbox.

  const res = await fetch('https://formsubmit.co/ajax/info@dangerouspretzel.com', {
    method: 'POST',
    headers: { Accept: 'application/json' },
    body: formData,
  });
  if (!res.ok) {
    throw new Error(`Lead email failed (${res.status})`);
  }
}

// ─── FOH cheese-dip consumption + iCalendar feed ─────────────────────────

const PRODUCTION_LOG_PATH = '/dangpretz/production';

/**
 * Pull last N days of Square orders and count cheese-dip consumption.
 * Counts:
 *   1. Direct line items whose name matches "3oz cheese dip" or generic
 *      "cheese dip" → quantity units.
 *   2. Modifiers on other items whose name contains "cheese dip" → 1 each.
 * Returns { daysSampled, cheeseDipUnits, dailyAvg, modifierNamesSeen }.
 */
async function fetchSquareCheeseConsumption(env, daysSampled = 28, debug = false) {
  const locationId = env.SQUARE_LOCATION_ID || 'LEJ3PDZ9V6NYN';
  const startAt = new Date(Date.now() - daysSampled * 86400e3).toISOString();
  const orders = [];
  let cursor;
  let pageCount = 0;
  do {
    const res = await fetch(`${SQUARE_BASE}/orders/search`, {
      method: 'POST',
      headers: {
        'Square-Version': '2025-01-23',
        Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        location_ids: [locationId],
        query: {
          filter: {
            date_time_filter: { created_at: { start_at: startAt } },
            state_filter: { states: ['OPEN', 'COMPLETED'] }, // skip CANCELED — wasn't consumed
          },
          sort: { sort_field: 'CREATED_AT', sort_order: 'DESC' },
        },
        limit: 500,
        cursor,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`Square search failed: ${JSON.stringify(data).slice(0, 300)}`);
    orders.push(...(data.orders || []));
    cursor = data.cursor;
    pageCount += 1;
    if (pageCount > 20) break;
  } while (cursor);

  // Cheese dip is sold under the brand name "Dangerous Dip" (the cheese-
  // sauce variant). Match the standalone line item, the catering variant,
  // and the modifier-on-pretzel pattern. Other dip flavors (Sweet Cream,
  // Honey Mustard, etc.) are different products and explicitly NOT cheese
  // dip. (Catering box descriptions also list dip counts, but parsing
  // those is v2 work.)
  const dangerousDipRe = /^(dangerous\s*dip)(\s*-\s*catering)?$/i;
  let units = 0;
  const directNamesSeen = new Set();
  const modifierNamesSeen = new Set();
  const sampleAllLineItemNames = new Set();
  const sampleAllModifierNames = new Set();
  orders.forEach((o) => {
    (o.line_items || []).forEach((li) => {
      const name = (li.name || '').trim();
      const qty = parseInt(li.quantity, 10) || 0;
      sampleAllLineItemNames.add(name);
      // Direct line item match.
      if (dangerousDipRe.test(name) && qty > 0) {
        directNamesSeen.add(name);
        units += qty;
      }
      // Modifier match — each modifier instance = parent qty cheese dips.
      (li.modifiers || []).forEach((mod) => {
        const mname = (mod.name || '').trim();
        sampleAllModifierNames.add(mname);
        if (dangerousDipRe.test(mname)) {
          modifierNamesSeen.add(mname);
          units += qty;
        }
      });
    });
  });

  const dailyAvg = daysSampled > 0 ? units / daysSampled : 0;
  const result = {
    daysSampled,
    cheeseDipUnits: units,
    dailyAvg: Math.round(dailyAvg * 10) / 10, // 1 decimal
    directNamesSeen: [...directNamesSeen],
    modifierNamesSeen: [...modifierNamesSeen],
    ordersScanned: orders.length,
  };
  if (debug) {
    result.sampleLineItemNames = [...sampleAllLineItemNames].slice(0, 50);
    result.sampleModifierNames = [...sampleAllModifierNames].slice(0, 50);
  }
  return result;
}

async function handleCheeseConsumption(request, env) {
  const url = new URL(request.url);
  const days = Math.max(1, Math.min(90, parseInt(url.searchParams.get('days'), 10) || 28));
  const debug = url.searchParams.get('debug') === '1';
  const result = await fetchSquareCheeseConsumption(env, days, debug);
  return new Response(JSON.stringify(result), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      ...CORS_HEADERS,
      'Cache-Control': 'public, max-age=3600', // 1 hour cache (also enforced upstream by myecalendar)
    },
  });
}

/**
 * Single Square scan that counts ALL configured dips (cheese + 4 retail dips)
 * in one pagination loop. Cheaper than 5 separate /cheese-consumption-style
 * fetches. Per-dip match patterns come from DIP_CONFIG.squareNames +
 * .squareModifiers — keep those in sync as the Square catalog evolves.
 *
 * Returns { daysSampled, dips: { [dipSku]: { unitsSold, dailyAvg, namesSeen, modifiersSeen } } }.
 */
async function fetchSquareDipConsumption(env, daysSampled = 28) {
  const locationId = env.SQUARE_LOCATION_ID || 'LEJ3PDZ9V6NYN';
  const startAt = new Date(Date.now() - daysSampled * 86400e3).toISOString();
  const orders = [];
  let cursor;
  let pageCount = 0;
  do {
    const res = await fetch(`${SQUARE_BASE}/orders/search`, {
      method: 'POST',
      headers: {
        'Square-Version': '2025-01-23',
        Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        location_ids: [locationId],
        query: {
          filter: {
            date_time_filter: { created_at: { start_at: startAt } },
            state_filter: { states: ['OPEN', 'COMPLETED'] }, // skip CANCELED — wasn't consumed
          },
          sort: { sort_field: 'CREATED_AT', sort_order: 'DESC' },
        },
        limit: 500,
        cursor,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`Square search failed: ${JSON.stringify(data).slice(0, 300)}`);
    orders.push(...(data.orders || []));
    cursor = data.cursor;
    pageCount += 1;
    if (pageCount > 20) break;
  } while (cursor);

  // Build per-dip accumulators from DIP_CONFIG
  const dips = {};
  Object.keys(DIP_CONFIG).forEach((sku) => {
    dips[sku] = {
      units: 0,
      namesSeen: new Set(),
      modifiersSeen: new Set(),
    };
  });

  // Pre-build flat matcher lists keyed by SKU so the inner loop is one
  // pass through DIP_CONFIG entries (5 today) rather than nested
  // some()-over-regex inside the per-line-item loop. At realistic
  // future scale (~50K Square orders × 5 line items × 10 dips), the
  // original O(orders × items × dips × regex) gets noticeable; this
  // collapses the inner dimension to a single check per dip-regex pair.
  const dipMatchers = Object.entries(DIP_CONFIG).map(([sku, cfg]) => ({
    sku,
    nameRes: cfg.squareNames,
    modRes: cfg.squareModifiers,
  }));

  orders.forEach((o) => {
    (o.line_items || []).forEach((li) => {
      const name = (li.name || '').trim();
      const qty = parseInt(li.quantity, 10) || 0;
      if (qty <= 0) return;
      // Direct line-item match per dip — early-exit each test once a name
      // matches, since a single line item is one product (no double-count).
      for (const { sku, nameRes } of dipMatchers) {
        let matched = false;
        for (const re of nameRes) {
          if (re.test(name)) { matched = true; break; }
        }
        if (matched) {
          dips[sku].namesSeen.add(name);
          dips[sku].units += qty;
        }
      }
      // Modifier match — each modifier instance = parent qty units of that dip
      (li.modifiers || []).forEach((mod) => {
        const mname = (mod.name || '').trim();
        for (const { sku, modRes } of dipMatchers) {
          let matched = false;
          for (const re of modRes) {
            if (re.test(mname)) { matched = true; break; }
          }
          if (matched) {
            dips[sku].modifiersSeen.add(mname);
            dips[sku].units += qty;
          }
        }
      });
    });
  });

  const out = { daysSampled, ordersScanned: orders.length, dips: {} };
  Object.entries(dips).forEach(([sku, agg]) => {
    out.dips[sku] = {
      unitsSold: agg.units,
      dailyAvg: daysSampled > 0 ? Math.round((agg.units / daysSampled) * 10) / 10 : 0,
      namesSeen: [...agg.namesSeen],
      modifiersSeen: [...agg.modifiersSeen],
    };
  });
  return out;
}

async function handleDipConsumption(request, env) {
  const url = new URL(request.url);
  const days = Math.max(1, Math.min(90, parseInt(url.searchParams.get('days'), 10) || 28));
  const result = await fetchSquareDipConsumption(env, days);
  return new Response(JSON.stringify(result), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      ...CORS_HEADERS,
      'Cache-Control': 'public, max-age=3600',
    },
  });
}

// ─── FOH sales feed (pretzels + dips sold through Square) ────────────────

// 'YYYY-MM-DD' for an ISO timestamp in the shop's timezone (matches
// todayMountain / the production app's day boundaries).
function mountainDate(iso) {
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
}

/**
 * One Square scan → per-day, per-SKU units sold for every pretzel + dip SKU.
 * Pretzels matched via mapSquareToCanonicalSku (same mapping the catering
 * import uses); dips via the DIP_CONFIG squareNames/squareModifiers regexes
 * (same matcher /dip-consumption uses — DIP_CONFIG wins, so "Dangerous Dip"
 * is the retail 3oz cheese cup, not the bulk SKU).
 *
 * Returns { daysSampled, ordersScanned, byDate, cateringByDate, boothByDate,
 *           unmappedByDate, ordersByDate, totals, unmappedNames }.
 * by*Date is { 'YYYY-MM-DD': { sku: units } }. cateringByDate is the subset
 * from catering orders, so retail = all − catering. boothByDate is the
 * non-catering Christkindlmarkt "(Market)" subset, used for the 5% waste row.
 */
async function fetchSquareFohSales(env, daysSampled = 28) {
  const locationId = env.SQUARE_LOCATION_ID || 'LEJ3PDZ9V6NYN';
  const startAt = new Date(Date.now() - daysSampled * 86400e3).toISOString();
  const orders = [];
  let cursor;
  let pageCount = 0;
  do {
    const res = await fetch(`${SQUARE_BASE}/orders/search`, {
      method: 'POST',
      headers: {
        'Square-Version': '2025-01-23',
        Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        location_ids: [locationId],
        query: {
          filter: {
            date_time_filter: { created_at: { start_at: startAt } },
            state_filter: { states: ['OPEN', 'COMPLETED'] }, // skip CANCELED
          },
          sort: { sort_field: 'CREATED_AT', sort_order: 'DESC' },
        },
        limit: 500,
        cursor,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`Square search failed: ${JSON.stringify(data).slice(0, 300)}`);
    orders.push(...(data.orders || []));
    cursor = data.cursor;
    pageCount += 1;
    if (pageCount > 20) break;
  } while (cursor);

  const tally = tallySquareFohOrders(orders);
  return {
    daysSampled,
    ordersScanned: orders.length,
    ...tally,
  };
}

// Pure tally so the nightly rows can be tested without calling Square.
export function tallySquareFohOrders(orders) {
  const dipMatchers = Object.entries(DIP_CONFIG).map(([sku, cfg]) => ({
    sku,
    nameRes: cfg.squareNames || [],
    modRes: cfg.squareModifiers || [],
  }));

  const byDate = {};
  const cateringByDate = {};
  const boothByDate = {};
  const unmappedByDate = {};
  const ordersByDate = {};
  const totals = {};
  const unmapped = new Set();

  const add = (bucket, date, sku, n) => {
    if (!bucket[date]) bucket[date] = {};
    bucket[date][sku] = (bucket[date][sku] || 0) + n;
  };

  (orders || []).forEach((o) => {
    const date = mountainDate(o.created_at || o.closed_at || new Date().toISOString());
    ordersByDate[date] = (ordersByDate[date] || 0) + 1;
    const catering = isCateringOrder(o);
    (o.line_items || []).forEach((li) => {
      const name = (li.name || '').trim();
      if (!name || name === 'Delivery Fee') return;
      const qty = parseInt(li.quantity, 10) || 0;
      if (qty <= 0) return;
      const booth = isBoothSquareName(name);

      // Dip line item? DIP_CONFIG wins over the name map, so a retail
      // "Dangerous Dip" is the 3oz cup rather than the bulk catering SKU.
      let matchedSku = null;
      for (const { sku, nameRes } of dipMatchers) {
        if (nameRes.some((re) => re.test(name))) { matchedSku = sku; break; }
      }
      if (!matchedSku) {
        const canon = mapSquareToCanonicalSku(name, li.variation_name);
        if (canon) matchedSku = canon;
      }
      if (matchedSku) {
        add(byDate, date, matchedSku, qty);
        totals[matchedSku] = (totals[matchedSku] || 0) + qty;
        if (catering) add(cateringByDate, date, matchedSku, qty);
        else if (booth) add(boothByDate, date, matchedSku, qty);
      } else {
        unmapped.add(name);
        if (!unmappedByDate[date]) unmappedByDate[date] = {};
        unmappedByDate[date][name] = (unmappedByDate[date][name] || 0) + qty;
      }

      // Dip-as-modifier (e.g. a pretzel ordered "with Dangerous Dip") — each
      // modifier instance = parent qty units of that dip. A modifier on a
      // booth pretzel counts toward booth waste.
      (li.modifiers || []).forEach((mod) => {
        const mname = (mod.name || '').trim();
        for (const { sku, modRes } of dipMatchers) {
          if (modRes.some((re) => re.test(mname))) {
            add(byDate, date, sku, qty);
            totals[sku] = (totals[sku] || 0) + qty;
            if (catering) add(cateringByDate, date, sku, qty);
            else if (booth || isBoothSquareName(mname)) add(boothByDate, date, sku, qty);
            break;
          }
        }
      });
    });
  });

  return {
    byDate,
    cateringByDate,
    boothByDate,
    unmappedByDate,
    ordersByDate,
    totals,
    unmappedNames: [...unmapped].sort(),
  };
}

async function handleFohSales(request, env) {
  const url = new URL(request.url);
  const days = Math.max(1, Math.min(90, parseInt(url.searchParams.get('days'), 10) || 28));
  const result = await fetchSquareFohSales(env, days);
  return new Response(JSON.stringify(result), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      ...CORS_HEADERS,
      'Cache-Control': 'public, max-age=900',
    },
  });
}

// Subtract map b from map a ({sku:units}), flooring at 0, dropping zeros.
function subtractSkuMap(a = {}, b = {}) {
  const out = {};
  Object.entries(a).forEach(([sku, n]) => {
    const v = n - (b[sku] || 0);
    if (v > 0) out[sku] = v;
  });
  return out;
}

// Rows the nightly sync appends for one Mountain date.
// `orders` on sales_day stays the scan-window count. `dayOrders` is that
// date only, which is what the alert threshold uses. Unmapped names are
// kept on the sales_day row. Booth waste is its own production row and is
// not added into foh_sale. Resend in this worker only sends calendar
// invites, so a mapping alert is the log row and not an email.
export function planNightlySalesRows({ date, tally, ordersScanned = 0 }) {
  const all = (tally && tally.byDate && tally.byDate[date]) || {};
  const catering = (tally && tally.cateringByDate && tally.cateringByDate[date]) || {};
  const booth = (tally && tally.boothByDate && tally.boothByDate[date]) || {};
  const unmapped = (tally && tally.unmappedByDate && tally.unmappedByDate[date]) || {};
  const dayOrders = (tally && tally.ordersByDate && tally.ordersByDate[date]) || 0;
  const retail = subtractSkuMap(all, catering);
  const mappedUnits = Object.values(all).reduce((sum, n) => sum + n, 0);

  const salesDay = {
    action: 'sales_day',
    date,
    totals: all,
    orders: ordersScanned,
    dayOrders,
  };
  if (Object.keys(unmapped).length) salesDay.unmapped = unmapped;

  const rows = [{ log: 'foh-sales', row: salesDay }];
  const completions = Object.entries(retail).map(([sku, units]) => ({ sku, units }));
  if (completions.length) {
    rows.push({
      log: 'production',
      row: { action: 'foh_sale', date, completions },
    });
  }

  const wasteCompletions = Object.entries(booth)
    .map(([sku, units]) => ({ sku, units: boothWasteUnits(units) }))
    .filter((c) => c.units > 0);
  if (wasteCompletions.length) {
    rows.push({
      log: 'production',
      row: {
        action: 'waste',
        date,
        source: 'booth',
        completions: wasteCompletions,
      },
    });
  }

  const alert = dayOrders > 50 && mappedUnits === 0;
  if (alert) {
    rows.push({
      log: 'production',
      row: {
        action: 'foh_sale_alert',
        date,
        orders: dayOrders,
        mappedUnits: 0,
      },
    });
  }

  return {
    rows,
    dayOrders,
    mappedUnits,
    alert,
    retailCount: completions.length,
    wasteCount: wasteCompletions.length,
  };
}

// ─── iCalendar feed for FOH ──────────────────────────────────────────────

// Today as 'YYYY-MM-DD' in Mountain TZ (matches the production app).
function todayMountain() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
}

// Format a Date as iCal UTC timestamp (YYYYMMDDTHHMMSSZ) or all-day date (YYYYMMDD).
function icsDateUTC(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return d.getUTCFullYear()
    + pad(d.getUTCMonth() + 1)
    + pad(d.getUTCDate())
    + 'T'
    + pad(d.getUTCHours())
    + pad(d.getUTCMinutes())
    + pad(d.getUTCSeconds())
    + 'Z';
}
function icsDateAllDay(yyyymmdd) {
  return yyyymmdd.replace(/-/g, '');
}
// RFC 5545 line folding: split lines to 75 octets, continuation prefixed by space.
function icsFold(line) {
  const out = [];
  let s = line;
  while (s.length > 75) {
    out.push(s.slice(0, 75));
    s = ' ' + s.slice(75);
  }
  out.push(s);
  return out.join('\r\n');
}
// Escape iCal text fields (commas, semicolons, newlines).
function icsEscape(s) {
  return String(s ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function isCateringDelivery(d) {
  if (!d) return false;
  if (d._source === 'square-invoice') return true;
  if ((d.deliveryId || '').startsWith('sq_')) {
    let items = [];
    try { items = JSON.parse(d.lineItems || '[]'); } catch {}
    if (items.some((li) => /^catering:/i.test(li.name || li.sku || ''))) return true;
  }
  return false;
}

function buildCheeseEvent({ batch, dtstamp }) {
  const uid = `cheese-batch-${batch.date}@dangpretz`;
  const lines = [
    'BEGIN:VEVENT',
    icsFold(`UID:${uid}`),
    `DTSTAMP:${dtstamp}`,
    `DTSTART;VALUE=DATE:${icsDateAllDay(batch.date)}`,
    `DTEND;VALUE=DATE:${icsDateAllDay(addOneDay(batch.date))}`,
    icsFold(`SUMMARY:${icsEscape(`🧀 Make 1 batch cheese dip${batch.overdue ? ' (overdue!)' : ''}`)}`),
  ];
  const coversList = batch.covers
    .map((c) => `${c.customer} (${c.qty} for ${c.deliveryDate})`)
    .join('; ');
  const fohLine = batch.foh > 0 ? ` FOH walk-in covered: ~${Math.round(batch.foh * (CHEESE_MAX_LEAD - 1))} dips.` : '';
  const desc = `Covers: ${coversList || 'FOH walk-in only'}.${fohLine} ~${CHEESE_BATCH_SIZE} dips/batch. Use within ${CHEESE_MAX_LEAD} days.`;
  lines.push(icsFold(`DESCRIPTION:${icsEscape(desc)}`));
  lines.push(icsFold('URL:https://drewfeller.com/static/production/'));
  lines.push('END:VEVENT');
  return lines.join('\r\n');
}

// Read the UID set we emitted last time from KV. Used to diff against the
// current live set so future-date batches that no longer apply get an
// explicit STATUS:CANCELLED tombstone (the "I added inventory, why is the
// batch still on the calendar" symptom). Returns an empty Set if KV isn't
// bound or the key doesn't exist (first run / TTL expired).
async function kvGetUidSet(env) {
  if (!env.FOH_CAL_STATE) return new Set();
  try {
    const raw = await env.FOH_CAL_STATE.get('last-live-uids');
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr : []);
  } catch (err) {
    console.warn('FOH cal KV get failed:', err.message);
    return new Set();
  }
}

// Tombstone VEVENT for a UID that's no longer in the live schedule. Some
// calendar clients (myecalendar in particular) keep events in the calendar
// after they drop out of the subscribed feed. Emitting an explicit
// STATUS:CANCELLED VEVENT with the same UID for a few days post-occurrence
// gives those clients a clear signal to remove. Idempotent — clients that
// already removed the event treat the cancel as a no-op.
function buildBatchCancelEvent({ uid, date, dtstamp, summary }) {
  const lines = [
    'BEGIN:VEVENT',
    icsFold(`UID:${uid}`),
    `DTSTAMP:${dtstamp}`,
    `DTSTART;VALUE=DATE:${icsDateAllDay(date)}`,
    `DTEND;VALUE=DATE:${icsDateAllDay(addOneDay(date))}`,
    'STATUS:CANCELLED',
    'SEQUENCE:1',
    icsFold(`SUMMARY:${icsEscape(summary || '(cancelled)')}`),
    'END:VEVENT',
  ];
  return lines.join('\r\n');
}

// Generic dip-batch event builder — used for the 4 retail dips. Cheese keeps
// its existing buildCheeseEvent (different UID prefix, different description
// emphasis on covers + shelf life) for backward compatibility with calendars
// that already imported those events.
function buildDipBatchEvent({ dipSku, cfg, batch, dtstamp }) {
  const uid = `${cfg.key}-batch-${batch.date}@dangpretz`;
  const sizeStr = batch.size === 'double' ? ' double' : '';
  const summary = `${cfg.emoji} Make 1${sizeStr} ${cfg.label} batch (${batch.units})${batch.overdue ? ' (overdue!)' : ''}`;
  const lines = [
    'BEGIN:VEVENT',
    icsFold(`UID:${uid}`),
    `DTSTAMP:${dtstamp}`,
    `DTSTART;VALUE=DATE:${icsDateAllDay(batch.date)}`,
    `DTEND;VALUE=DATE:${icsDateAllDay(addOneDay(batch.date))}`,
    icsFold(`SUMMARY:${icsEscape(summary)}`),
  ];
  const desc = `${batch.units} ${cfg.label} dips per batch. Use within ${cfg.shelfLifeDays} days. FOH walk-in average ~${Math.round(batch.foh * 10) / 10} dips/day.`;
  lines.push(icsFold(`DESCRIPTION:${icsEscape(desc)}`));
  lines.push(icsFold('URL:https://drewfeller.com/static/production/'));
  lines.push('END:VEVENT');
  return lines.join('\r\n');
}

function addOneDay(yyyymmdd) {
  const [y, m, d] = yyyymmdd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.toISOString().slice(0, 10);
}

function buildCateringEvent({ delivery, dtstamp }) {
  const uid = `catering-${delivery.deliveryId}@dangpretz`;
  // Pickup/delivery time if available, else 9 AM Mountain default for that date.
  // Square stores pickup_at/deliver_at on the order's fulfillment; we don't
  // have it here on the resolved delivery row directly. Fall back to 9 AM
  // local for now (will refine when we plumb the time through).
  const dateStr = delivery.date;
  const dtStart = `${icsDateAllDay(dateStr)}T160000Z`; // 9 AM MDT (UTC-6) ≈ 16:00 UTC
  const dtEnd   = `${icsDateAllDay(dateStr)}T170000Z`; // +1h hand-off window

  let items = [];
  try { items = JSON.parse(delivery.lineItems || '[]'); } catch {}
  const itemsList = items
    .filter((li) => (Number(li.quantity) || 0) > 0)
    .map((li) => `  - ${li.sku || '?'} × ${li.quantity || 0}`)
    .join('\n');

  const customer = delivery.customer || '?';
  const isPickup = (delivery.type || 'delivery').toLowerCase() === 'pickup';
  const location = isPickup
    ? 'PICKUP — at shop'
    : (delivery.address || '');

  const summaryShort = items.length > 0
    ? `${items[0].sku} × ${items[0].quantity}${items.length > 1 ? ` +${items.length - 1} more` : ''}`
    : '';

  const lines = [
    'BEGIN:VEVENT',
    icsFold(`UID:${uid}`),
    `DTSTAMP:${dtstamp}`,
    `DTSTART:${dtStart}`,
    `DTEND:${dtEnd}`,
    icsFold(`SUMMARY:${icsEscape(`🥨 Catering: ${customer}${summaryShort ? ` (${summaryShort})` : ''}`)}`),
  ];
  if (location) lines.push(icsFold(`LOCATION:${icsEscape(location)}`));
  const descParts = [];
  descParts.push(`Customer: ${customer}`);
  if (delivery.contactPhone) descParts.push(`Phone: ${delivery.contactPhone}`);
  if (delivery.contactEmail) descParts.push(`Email: ${delivery.contactEmail}`);
  descParts.push(`Type: ${isPickup ? 'Pickup' : 'Delivery'}`);
  if (itemsList) descParts.push(`Items:\n${itemsList}`);
  if (delivery.notes) descParts.push(`Notes: ${delivery.notes}`);
  lines.push(icsFold(`DESCRIPTION:${icsEscape(descParts.join('\n'))}`));
  lines.push(icsFold(`URL:https://drewfeller.com/static/delivery-planner/`));
  lines.push('END:VEVENT');
  return lines.join('\r\n');
}

// Retail walk-in dip demand for the FOH calendar. The shop is closed, so the
// feed only lists dips that real planner/wholesale orders need. Flip to true
// to add the 28-day Square walk-in average back. The feed still never lists
// discontinued dips (honey mustard).
const FOH_CAL_WALK_IN_ENABLED = false;

async function handleFohCalendar(request, env) {
  // Pull both logs in parallel.
  const [delivRes, prodRes] = await Promise.all([
    sheetLoggerFetch(DELIVERY_LOG_PATH),
    sheetLoggerFetch(PRODUCTION_LOG_PATH),
  ]);
  const deliveryLogs   = delivRes.ok   ? await delivRes.json()   : [];
  const productionLogs = prodRes.ok    ? await prodRes.json()    : [];

  const allDeliveries = resolveDeliveries(deliveryLogs);
  const prod          = resolveProductionLogs(productionLogs);
  const meta          = makeSkuMeta(prod.skuConfig);
  const inventoryReport = getInventoryReport({
    productionLogs: prod.productionLogs,
    productionState: prod.state,
    allDeliveries,
    skuAliases: prod.skuAliases,
    latestInventoryTs: prod.latestInventoryTs,
    getBatchSize: meta.getBatchSize,
  });

  // Per-dip Square consumption (single Square scan returns all 5 dips).
  // Fail-soft: if Square errors, retail dips fall through to 0/day demand
  // (no upcoming batches scheduled until next refresh).
  let dipAvgs = {};
  if (FOH_CAL_WALK_IN_ENABLED) {
    try {
      const dipData = await fetchSquareDipConsumption(env, 28);
      Object.entries(dipData.dips || {}).forEach(([sku, info]) => {
        dipAvgs[sku] = Number(info.dailyAvg) || 0;
      });
    } catch (_) { /* best-effort */ }
  }
  const dailyAvg = dipAvgs[CHEESE_KEY] || 0; // legacy alias for cheese-only callers

  const today = todayMountain();

  // Cheese batches (kept on existing buildCheeseEvent for UID continuity).
  const cheese = scheduleCheese({
    deliveries: allDeliveries,
    inventoryReport,
    fohDailyAvg: dailyAvg,
    walkInEnabled: FOH_CAL_WALK_IN_ENABLED,
    today,
    skuAliases: prod.skuAliases,
    deferrals: prod.deferrals,
    lookaheadDays: 14,
  });

  // 4 retail dips — same scheduleDip per dip, emitted via buildDipBatchEvent.
  const retailDipBatches = [];
  Object.entries(DIP_CONFIG).forEach(([dipSku, cfg]) => {
    if (dipSku === CHEESE_KEY) return; // cheese already scheduled above
    if (isDiscontinuedDipSku(dipSku) || isDiscontinuedDipSku(cfg.label)) return;
    const sched = scheduleDip({
      dipSku,
      deliveries: allDeliveries,
      inventoryReport,
      fohDailyAvg: dipAvgs[dipSku] || 0,
      walkInEnabled: FOH_CAL_WALK_IN_ENABLED,
      today,
      skuAliases: prod.skuAliases,
      deferrals: prod.deferrals,
      lookaheadDays: 14,
    });
    // Defensive: scheduleDip returns {batches: []} for SKUs missing from
    // DIP_CONFIG (PR #18). Don't assume `.batches` is iterable.
    (sched?.batches || []).forEach((batch) => {
      retailDipBatches.push({ dipSku, cfg, batch });
    });
  });

  // Upcoming catering deliveries (next 30 days, scheduled status).
  const horizon = (() => {
    const dt = new Date(today);
    dt.setUTCDate(dt.getUTCDate() + 30);
    return dt.toISOString().slice(0, 10);
  })();
  const cateringDeliveries = allDeliveries.filter((d) => {
    if (!d.date) return false;
    if (d.date < today || d.date > horizon) return false;
    if (['delivered','picked_up','cancelled'].includes(d.status)) return false;
    return isCateringDelivery(d);
  });

  // Build .ics body
  const dtstamp = icsDateUTC(new Date());

  // Collect the live event set as (uid, date, summary) records so we can
  // both emit them AND diff against previously-emitted UIDs in KV.
  const liveRecords = [];
  cheese.batches.forEach((batch) => {
    liveRecords.push({
      uid: `cheese-batch-${batch.date}@dangpretz`,
      date: batch.date,
      summary: `🧀 cheese dip batch`,
      ics: buildCheeseEvent({ batch, dtstamp }),
    });
  });
  retailDipBatches.forEach(({ dipSku, cfg, batch }) => {
    liveRecords.push({
      uid: `${cfg.key}-batch-${batch.date}@dangpretz`,
      date: batch.date,
      summary: `${cfg.label} batch`,
      ics: buildDipBatchEvent({ dipSku, cfg, batch, dtstamp }),
    });
  });
  cateringDeliveries.forEach((delivery) => {
    liveRecords.push({
      uid: `catering-${delivery.deliveryId}@dangpretz`,
      date: delivery.date,
      summary: `catering for ${delivery.customer || '?'}`,
      ics: buildCateringEvent({ delivery, dtstamp }),
    });
  });
  const currentUids = new Set(liveRecords.map((r) => r.uid));

  // Diff against the last-emitted set in KV. Any UID that WAS in the feed
  // last time but ISN'T now gets a STATUS:CANCELLED tombstone — fixes the
  // "I added inventory so the future batch is no longer needed, but the
  // calendar still shows it" symptom for myecalendar.
  const previousUids = await kvGetUidSet(env);
  const disappearedUids = [...previousUids].filter((uid) => !currentUids.has(uid));

  // Tombstones for disappeared UIDs. Each gets a generic cancel event with
  // the same UID — calendars match on UID and remove.
  const tombstoneEvents = disappearedUids.map((uid) => buildBatchCancelEvent({
    uid,
    // DTSTART is required for STATUS:CANCELLED in some parsers — use today
    // as a placeholder; the receiving calendar matches on UID anyway.
    date: today,
    dtstamp,
    summary: '(cancelled)',
  }));

  // Belt-and-suspenders: also keep emitting past-3-day tombstones for every
  // dip-type slot. Catches calendars whose UID-match was off, or KV first-
  // request cases where previousUids is empty. Cheap (15 small events).
  for (let i = 1; i <= 3; i++) {
    const date = (() => {
      const dt = new Date(today);
      dt.setUTCDate(dt.getUTCDate() - i);
      return dt.toISOString().slice(0, 10);
    })();
    Object.entries(DIP_CONFIG).forEach(([dipSku, cfg]) => {
      const uid = dipSku === CHEESE_KEY
        ? `cheese-batch-${date}@dangpretz`
        : `${cfg.key}-batch-${date}@dangpretz`;
      // Don't double up if this UID is also in the disappeared set
      if (currentUids.has(uid)) return;
      if (disappearedUids.includes(uid)) return;
      tombstoneEvents.push(buildBatchCancelEvent({
        uid,
        date,
        dtstamp,
        summary: `(cancelled) ${cfg.label} batch`,
      }));
    });
  }

  // Persist the current live-UID set for next time's diff. Don't block the
  // response on the KV write — Cloudflare KV is eventually consistent and
  // a missed write just delays the future-tombstone signal by one cycle.
  if (env.FOH_CAL_STATE) {
    env.FOH_CAL_STATE
      .put('last-live-uids', JSON.stringify([...currentUids]), { expirationTtl: 60 * 60 * 24 * 30 })
      .catch((err) => console.warn('FOH cal KV put failed:', err.message));
  }

  const events = [
    ...liveRecords.map((r) => r.ics),
    ...tombstoneEvents,
  ];

  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Dangerous Pretzel Co//FOH Schedule//EN',
    icsFold('NAME:DPC FOH Schedule'),
    icsFold('X-WR-CALNAME:DPC FOH Schedule'),
    icsFold('DESCRIPTION:Cheese-dip batches and catering fulfillments'),
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    ...events,
    'END:VCALENDAR',
    '',
  ].join('\r\n');

  return new Response(ics, {
    status: 200,
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Cache-Control': 'public, max-age=300', // 5 min — myecalendar refreshes hourly anyway
      ...CORS_HEADERS,
    },
  });
}

// ─── FOH CALENDAR EMAIL-INVITE SYNC ───────────────────────────────────────
// myecalendar (the FOH tablet calendar) doesn't support iCal subscription
// URLs — only the "invite an attendee" pattern. We send each VEVENT as a
// METHOD:REQUEST iMIP email; updates resend with a bumped SEQUENCE; deleted
// events get a METHOD:CANCEL. State (UID -> sequence + content hash) lives
// in the FOH_CAL_STATE KV namespace so the cron is idempotent and won't
// spam re-invites.

const FOH_CAL_RECIPIENT = 'getdangerous@myecalendar.com';
// Configurable via the FOH_CAL_FROM wrangler var so we can switch from the
// Resend onboarding domain (test mode, only sends to your own email) to
// noreply@dangerouspretzel.com (after verifying the domain at Resend) without
// a code change. Defaults to onboarding domain for safety.
const FOH_CAL_FROM_DEFAULT = 'DPC Production Schedule <onboarding@resend.dev>';

async function sha256Hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

// Same data collection as handleFohCalendar, but returns a structured list
// of event records (one entry per VEVENT). Each record carries enough
// metadata to (a) build an iMIP invite body and (b) compute a content hash
// for idempotent cron replays.
async function collectFohCalEventList(env) {
  const [delivRes, prodRes] = await Promise.all([
    sheetLoggerFetch(DELIVERY_LOG_PATH),
    sheetLoggerFetch(PRODUCTION_LOG_PATH),
  ]);
  const deliveryLogs   = delivRes.ok ? await delivRes.json() : [];
  const productionLogs = prodRes.ok  ? await prodRes.json() : [];

  const allDeliveries   = resolveDeliveries(deliveryLogs);
  const prod            = resolveProductionLogs(productionLogs);
  const meta            = makeSkuMeta(prod.skuConfig);
  const inventoryReport = getInventoryReport({
    productionLogs: prod.productionLogs,
    productionState: prod.state,
    allDeliveries,
    skuAliases: prod.skuAliases,
    latestInventoryTs: prod.latestInventoryTs,
    getBatchSize: meta.getBatchSize,
  });

  let dailyAvg = 0;
  if (FOH_CAL_WALK_IN_ENABLED) {
    try { dailyAvg = (await fetchSquareCheeseConsumption(env, 28)).dailyAvg || 0; } catch (_) {}
  }

  const today = todayMountain();
  const cheese = scheduleCheese({
    deliveries: allDeliveries,
    inventoryReport,
    fohDailyAvg: dailyAvg,
    walkInEnabled: FOH_CAL_WALK_IN_ENABLED,
    today,
    skuAliases: prod.skuAliases,
    deferrals: prod.deferrals,
    lookaheadDays: 14,
  });

  const horizon = (() => {
    const dt = new Date(today);
    dt.setUTCDate(dt.getUTCDate() + 30);
    return dt.toISOString().slice(0, 10);
  })();
  const cateringDeliveries = allDeliveries.filter((d) => {
    if (!d.date) return false;
    if (d.date < today || d.date > horizon) return false;
    if (['delivered', 'picked_up', 'cancelled'].includes(d.status)) return false;
    return isCateringDelivery(d);
  });

  const events = [];

  for (const batch of cheese.batches) {
    const uid = `cheese-batch-${batch.date}@dangpretz`;
    const summary = `🧀 Make 1 batch cheese dip${batch.overdue ? ' (overdue!)' : ''}`;
    const coversList = batch.covers
      .map((c) => `${c.customer} (${c.qty} for ${c.deliveryDate})`)
      .join('; ');
    const fohLine = batch.foh > 0
      ? ` FOH walk-in covered: ~${Math.round(batch.foh * (CHEESE_MAX_LEAD - 1))} dips.`
      : '';
    const description = `Covers: ${coversList || 'FOH walk-in only'}.${fohLine} ~${CHEESE_BATCH_SIZE} dips/batch. Use within ${CHEESE_MAX_LEAD} days.`;
    events.push({
      uid,
      summary,
      description,
      allDay: true,
      dtstart: icsDateAllDay(batch.date),
      dtend:   icsDateAllDay(addOneDay(batch.date)),
      location: '',
      url: 'https://www.dangerouspretzel.com/static/production/',
    });
  }

  for (const delivery of cateringDeliveries) {
    const uid = `catering-${delivery.deliveryId}@dangpretz`;
    let items = [];
    try { items = JSON.parse(delivery.lineItems || '[]'); } catch (_) {}
    const itemsList = items
      .filter((li) => (Number(li.quantity) || 0) > 0)
      .map((li) => `  - ${li.sku || '?'} × ${li.quantity || 0}`)
      .join('\n');
    const customer = delivery.customer || '?';
    const isPickup = (delivery.type || 'delivery').toLowerCase() === 'pickup';
    const summaryShort = items.length > 0
      ? `${items[0].sku} × ${items[0].quantity}${items.length > 1 ? ` +${items.length - 1} more` : ''}`
      : '';
    const summary = `🥨 Catering ${isPickup ? 'pickup' : 'delivery'}: ${customer}${summaryShort ? ` (${summaryShort})` : ''}`;
    const descParts = [
      `Customer: ${customer}`,
      delivery.contactPhone ? `Phone: ${delivery.contactPhone}` : '',
      delivery.contactEmail ? `Email: ${delivery.contactEmail}` : '',
      `Type: ${isPickup ? 'Pickup' : 'Delivery'}`,
      itemsList ? `Items:\n${itemsList}` : '',
      delivery.notes ? `Notes: ${delivery.notes}` : '',
    ].filter(Boolean);
    events.push({
      uid,
      summary,
      description: descParts.join('\n'),
      allDay: false,
      // 9 AM Mountain default until we plumb pickup_at through the resolved
      // delivery row. ≈ 16:00 UTC during MDT (close enough for FOH).
      dtstart: `${icsDateAllDay(delivery.date)}T160000Z`,
      dtend:   `${icsDateAllDay(delivery.date)}T170000Z`,
      location: isPickup ? 'PICKUP — at shop' : (delivery.address || ''),
      url: 'https://www.dangerouspretzel.com/static/delivery-planner/',
    });
  }

  return events;
}

// Build a complete VCALENDAR body for a single event with the given METHOD
// and SEQUENCE. ORGANIZER + ATTENDEE are required for iMIP delivery so the
// receiving calendar can match on attendee email.
function buildICSInvite(event, method, sequence, fromHeader) {
  const dtstamp = icsDateUTC(new Date());
  const status = method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED';
  const fromAddr = (fromHeader.match(/<([^>]+)>/) || [null, fromHeader])[1];
  const dtstartLine = event.allDay
    ? `DTSTART;VALUE=DATE:${event.dtstart}`
    : `DTSTART:${event.dtstart}`;
  const dtendLine = event.allDay
    ? `DTEND;VALUE=DATE:${event.dtend}`
    : `DTEND:${event.dtend}`;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Dangerous Pretzel Co//FOH Schedule//EN',
    'CALSCALE:GREGORIAN',
    `METHOD:${method}`,
    'BEGIN:VEVENT',
    icsFold(`UID:${event.uid}`),
    `SEQUENCE:${sequence}`,
    `DTSTAMP:${dtstamp}`,
    dtstartLine,
    dtendLine,
    `STATUS:${status}`,
    icsFold(`SUMMARY:${icsEscape(event.summary)}`),
    icsFold(`DESCRIPTION:${icsEscape(event.description)}`),
    icsFold(`ORGANIZER;CN=DPC Production Schedule:mailto:${fromAddr}`),
    icsFold(`ATTENDEE;CN=DPC FOH;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=FALSE:mailto:${FOH_CAL_RECIPIENT}`),
  ];
  if (event.location) lines.push(icsFold(`LOCATION:${icsEscape(event.location)}`));
  if (event.url) lines.push(icsFold(`URL:${event.url}`));
  lines.push('END:VEVENT');
  lines.push('END:VCALENDAR');
  lines.push('');
  return lines.join('\r\n');
}

// Send a single iMIP-format email via Resend. Returns parsed response.
async function sendCalendarInvite(env, event, method, sequence) {
  const fromAddr = env.FOH_CAL_FROM || FOH_CAL_FROM_DEFAULT;
  const ics = buildICSInvite(event, method, sequence, fromAddr);
  const subject = (method === 'CANCEL' ? 'Cancelled: ' : '') + event.summary;
  const textBody = [
    event.summary,
    '',
    event.description || '',
    event.location ? `\nLocation: ${event.location}` : '',
    event.url ? `\n${event.url}` : '',
  ].filter(Boolean).join('\n');

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: fromAddr,
      to: [FOH_CAL_RECIPIENT],
      subject,
      text: textBody,
      // Resend supports custom headers + attachments. Sending the .ics as
      // a text/calendar attachment + content_type header is the iMIP
      // pattern most calendar receivers (Gmail, Outlook, Apple Mail,
      // myecalendar) recognize.
      headers: {
        'Content-class': 'urn:content-classes:calendarmessage',
      },
      attachments: [
        {
          filename: 'invite.ics',
          content: btoa(unescape(encodeURIComponent(ics))),
          content_type: `text/calendar; method=${method}; charset=UTF-8`,
        },
      ],
    }),
  });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}

// Diff against KV, send REQUEST/CANCEL invites as needed, return summary.
async function syncFohCalendar(env) {
  if (!env.RESEND_API_KEY) {
    return { error: 'RESEND_API_KEY not configured' };
  }
  if (!env.FOH_CAL_STATE) {
    return { error: 'FOH_CAL_STATE KV binding not configured' };
  }

  const events = await collectFohCalEventList(env);

  // Pull all existing UIDs from KV. KV.list() returns keys; we then need
  // values. Simpler to fetch each as we walk current events + diff.
  const listRes = await env.FOH_CAL_STATE.list({ prefix: 'uid:' });
  const priorByUid = {};
  for (const k of listRes.keys) {
    const raw = await env.FOH_CAL_STATE.get(k.name);
    if (!raw) continue;
    try { priorByUid[k.name.slice(4)] = JSON.parse(raw); } catch (_) {}
  }

  const sent = [];
  const seenUids = new Set();
  // Resend rate limit is 5/sec — keep us comfortably under by spacing
  // requests 250ms apart. With ~16 events at first run that's ~4 seconds.
  const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

  // 1) New + changed events
  for (const event of events) {
    seenUids.add(event.uid);
    // Hash everything that affects the user-visible event
    const hash = await sha256Hex(JSON.stringify({
      summary: event.summary,
      description: event.description,
      dtstart: event.dtstart,
      dtend: event.dtend,
      allDay: event.allDay,
      location: event.location,
    }));
    const prior = priorByUid[event.uid];
    if (prior && prior.contentHash === hash && prior.status !== 'cancelled') {
      continue; // already in sync, skip
    }
    const sequence = prior ? (prior.sequence || 0) + 1 : 0;
    if (sent.length > 0) await sleep(250); // pace under Resend's 5/sec
    const result = await sendCalendarInvite(env, event, 'REQUEST', sequence);
    sent.push({ uid: event.uid, action: prior ? 'update' : 'create', sequence, ok: result.ok, error: result.ok ? undefined : result.body });
    if (result.ok) {
      await env.FOH_CAL_STATE.put(`uid:${event.uid}`, JSON.stringify({
        sequence,
        contentHash: hash,
        summary: event.summary,
        dtstart: event.dtstart,
        status: 'confirmed',
      }));
    }
  }

  // 2) Cancellations: prior UIDs that aren't in current set
  for (const [uid, prior] of Object.entries(priorByUid)) {
    if (seenUids.has(uid)) continue;
    if (prior.status === 'cancelled') continue;
    // Build a stub event for the cancel email — recipient just needs UID +
    // SEQUENCE + DTSTART to match the original invite.
    const stub = {
      uid,
      summary: prior.summary || uid,
      description: 'This event has been cancelled.',
      allDay: !/T\d/.test(prior.dtstart || ''),
      dtstart: prior.dtstart || icsDateAllDay(todayMountain()),
      dtend:   prior.dtstart || icsDateAllDay(todayMountain()),
      location: '',
      url: '',
    };
    const sequence = (prior.sequence || 0) + 1;
    if (sent.length > 0) await sleep(250);
    const result = await sendCalendarInvite(env, stub, 'CANCEL', sequence);
    sent.push({ uid, action: 'cancel', sequence, ok: result.ok, error: result.ok ? undefined : result.body });
    if (result.ok) {
      await env.FOH_CAL_STATE.put(`uid:${uid}`, JSON.stringify({
        ...prior,
        sequence,
        status: 'cancelled',
      }));
    }
  }

  return {
    totalEvents: events.length,
    sentCount: sent.length,
    skippedCount: events.length - sent.filter((s) => s.action !== 'cancel').length,
    sent,
  };
}

async function handleFohCalSync(request, env) {
  const authErr = checkAdminToken(request, env);
  if (authErr) return authErr;
  const summary = await syncFohCalendar(env);
  return json(summary);
}

// myecalendar's "Magic Import" parses plain-text email bodies (no .ics).
// Per https://www.ecalendar.com/magicimport — recipient = virtual mailbox,
// subject = category name, body = natural-language event list. Sender must
// match the registered account email (drew@dangerouspretzel.com here).
//
// This handler sends ONE test email so we can confirm the format works
// before committing to a full sync refactor.
async function handleFohCalTest(request, env) {
  const authErr = checkAdminToken(request, env);
  if (authErr) return authErr;
  const url = new URL(request.url);
  const fromOverride = url.searchParams.get('from'); // optional override
  const fromAddr = fromOverride || 'Drew Feller <drew@dangerouspretzel.com>';
  const subject = 'DPC Production';
  // Natural-language event lines — Magic Import uses an AI parser, so plain
  // English with explicit dates/times is the safest bet. One short test
  // event today + one tomorrow + one with a specific time so we can see how
  // each kind of event surfaces.
  const today = todayMountain();
  const tomorrow = addOneDay(today);
  const niceDate = (yyyymmdd) => {
    const [y, m, d] = yyyymmdd.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
      timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
    });
  };
  const eventsText = [
    `${niceDate(today)} 9:00 AM: Make 1 batch of cheese dip (1 hour)`,
    `${niceDate(tomorrow)} 9:00 AM: Make 1 batch of cheese dip (1 hour)`,
    `${niceDate(tomorrow)} 2:00 PM: Catering pickup for Test Customer (30 minutes)`,
  ].join('\n');

  const body = `DPC Production schedule test — see attached events.txt.\n\n${eventsText}`;

  const variant = url.searchParams.get('variant') || 'attached';
  // 'attached' = body + .txt attachment (Magic Import docs explicitly list
  //              TXT as an attachment format)
  // 'body'     = body text only (already tested, didn't work)
  const payload = {
    from: fromAddr,
    to: [FOH_CAL_RECIPIENT],
    subject,
    text: body,
  };
  if (variant === 'attached') {
    payload.attachments = [{
      filename: 'events.txt',
      content: btoa(unescape(encodeURIComponent(eventsText))),
      content_type: 'text/plain; charset=UTF-8',
    }];
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const respBody = await res.json().catch(() => ({}));
  return json({
    ok: res.ok,
    status: res.status,
    sentFrom: fromAddr,
    sentTo: FOH_CAL_RECIPIENT,
    subject,
    bodyPreview: body,
    resendResponse: respBody,
  });
}

// ─── END FOH CALENDAR EMAIL-INVITE SYNC ───────────────────────────────────

export default {
  async fetch(request, env) {
    configureSheetLogger(env);
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: CORS_HEADERS });
    }

    // ── TEMP admin routing (remove after backfill cleanup) ──
    const url = new URL(request.url);
    if (url.pathname === '/admin/recent-catering' && request.method === 'GET') {
      try {
        return await handleListRecentCatering(request, env);
      } catch (err) {
        // eslint-disable-next-line no-console -- worker diagnostics
        console.error('Admin list error:', err);
        return json({ error: err.message || 'Admin list failed' }, 500);
      }
    }
    if (url.pathname === '/admin/fix-fulfillment' && request.method === 'POST') {
      try {
        return await handleFixFulfillment(request, env);
      } catch (err) {
        // eslint-disable-next-line no-console -- worker diagnostics
        console.error('Admin fix error:', err);
        return json({ error: err.message || 'Admin fix failed' }, 500);
      }
    }
    // ── end TEMP admin routing ──

    // Rotate Square's webhook signature key + return the new value so the
    // operator can update the worker secret. Use case: webhook stops
    // delivering because Square's signing key fell out of sync with the
    // env secret (silent 401 failures, Square retries 24h then drops).
    //
    // Recovery flow (one curl, one wrangler command):
    //   curl -X POST '.../admin/rotate-webhook-key?token=ADMIN_TOKEN'
    //   echo -n '<new_key_from_response>' | wrangler secret put SQUARE_WEBHOOK_SIGNATURE_KEY
    if (url.pathname === '/admin/rotate-webhook-key' && request.method === 'POST') {
      const authErr = checkAdminToken(request, env);
      if (authErr) return authErr;
      const subId = url.searchParams.get('id') || 'wbhk_08748232775d4fadb43dc0efbc60e65f';
      const r = await fetch(`${SQUARE_BASE}/webhooks/subscriptions/${subId}/signature-key`, {
        method: 'POST',
        headers: {
          'Square-Version': '2025-01-23',
          Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ idempotency_key: crypto.randomUUID() }),
      });
      const text = await r.text();
      let parsed = null;
      try { parsed = JSON.parse(text); } catch (_) {}
      const newKey = parsed?.signature_key;
      return json({
        ok: r.ok,
        status: r.status,
        subscriptionId: subId,
        signature_key: newKey || null,
        next_step: newKey
          ? `Run: echo -n '${newKey}' | wrangler secret put SQUARE_WEBHOOK_SIGNATURE_KEY`
          : 'No signature_key in Square response',
        raw: parsed ?? text.slice(0, 400),
      });
    }

    // ── Square catering sync ──
    if (url.pathname === '/admin/setup-sales-webhook' && request.method === 'POST') {
      try {
        return await handleSetupSalesWebhook(request, env);
      } catch (err) {
        console.error('Setup sales webhook error:', err);
        return json({ error: err.message || 'Setup failed' }, 500);
      }
    }
    if (url.pathname === '/admin/run-nightly-sync' && request.method === 'POST') {
      const authErr = checkAdminToken(request, env);
      if (authErr) return authErr;
      try {
        return json(await runNightlySync(env));
      } catch (err) {
        console.error('Nightly sync error:', err);
        return json({ error: err.message || 'Nightly sync failed' }, 500);
      }
    }
    if (url.pathname === '/admin/import-catering' && request.method === 'POST') {
      try {
        return await handleImportCatering(request, env);
      } catch (err) {
        // eslint-disable-next-line no-console -- worker diagnostics
        console.error('Import catering error:', err);
        return json({ error: err.message || 'Import failed' }, 500);
      }
    }
    if (url.pathname === '/admin/inspect-square' && request.method === 'GET') {
      try { return await handleInspectSquare(request, env); }
      catch (err) { return json({ error: err.message }, 500); }
    }
    if (url.pathname === '/admin/cleanup-square' && request.method === 'POST') {
      try {
        return await handleCleanupSquare(request, env);
      } catch (err) {
        // eslint-disable-next-line no-console -- worker diagnostics
        console.error('Cleanup square error:', err);
        return json({ error: err.message || 'Cleanup failed' }, 500);
      }
    }
    if (url.pathname === '/admin/foh-cal-sync' && request.method === 'POST') {
      try {
        return await handleFohCalSync(request, env);
      } catch (err) {
        console.error('FOH cal sync error:', err);
        return json({ error: err.message || 'FOH cal sync failed' }, 500);
      }
    }
    if (url.pathname === '/admin/foh-cal-test' && request.method === 'POST') {
      try {
        return await handleFohCalTest(request, env);
      } catch (err) {
        console.error('FOH cal test error:', err);
        return json({ error: err.message || 'FOH cal test failed' }, 500);
      }
    }
    if (url.pathname === '/webhooks/square' && request.method === 'POST') {
      try {
        return await handleSquareWebhook(request, env);
      } catch (err) {
        // eslint-disable-next-line no-console -- worker diagnostics
        console.error('Square webhook error:', err);
        // Return 200 so Square doesn't retry — failures captured in logs
        return json({ ok: true, error: err.message }, 200);
      }
    }
    // ── end Square sync routing ──

    // ── FOH cheese-dip endpoints ──
    if (url.pathname === '/cheese-consumption' && request.method === 'GET') {
      try { return await handleCheeseConsumption(request, env); }
      catch (err) {
        // eslint-disable-next-line no-console -- worker diagnostics
        console.error('Cheese consumption error:', err);
        return json({ error: err.message || 'Cheese consumption failed' }, 500);
      }
    }
    if (url.pathname === '/dip-consumption' && request.method === 'GET') {
      try { return await handleDipConsumption(request, env); }
      catch (err) {
        // eslint-disable-next-line no-console -- worker diagnostics
        console.error('Dip consumption error:', err);
        return json({ error: err.message || 'Dip consumption failed' }, 500);
      }
    }
    if (url.pathname === '/foh-sales' && request.method === 'GET') {
      try { return await handleFohSales(request, env); }
      catch (err) {
        // eslint-disable-next-line no-console -- worker diagnostics
        console.error('FOH sales error:', err);
        return json({ error: err.message || 'FOH sales failed' }, 500);
      }
    }
    if (url.pathname === '/foh-cal.ics' && request.method === 'GET') {
      try { return await handleFohCalendar(request, env); }
      catch (err) {
        // eslint-disable-next-line no-console -- worker diagnostics
        console.error('FOH calendar error:', err);
        return new Response(`# error: ${err.message || 'foh-cal failed'}`, {
          status: 500,
          headers: { 'Content-Type': 'text/plain', ...CORS_HEADERS },
        });
      }
    }
    // ── end FOH endpoints ──

    if (request.method !== 'POST') {
      return json({ error: 'Method not allowed' }, 405);
    }

    try {
      const body = await request.json();
      const {
        items, fulfillment, customer, promo_token, lead_source: leadSource,
      } = body;

      // Validate required fields
      if (!items?.length) return json({ error: 'No items in order' }, 400);
      if (!fulfillment?.type) return json({ error: 'Fulfillment type required' }, 400);
      if (!fulfillment?.date || !fulfillment?.time) return json({ error: 'Date and time required' }, 400);
      if (!customer?.name || !customer?.email || !customer?.phone) {
        return json({ error: 'Name, email, and phone required' }, 400);
      }

      // ── Promo token (catering reactivation campaign, May 19 2026) ──
      // Uses Cloudflare Service Binding to call pretzel-os. Public-URL fetch fails with
      // CF error 1042 because both workers are on the same account; service bindings
      // are the documented escape hatch. env.PRETZEL_OS.fetch() routes internally.
      let promoDiscount = null;
      if (promo_token && env.PRETZEL_OS) {
        // eslint-disable-next-line no-console -- worker diagnostics
        console.log(`[catering-checkout] Validating token via service binding`);
        try {
          const validateResp = await env.PRETZEL_OS.fetch('https://internal/retail/catering-reactivation/redeem-token', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Pretzel-Auth': (env.PRETZEL_OS_AUTH_TOKEN || '').trim(),
            },
            body: JSON.stringify({ token: promo_token, customer_phone: customer.phone, customer_email: customer.email }),
          });
          const respText = await validateResp.text();
          if (validateResp.ok) {
            const validateData = JSON.parse(respText);
            if (validateData.valid && validateData.discount_cents > 0) {
              promoDiscount = {
                name: validateData.discount_name || 'Catering Reactivation',
                amount_money: { amount: validateData.discount_cents, currency: 'USD' },
                scope: 'ORDER',
                type: 'FIXED_AMOUNT',
              };
              // eslint-disable-next-line no-console -- worker diagnostics
              console.log(`[catering-checkout] Promo token validated: $${validateData.discount_cents / 100} off for customer ${validateData.customer_id || 'unknown'}`);
            } else {
              // eslint-disable-next-line no-console -- worker diagnostics
              console.warn(`[catering-checkout] Promo token rejected by pretzel-os: ${respText.slice(0,200)}`);
            }
          } else {
            // eslint-disable-next-line no-console -- worker diagnostics
            console.warn(`[catering-checkout] Promo token validation HTTP ${validateResp.status}: ${respText.slice(0,200)}`);
          }
        } catch (err) {
          // eslint-disable-next-line no-console -- worker diagnostics
          console.error('[catering-checkout] Promo token validation error:', err);
        }
      }

      // Build order line items from catalog variation IDs
      const lineItems = items.map((item) => ({
        catalog_object_id: item.variationId,
        quantity: String(item.quantity),
      }));

      // Add delivery fee if delivery
      if (fulfillment.type === 'delivery') {
        lineItems.push({
          name: 'Delivery Fee',
          quantity: '1',
          base_price_money: { amount: 7500, currency: 'USD' },
        });
      }

      // Build the order note
      const noteLines = [
        `Fulfillment: ${fulfillment.type.toUpperCase()}`,
        `Date/Time: ${fulfillment.date} at ${fulfillment.time}`,
      ];
      if (fulfillment.type === 'delivery' && fulfillment.address) {
        noteLines.push(`Delivery Address: ${fulfillment.address}`);
      }
      if (customer.notes) {
        noteLines.push(`Notes: ${customer.notes}`);
      }

      // Normalize phone to E.164 format for Square
      const phoneDigits = customer.phone.replace(/\D/g, '');
      let e164Phone;
      if (phoneDigits.length === 10) {
        e164Phone = `+1${phoneDigits}`;
      } else if (phoneDigits.length === 11 && phoneDigits.startsWith('1')) {
        e164Phone = `+${phoneDigits}`;
      } else {
        e164Phone = `+${phoneDigits}`;
      }

      // Build a SCHEDULED fulfillment so the KDS/printer fires on event day,
      // not on the day payment clears. Bail out cleanly on malformed date/time.
      let fulfillAt;
      try {
        fulfillAt = toDenverISO(fulfillment.date, fulfillment.time);
      } catch (e) {
        return json({ error: 'Invalid date or time format' }, 400);
      }

      const recipient = {
        display_name: customer.name,
        email_address: customer.email,
        phone_number: e164Phone,
      };

      let fulfillments;
      if (fulfillment.type === 'delivery') {
        fulfillments = [
          {
            type: 'DELIVERY',
            state: 'PROPOSED',
            delivery_details: {
              schedule_type: 'SCHEDULED',
              deliver_at: fulfillAt,
              recipient: {
                ...recipient,
                ...(fulfillment.address
                  ? { address: { address_line_1: fulfillment.address, country: 'US' } }
                  : {}),
              },
            },
          },
        ];
      } else {
        fulfillments = [
          {
            type: 'PICKUP',
            state: 'PROPOSED',
            pickup_details: {
              schedule_type: 'SCHEDULED',
              pickup_at: fulfillAt,
              recipient,
            },
          },
        ];
      }

      // Create Square Payment Link.
      //
      // IMPORTANT: do NOT set `pre_populated_data` on the request body. Square
      // treats `order.fulfillments` + `pre_populated_data.buyer_email` as
      // conflicting and, for historical API versions, silently dropped the
      // inline fulfillments — leaving the order with only Square's default
      // DIGITAL fulfillment. That order is then permanently bound to the
      // `com.weebly.Digital` workflow and can't be corrected via UpdateOrder
      // afterward. (Verified Apr 23 2026 with Square API 2025-01-23: sending
      // both returns `CONFLICTING_PARAMETERS`; removing pre_populated_data
      // makes Square respect the inline PICKUP/DELIVERY fulfillment properly.)
      //
      // The buyer's contact info still flows through — it's on the fulfillment
      // recipient (shown at checkout) and in the order note. Customer just
      // types their email once at checkout instead of seeing it pre-filled.
      const idempotencyKey = crypto.randomUUID();
      const locationId = env.SQUARE_LOCATION_ID || 'LEJ3PDZ9V6NYN';

      const paymentLinkBody = {
        idempotency_key: idempotencyKey,
        order: {
          location_id: locationId,
          line_items: lineItems,
          note: noteLines.join('\n'),
          fulfillments,
          // Inject promo discount if a validated token was supplied. Square Payment
          // Links accept order.discounts[] for FIXED_AMOUNT discounts at order scope.
          // Customer sees this as a "Catering Reactivation: -$25" line on checkout.
          ...(promoDiscount ? { discounts: [promoDiscount] } : {}),
        },
        checkout_options: {
          allow_tipping: true,
          accepted_payment_methods: {
            apple_pay: true,
            google_pay: true,
            cash_app_pay: true,
          },
          redirect_url: 'https://www.dangerouspretzel.com/v2/catering-confirmed.html',
        },
      };

      const sqRes = await fetch(`${SQUARE_BASE}/online-checkout/payment-links`, {
        method: 'POST',
        headers: {
          'Square-Version': '2025-01-23',
          Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(paymentLinkBody),
      });

      const sqData = await sqRes.json();

      if (!sqRes.ok) {
        // eslint-disable-next-line no-console -- worker diagnostics
        console.error('Square API error:', JSON.stringify(sqData));
        return json({ error: 'Failed to create checkout', details: sqData.errors }, 500);
      }

      // Extract order ID (may be a string or object with .id)
      const rawOrder = sqData.related_resources?.orders?.[0];
      const orderId = typeof rawOrder === 'string' ? rawOrder : rawOrder?.id || null;

      // Email the team before returning. `alerted` tells the page not to
      // send a second copy. If this fails, the page sends the backup.
      // lead_source is attribution for that email only — not a Square field.
      const itemSummary = items.map((i) => `${i.name || i.variationId} x${i.quantity}`).join(', ');
      let alerted = false;
      try {
        await Promise.race([
          sendOrderAlert({
            customer,
            fulfillment,
            itemSummary,
            orderId: orderId || 'N/A',
            leadSource,
          }),
          new Promise((_, reject) => {
            setTimeout(() => reject(new Error('Lead email timed out')), 5000);
          }),
        ]);
        alerted = true;
      } catch (err) {
        // eslint-disable-next-line no-console -- worker diagnostics
        console.error('Email alert failed:', err);
      }

      return json({
        checkout_url: sqData.payment_link.url,
        order_id: orderId,
        alerted,
      });
    } catch (err) {
      // eslint-disable-next-line no-console -- worker diagnostics
      console.error('Worker error:', err);
      return json({ error: 'Internal server error' }, 500);
    }
  },

  // Cron entry point (wrangler.toml `crons`). Nightly: snapshot yesterday's
  // FOH sales + write the retail drawdown row, then run the catering catch-up.
  // (The old myecalendar iCal-invite cron was abandoned 2026-05-06.)
  async scheduled(_event, env, ctx) {
    configureSheetLogger(env);
    ctx.waitUntil((async () => {
      try {
        const result = await runNightlySync(env);
        console.log('[cron] nightly sync', JSON.stringify(result));
      } catch (err) {
        console.error('[cron] nightly sync failed', err);
      }
    })());
  },
};
