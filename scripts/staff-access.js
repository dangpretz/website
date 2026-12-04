/* eslint-disable no-empty */
import { purgeLegacyLogCache } from './log-cache.js';

// Shared staff access. Login is a server check against /dangpretz/staff-auth.
// The browser stores the returned session (token, expiry, staff ref, name,
// manager flag, links, levels, and the legacy-production flag). It does not
// store the code, and it does not keep a local list of codes.
//
// A legacy production login is whatever the server marks with
// legacyProduction. That flag unlocks the pages that used to share one
// keypad list. Every other page still needs the link on the session.
//
// Staff directory rows are keyed by `ref`. Creating someone still sends the
// 4-digit code a manager typed. Edits and deletes send `ref`. Reads no
// longer include `code`.

export const STAFF_LOG_PATH = '/dangpretz/staff-directory';
export const HUB_URL = '/static/index.html';
export const SESSION_KEY = 'dpc-unlock';
export const LOGGER_ORIGIN = 'https://dpc-log.drew-f39.workers.dev';
export const STAFF_AUTH_PATH = '/dangpretz/staff-auth';
export const LOGIN_SERVER_NOT_UPDATED = 'login server not updated yet';

const PIN_LENGTH = 4;
const RETIRED_UNLOCK_KEYS = [
  'prod-pin-unlocked',
  'receiving-pin-unlocked',
  'receiving-pin-code',
];

const LEGACY_PAGE_KEYS = new Set([
  'production:manager',
  'production:shape',
  'production:bfp',
  'production:dips',
  'production:stock',
  'production:foh',
  'shape-ingredients',
  'receiving-history',
]);

const PRODUCTION_ROLE_KEYS = {
  shape: 'production:shape',
  bfp: 'production:bfp',
  dips: 'production:dips',
  stock: 'production:stock',
  foh: 'production:foh',
};

const REAUTH_REASONS = new Set(['no_token', 'bad_token', 'expired', 'revoked']);

export function productionPageKey(role) {
  const normalized = String(role || '').toLowerCase().trim();
  return PRODUCTION_ROLE_KEYS[normalized] || 'production:manager';
}

// legacyProduction unlocks only the pages that used to share the keypad list.
// A normal grant still has to include pageKey.
export function productionAccessAllowed({ links, pageKey, legacyProduction } = {}) {
  if (legacyProduction && LEGACY_PAGE_KEYS.has(pageKey)) return true;
  return Array.isArray(links) && links.includes(pageKey);
}

export function sessionCanOpen(session, pageKey) {
  if (!session) return false;
  return productionAccessAllowed({
    links: session.links,
    pageKey,
    legacyProduction: !!session.legacyProduction,
  });
}

export const LINK_CATALOG = [
  { key: 'production:manager', label: 'Production — Manager', url: '/static/production/index.html' },
  { key: 'production:shape', label: 'Dough Prep', url: '/static/production/index.html?role=shape' },
  { key: 'production:bfp', label: 'Wholesale Baking', url: '/static/production/index.html?role=bfp' },
  { key: 'production:dips', label: 'Dips', url: '/static/production/index.html?role=dips' },
  { key: 'production:stock', label: 'Pretzel Inventory', url: '/static/production/index.html?role=stock' },
  { key: 'production:foh', label: 'Production — FOH', url: '/static/production/index.html?role=foh' },
  { key: 'shape-ingredients', label: 'Ingredient Log', url: '/static/shape-ingredients/index.html' },
  { key: 'receiving', label: 'Receiving', url: '/static/receiving/index.html' },
  { key: 'receiving-history', label: 'Receiving History', url: '/static/receiving-history/index.html' },
  { key: 'inventory', label: 'Ingredient Inventory', url: '/static/inventory/index.html' },
  { key: 'inventory-forecast', label: 'Inventory Forecast', url: '/static/inventory-forecast/index.html' },
  { key: 'foh-sales', label: 'FOH Sales', url: '/static/foh-sales/index.html' },
  { key: 'wholesale-counts', label: 'Wholesale Counts', url: '/static/wholesale-counts/index.html' },
  { key: 'delta-center-inventory', label: 'Delta Center Inventory', url: '/static/delta-center-inventory/index.html' },
  { key: 'recipes', label: 'Recipes', url: '/static/recipes/index.html' },
  { key: 'batch-tracking', label: 'Batch Tracking', url: '/static/batch-tracking/index.html' },
  { key: 'barcode-lookup', label: 'Barcode Lookup', url: '/static/barcode-lookup/index.html' },
  { key: 'delivery-planner', label: 'Delivery Planner', url: '/static/delivery-planner/index.html' },
  { key: 'sales-crm', label: 'Sales CRM', url: '/static/sales/index.html' },
  { key: 'commissions-admin', label: 'Commissions', url: '/static/commissions-admin/index.html' },
];

export function linkLabel(pageKey) {
  const entry = LINK_CATALOG.find((l) => l.key === pageKey);
  return entry ? entry.label : pageKey;
}

export const ACCESS_EDIT = 'edit';
export const ACCESS_VIEW = 'view';

function parseLinksField(raw) {
  const links = [];
  const levels = {};
  const viewSuffix = `:${ACCESS_VIEW}`;
  String(raw || '').split(',').map((s) => s.trim()).filter(Boolean)
    .forEach((token) => {
      const isView = token.endsWith(viewSuffix);
      const key = isView ? token.slice(0, -viewSuffix.length) : token;
      if (!key) return;
      links.push(key);
      levels[key] = isView ? ACCESS_VIEW : ACCESS_EDIT;
    });
  return { links, levels };
}

export function hasAccess(session, pageKey) {
  return !!(session && Array.isArray(session.links) && session.links.includes(pageKey));
}

export function canEdit(session, pageKey) {
  if (!hasAccess(session, pageKey)) return false;
  const level = session.levels && session.levels[pageKey];
  return level !== ACCESS_VIEW;
}

export function staffRowRef(row) {
  if (!row || typeof row !== 'object') return '';
  return String(row.ref || row.staffRef || '').trim();
}

export function resolveStaffDirectory(logs) {
  const directory = {};
  (Array.isArray(logs) ? logs : []).forEach((row) => {
    const ref = staffRowRef(row);
    if (!ref) return;
    if (row.action === 'delete_staff') {
      delete directory[ref];
      return;
    }
    if (row.action !== 'set_staff') return;
    const parsed = parseLinksField(row.links);
    directory[ref] = {
      ref,
      name: row.name || '',
      isManager: row.isManager === true || row.isManager === 'true',
      links: parsed.links,
      levels: parsed.levels,
    };
  });
  return directory;
}

function sessionStorageOrNull() {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) return window.sessionStorage;
  } catch (err) { /* not a browser */ }
  try {
    // Node tests attach the store on the process global.
    // eslint-disable-next-line no-undef
    if (typeof global !== 'undefined' && global.sessionStorage) return global.sessionStorage;
  } catch (err) { /* storage unavailable */ }
  return null;
}

export function discardLegacyUnlockStorage() {
  purgeLegacyLogCache();
  const store = sessionStorageOrNull();
  if (!store) return;
  RETIRED_UNLOCK_KEYS.forEach((key) => {
    try { store.removeItem(key); } catch (err) { /* storage blocked */ }
  });
  try {
    const raw = store.getItem(SESSION_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.code) store.removeItem(SESSION_KEY);
  } catch (err) { /* unreadable session */ }
}

function sessionIsExpired(session, now = Date.now()) {
  if (!session || !session.expiresAt) return false;
  const at = Date.parse(session.expiresAt);
  if (!Number.isFinite(at)) return false;
  return at <= now;
}

function readStoredSession() {
  const store = sessionStorageOrNull();
  if (!store) return null;
  try {
    const raw = store.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.token || parsed.code) return null;
    if (sessionIsExpired(parsed)) return null;
    return parsed;
  } catch (err) {
    return null;
  }
}

export function getSessionUnlock() {
  discardLegacyUnlockStorage();
  return readStoredSession();
}

export function setSessionUnlock(entry) {
  const store = sessionStorageOrNull();
  if (!store || !entry || !entry.token) return;
  const links = Array.isArray(entry.links) ? entry.links : [];
  const levels = entry.levels && typeof entry.levels === 'object' ? entry.levels : {};
  const stored = {
    token: entry.token,
    expiresAt: entry.expiresAt || '',
    staffRef: entry.staffRef || '',
    name: entry.name || '',
    isManager: !!entry.isManager,
    links,
    levels,
    legacyProduction: !!entry.legacyProduction,
  };
  try { store.setItem(SESSION_KEY, JSON.stringify(stored)); } catch (err) { /* storage blocked */ }
}

export function clearSessionUnlock() {
  const store = sessionStorageOrNull();
  if (!store) return;
  try { store.removeItem(SESSION_KEY); } catch (err) { /* storage blocked */ }
}

function linksFromBody(body) {
  if (Array.isArray(body.links)) return body.links;
  if (typeof body.links === 'string') return parseLinksField(body.links).links;
  return [];
}

function levelsFromBody(body, links) {
  if (body.levels && typeof body.levels === 'object' && !Array.isArray(body.levels)) {
    return body.levels;
  }
  if (typeof body.links === 'string') return parseLinksField(body.links).levels;
  return Object.fromEntries(links.map((key) => [key, ACCESS_EDIT]));
}

function sessionFromAuth(body, fallbackToken) {
  const source = body && typeof body === 'object' ? body : {};
  const links = linksFromBody(source);
  return {
    token: source.token || fallbackToken || '',
    expiresAt: source.expiresAt || '',
    staffRef: source.staffRef || '',
    name: source.name || '',
    isManager: source.isManager === true || source.isManager === 'true',
    links,
    levels: levelsFromBody(source, links),
    legacyProduction: source.legacyProduction === true,
  };
}

function authUrl() {
  return `${LOGGER_ORIGIN}${STAFF_AUTH_PATH}`;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch (err) {
    return null;
  }
}

function readRetryAfter(response, body) {
  const fromBody = body && Number(body.retryAfter);
  if (Number.isFinite(fromBody) && fromBody >= 0) return fromBody;
  let header = '';
  if (response && response.headers && typeof response.headers.get === 'function') {
    header = response.headers.get('Retry-After') || '';
  }
  const asNum = Number(header);
  if (header && Number.isFinite(asNum) && asNum >= 0) return asNum;
  const asDate = Date.parse(header);
  if (Number.isFinite(asDate)) return Math.max(0, Math.ceil((asDate - Date.now()) / 1e3));
  return 0;
}

export function formatLockout(seconds, lang) {
  const total = Math.max(0, Math.ceil(Number(seconds) || 0));
  const minutes = Math.floor(total / 60);
  const remain = total % 60;
  const clock = `${minutes}:${String(remain).padStart(2, '0')}`;
  if (lang === 'es') return `Demasiados intentos. Intenta de nuevo en ${clock}.`;
  return `Too many tries. Try again in ${clock}.`;
}

function failureMessage(result, lang) {
  if (!result) return lang === 'es' ? 'No se pudo verificar — intenta de nuevo' : 'Could not verify — try again';
  if (result.message === LOGIN_SERVER_NOT_UPDATED) return LOGIN_SERVER_NOT_UPDATED;
  if (result.status === 401) return lang === 'es' ? 'Código incorrecto' : 'Incorrect code';
  if (result.status === 429) return formatLockout(result.retryAfter, lang);
  if (lang === 'es') return result.messageEs || 'No se pudo verificar — intenta de nuevo';
  return result.message || 'Could not verify — try again';
}

export async function requestStaffAuth(code) {
  const trimmed = String(code ?? '').trim();
  if (!/^\d{4,8}$/.test(trimmed)) {
    return {
      ok: false,
      status: 400,
      reason: 'bad_request',
      message: 'Enter a 4-digit code',
    };
  }
  let response;
  try {
    response = await fetch(authUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ code: trimmed }),
    });
  } catch (err) {
    return {
      ok: false,
      status: 0,
      reason: 'network',
      message: LOGIN_SERVER_NOT_UPDATED,
    };
  }
  if (response.status === 404) {
    return {
      ok: false,
      status: 404,
      reason: 'not_found',
      message: LOGIN_SERVER_NOT_UPDATED,
    };
  }
  const body = await readJson(response);
  if (response.ok && body && body.token && body.ok !== false) {
    return { ok: true, status: response.status, session: sessionFromAuth(body) };
  }
  if (response.status === 401) {
    return {
      ok: false,
      status: 401,
      reason: (body && body.reason) || 'invalid_code',
      message: 'Incorrect code',
    };
  }
  if (response.status === 429) {
    const retryAfter = readRetryAfter(response, body);
    return {
      ok: false,
      status: 429,
      reason: 'locked',
      retryAfter,
      message: formatLockout(retryAfter),
      messageEs: formatLockout(retryAfter, 'es'),
    };
  }
  if (response.status === 400) {
    return {
      ok: false,
      status: 400,
      reason: (body && body.reason) || 'bad_request',
      message: 'That code could not be checked',
    };
  }
  if (response.status === 503) {
    return {
      ok: false,
      status: 503,
      reason: (body && body.reason) || 'auth_unconfigured',
      message: 'Staff login is not available right now',
      messageEs: 'El acceso de personal no está listo',
    };
  }
  return {
    ok: false,
    status: response.status,
    reason: 'error',
    message: 'Could not verify — try again',
  };
}

export async function loginWithStaffCode(code) {
  const result = await requestStaffAuth(code);
  if (result.ok) setSessionUnlock(result.session);
  return result;
}

export async function validateStaffSession(token) {
  if (!token) return { ok: false, keepLocal: false, reason: 'no_token' };
  let response;
  try {
    response = await fetch(authUrl(), {
      method: 'GET',
      headers: { 'X-Staff-Token': token },
    });
  } catch (err) {
    return { ok: false, keepLocal: true, reason: 'network' };
  }
  if (response.status === 404) return { ok: false, keepLocal: true, reason: 'not_found' };
  const body = await readJson(response);
  if (response.ok && body && body.ok !== false) {
    const session = sessionFromAuth(body, token);
    if (!session.token) return { ok: false, keepLocal: true, reason: 'error' };
    return { ok: true, session };
  }
  if (response.status === 401) {
    const reason = (body && body.reason) || 'bad_token';
    return {
      ok: false,
      keepLocal: !REAUTH_REASONS.has(reason),
      reason,
    };
  }
  return { ok: false, keepLocal: true, reason: 'error' };
}

export async function ensureSession() {
  const existing = getSessionUnlock();
  if (!existing) return null;
  const checked = await validateStaffSession(existing.token);
  if (checked.ok) {
    setSessionUnlock(checked.session);
    return getSessionUnlock();
  }
  if (checked.keepLocal) return existing;
  clearSessionUnlock();
  return null;
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function currentUrl() {
  return window.location.pathname + window.location.search + window.location.hash;
}

function redirectToHub() {
  const ret = encodeURIComponent(currentUrl());
  window.location.replace(`${HUB_URL}?return=${ret}`);
}

function renderDenied(pageKey, session) {
  document.title = 'Access Denied | Dangerous Pretzel Co.';
  const who = session && session.name ? escapeHtml(session.name) : 'Your login';
  const boxStyle = 'position:fixed;inset:0;background:rgb(20, 20, 20);display:flex;'
    + 'flex-direction:column;align-items:center;justify-content:center;gap:14px;'
    + 'text-align:center;padding:24px;box-sizing:border-box;font-family:\'Manrope\',sans-serif;';
  const linkStyle = 'margin-top:8px;color:#C41E1E;font:700 14px \'Manrope\',sans-serif;'
    + 'text-decoration:none;';
  document.body.innerHTML = `
    <div style="${boxStyle}">
      <div style="font-size:40px;">🔒</div>
      <div style="color:#fff;font:800 20px 'Manrope',sans-serif;">Not granted</div>
      <div style="color:#999;font:400 14px 'Manrope',sans-serif;max-width:320px;line-height:1.5;">
        ${who} doesn't have access to ${escapeHtml(linkLabel(pageKey))}. See your manager to get it added.
      </div>
      <a href="${HUB_URL}" style="${linkStyle}">&larr; Back to the hub</a>
    </div>`;
}

export function requireAccess(pageKey) {
  return new Promise((resolve) => {
    ensureSession().then((session) => {
      if (!session) {
        redirectToHub();
        return;
      }
      if (!hasAccess(session, pageKey)) {
        renderDenied(pageKey, session);
        return;
      }
      resolve(session);
    });
  });
}

function shakeAndClear(gate, errorEl, enteredRef, message) {
  const error = errorEl;
  error.textContent = message;
  gate.classList.add('pin-shake');
  setTimeout(() => {
    gate.classList.remove('pin-shake');
    enteredRef.value = '';
    enteredRef.update();
  }, 350);
}

export function bindStaffKeypad(gate, options = {}) {
  const lang = options.lang === 'es' ? 'es' : 'en';
  const allow = typeof options.allow === 'function' ? options.allow : () => true;
  return new Promise((resolve) => {
    let busy = false;
    let lockedUntil = 0;
    const enteredRef = { value: '', update() {} };
    const dots = [...gate.querySelectorAll('.pin-dot')];
    const errorEl = gate.querySelector('.pin-error') || document.getElementById('pin-error');
    const subEl = gate.querySelector('.pin-gate-sub');
    const updateDots = () => dots.forEach((dot, i) => dot.classList.toggle('filled', i < enteredRef.value.length));
    enteredRef.update = updateDots;
    if (subEl) {
      subEl.textContent = lang === 'es' ? 'Ingresa tu código de 4 dígitos' : 'Enter your 4-digit code';
    }

    const startLockout = (seconds) => {
      lockedUntil = Date.now() + (Math.max(0, Number(seconds) || 0) * 1e3);
      const tick = () => {
        const left = Math.ceil((lockedUntil - Date.now()) / 1e3);
        if (left <= 0) {
          errorEl.textContent = '';
          busy = false;
          lockedUntil = 0;
          return;
        }
        errorEl.textContent = formatLockout(left, lang);
        setTimeout(tick, 1e3);
      };
      enteredRef.value = '';
      updateDots();
      tick();
    };

    const tryUnlock = () => {
      if (busy || Date.now() < lockedUntil) return;
      if (document.body && document.body.dataset.staffReauth === '1') return;
      const attempt = enteredRef.value;
      busy = true;
      requestStaffAuth(attempt).then((result) => {
        if (attempt !== enteredRef.value) {
          busy = false;
          return;
        }
        if (!result.ok) {
          if (result.status === 429) {
            startLockout(result.retryAfter);
            return;
          }
          busy = false;
          shakeAndClear(gate, errorEl, enteredRef, failureMessage(result, lang));
          return;
        }
        if (!allow(result.session)) {
          busy = false;
          const denied = lang === 'es' ? 'Sin acceso a esta página' : 'This login cannot open this page';
          shakeAndClear(gate, errorEl, enteredRef, denied);
          return;
        }
        setSessionUnlock(result.session);
        busy = false;
        gate.classList.add('pin-gate-hidden');
        resolve(result.session);
      }).catch(() => {
        busy = false;
        shakeAndClear(gate, errorEl, enteredRef, LOGIN_SERVER_NOT_UPDATED);
      });
    };

    const onKey = (key) => {
      if (busy || Date.now() < lockedUntil) return;
      if (errorEl) errorEl.textContent = '';
      if (key === 'clr') enteredRef.value = '';
      else if (key === 'del') enteredRef.value = enteredRef.value.slice(0, -1);
      else if (enteredRef.value.length < PIN_LENGTH) enteredRef.value += key;
      updateDots();
      if (enteredRef.value.length === PIN_LENGTH) setTimeout(tryUnlock, 100);
    };

    gate.querySelector('.pin-keypad').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-key]');
      if (!btn) return;
      onKey(btn.dataset.key);
    });

    document.addEventListener('keydown', (e) => {
      if (gate.classList.contains('pin-gate-hidden')) return;
      if (document.body && document.body.dataset.staffReauth === '1') return;
      if (/^[0-9]$/.test(e.key)) onKey(e.key);
      else if (e.key === 'Backspace') onKey('del');
    });
    updateDots();
  });
}

function buttonStyle() {
  return 'width:64px;height:64px;border-radius:50%;border:1px solid #444;background:#2a2a2a;'
    + 'color:#fff;font:700 20px Manrope,sans-serif;cursor:pointer;touch-action:manipulation;';
}

function openReauthPrompt() {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:999999999;background:rgb(20, 20, 20);display:flex;'
      + 'flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:24px;'
      + 'box-sizing:border-box;font-family:Manrope,sans-serif;';
    const title = document.createElement('div');
    title.textContent = 'Enter your code to keep logging';
    title.style.cssText = 'color:#fff;font:800 18px Manrope,sans-serif;text-align:center;';
    const sub = document.createElement('div');
    sub.textContent = 'Enter your 4-digit code';
    sub.style.cssText = 'color:#999;font:500 13px Manrope,sans-serif;margin-bottom:8px;';
    const dots = document.createElement('div');
    dots.style.cssText = 'display:flex;gap:14px;margin-bottom:8px;';
    for (let i = 0; i < PIN_LENGTH; i += 1) {
      const dot = document.createElement('span');
      dot.style.cssText = 'width:14px;height:14px;border-radius:50%;border:1.5px solid #555;background:transparent;';
      dots.appendChild(dot);
    }
    const errorEl = document.createElement('div');
    errorEl.style.cssText = 'min-height:18px;color:#C41E1E;font:700 12px Manrope,sans-serif;text-align:center;';
    const pad = document.createElement('div');
    pad.style.cssText = 'display:grid;grid-template-columns:repeat(3,64px);gap:14px;margin-top:8px;';
    const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clr', '0', 'del'];
    keys.forEach((key) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.key = key;
      if (key === 'clr') btn.textContent = 'CLR';
      else if (key === 'del') btn.textContent = '⌫';
      else btn.textContent = key;
      btn.style.cssText = buttonStyle();
      if (key === 'clr' || key === 'del') btn.style.fontSize = '12px';
      pad.appendChild(btn);
    });
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.style.cssText = 'margin-top:16px;background:none;border:none;color:#999;'
      + 'font:700 13px Manrope,sans-serif;cursor:pointer;';
    overlay.append(title, sub, dots, errorEl, pad, cancel);
    document.body.dataset.staffReauth = '1';
    document.body.appendChild(overlay);

    let entered = '';
    let busy = false;
    let settled = false;
    let lockedUntil = 0;
    const dotNodes = [...dots.children];
    let onKeyDown = () => {};
    const paint = () => dotNodes.forEach((dot, i) => {
      dot.style.background = i < entered.length ? '#C41E1E' : 'transparent';
      dot.style.borderColor = i < entered.length ? '#C41E1E' : '#555';
    });
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      delete document.body.dataset.staffReauth;
      overlay.remove();
      document.removeEventListener('keydown', onKeyDown);
      resolve(ok);
    };
    const startLockout = (seconds) => {
      lockedUntil = Date.now() + (Math.max(0, Number(seconds) || 0) * 1e3);
      const tick = () => {
        if (settled) return;
        const left = Math.ceil((lockedUntil - Date.now()) / 1e3);
        if (left <= 0) {
          errorEl.textContent = '';
          busy = false;
          return;
        }
        errorEl.textContent = formatLockout(left);
        setTimeout(tick, 1e3);
      };
      entered = '';
      paint();
      tick();
    };
    const submit = () => {
      if (busy || settled || Date.now() < lockedUntil) return;
      const attempt = entered;
      busy = true;
      loginWithStaffCode(attempt).then((result) => {
        if (settled || attempt !== entered) {
          busy = false;
          return;
        }
        if (result.ok) {
          finish(true);
          return;
        }
        if (result.status === 429) {
          startLockout(result.retryAfter);
          return;
        }
        busy = false;
        errorEl.textContent = failureMessage(result, 'en');
        entered = '';
        paint();
      }).catch(() => {
        busy = false;
        errorEl.textContent = LOGIN_SERVER_NOT_UPDATED;
        entered = '';
        paint();
      });
    };
    const onKey = (key) => {
      if (busy || settled || Date.now() < lockedUntil) return;
      errorEl.textContent = '';
      if (key === 'clr') entered = '';
      else if (key === 'del') entered = entered.slice(0, -1);
      else if (entered.length < PIN_LENGTH) entered += key;
      paint();
      if (entered.length === PIN_LENGTH) setTimeout(submit, 100);
    };
    onKeyDown = (e) => {
      if (settled) return;
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        onKey(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        onKey('del');
      } else if (e.key === 'Escape') finish(false);
    };
    pad.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-key]');
      if (!btn) return;
      onKey(btn.dataset.key);
    });
    cancel.addEventListener('click', () => finish(false));
    document.addEventListener('keydown', onKeyDown);
    paint();
  });
}

let reauthPrompt = null;

export function promptForStaffCode() {
  if (typeof window === 'undefined' || !window.document) return Promise.resolve(false);
  if (!reauthPrompt) {
    reauthPrompt = openReauthPrompt().finally(() => {
      reauthPrompt = null;
    });
  }
  return reauthPrompt;
}
