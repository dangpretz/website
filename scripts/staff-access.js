/* eslint-disable no-empty */
// Shared staff-hub access. The hub keypad (and the production keypad) send
// the typed code to the dpc-log staff-auth endpoint and store the issued
// session. No code list ships in this file. Other tool pages call
// requireAccess() before they read or write a log.

export const STAFF_LOG_PATH = '/dangpretz/staff-directory';
export const STAFF_AUTH_PATH = '/dangpretz/staff-auth';
export const HUB_URL = '/static/index.html';
export const SESSION_KEY = 'dpc-unlock';
export const STAFF_TOKEN_HEADER = 'X-Staff-Token';
export const SHEET_LOGGER_ORIGIN = 'https://dpc-log.drew-f39.workers.dev';

const CODE_MIN = 4;
const CODE_MAX = 6;

const PRODUCTION_ROLE_KEYS = {
  shape: 'production:shape',
  dough: 'production:shape',
  bfp: 'production:bfp',
  dips: 'production:dips',
  stock: 'production:stock',
  foh: 'production:foh',
};

const COPY = {
  en: {
    hint: 'Enter your 4–6 digit code',
    incomplete: 'Enter your full code.',
    incorrect: 'Incorrect code.',
    locked: (wait) => (wait
      ? `Too many tries. Wait ${wait} and try again.`
      : 'Too many tries. Wait and try again.'),
    unreachable: "Can't reach sign-in. Check the connection and try again.",
    unconfigured: "Sign-in isn't available right now. Try again in a few minutes.",
    badRequest: "That code couldn't be checked. Try again.",
    signInAgain: 'Sign in again.',
  },
  es: {
    hint: 'Ingresa tu código de 4 a 6 dígitos',
    incomplete: 'Ingresa el código completo.',
    incorrect: 'Código incorrecto.',
    locked: (wait) => (wait
      ? `Demasiados intentos. Espera ${wait} e inténtalo de nuevo.`
      : 'Demasiados intentos. Espera e inténtalo de nuevo.'),
    unreachable: 'No se pudo conectar. Revisa la conexión e inténtalo de nuevo.',
    unconfigured: 'El inicio de sesión no está disponible. Inténtalo en unos minutos.',
    badRequest: 'No se pudo verificar el código. Inténtalo de nuevo.',
    signInAgain: 'Vuelve a ingresar.',
  },
};

function copy(lang) {
  return COPY[lang] || COPY.en;
}

export class StaffAuthError extends Error {
  constructor(message, fields = {}) {
    super(message);
    this.name = 'StaffAuthError';
    this.kind = fields.kind || 'error';
    this.status = fields.status;
    this.error = fields.error;
    this.retryAfter = fields.retryAfter;
  }
}

export function productionPageKey(role) {
  const normalized = String(role || '').toLowerCase().trim();
  return PRODUCTION_ROLE_KEYS[normalized] || 'production:manager';
}

// Server sessions carry legacyProduction for people who used to unlock every
// production view. Everyone else needs that view in links.
export function productionAccessAllowed({ legacyProduction, links, pageKey } = {}) {
  if (legacyProduction) return true;
  return Array.isArray(links) && links.includes(pageKey);
}

export function productionUnlockKind(session, pageKey) {
  if (!session) return 'deny';
  if (session.legacyProduction) return 'legacy';
  if (productionAccessAllowed({ links: session.links, pageKey })) return 'directory';
  return 'deny';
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

// True on the hub and every tool page that gates on a staff session.
// Public pages that also call the log are not included.
export function isStaffHubPage() {
  if (typeof window === 'undefined' || !window.location) return false;
  const path = window.location.pathname || '';
  if (path === HUB_URL) return true;
  return LINK_CATALOG.some((link) => path === String(link.url || '').split('?')[0]);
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

export function resolveStaffDirectory(logs) {
  const directory = {};
  (Array.isArray(logs) ? logs : []).forEach((row) => {
    if (!row.code) return;
    if (row.action === 'delete_staff') { delete directory[row.code]; return; }
    if (row.action !== 'set_staff') return;
    const { links, levels } = parseLinksField(row.links);
    directory[row.code] = {
      name: row.name || '',
      isManager: row.isManager === true || row.isManager === 'true',
      links,
      levels,
    };
  });
  return directory;
}

export function hasAccess(session, pageKey) {
  return !!(session && Array.isArray(session.links) && session.links.includes(pageKey));
}

export function canEdit(session, pageKey) {
  if (!hasAccess(session, pageKey)) return false;
  const level = session.levels && session.levels[pageKey];
  return level !== ACCESS_VIEW;
}

function sessionExpired(parsed) {
  if (!parsed || !parsed.expiresAt) return false;
  const exp = Date.parse(parsed.expiresAt);
  return Number.isFinite(exp) && exp <= Date.now();
}

export function getSessionUnlock() {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.token || !parsed.staffRef) return null;
    if (sessionExpired(parsed)) return null;
    return parsed;
  } catch (err) {
    return null;
  }
}

export function setSessionUnlock(entry) {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(entry));
  } catch (err) { /* storage full or blocked */ }
}

export function clearSessionUnlock() {
  try { sessionStorage.removeItem(SESSION_KEY); } catch (err) { /* already gone */ }
}

export function staffTokenHeader(session = getSessionUnlock()) {
  if (!session || !session.token) return {};
  return { [STAFF_TOKEN_HEADER]: session.token };
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function currentUrl() {
  return window.location.pathname + window.location.search + window.location.hash;
}

export function redirectToHub() {
  if (typeof window === 'undefined' || !window.location) return;
  const ret = encodeURIComponent(currentUrl());
  window.location.replace(`${HUB_URL}?return=${ret}`);
}

function renderDenied(pageKey, session) {
  document.title = 'Access Denied | Dangerous Pretzel Co.';
  const who = session && session.name ? escapeHtml(session.name) : 'You';
  const boxStyle = 'position:fixed;inset:0;background:#141414;display:flex;'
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

function renderAuthProblem(message) {
  document.title = 'Sign-in | Dangerous Pretzel Co.';
  const boxStyle = 'position:fixed;inset:0;background:#141414;display:flex;'
    + 'flex-direction:column;align-items:center;justify-content:center;gap:14px;'
    + 'text-align:center;padding:24px;box-sizing:border-box;font-family:\'Manrope\',sans-serif;';
  const linkStyle = 'margin-top:8px;color:#C41E1E;font:700 14px \'Manrope\',sans-serif;'
    + 'text-decoration:none;';
  document.body.innerHTML = `
    <div style="${boxStyle}">
      <div style="font-size:40px;">🔒</div>
      <div style="color:#fff;font:800 20px 'Manrope',sans-serif;">Can't sign in</div>
      <div style="color:#999;font:400 14px 'Manrope',sans-serif;max-width:320px;line-height:1.5;">
        ${escapeHtml(message || "Can't reach sign-in. Try again.")}
      </div>
      <a href="${HUB_URL}" style="${linkStyle}">&larr; Back to the hub</a>
    </div>`;
}

function authUrl() {
  return `${SHEET_LOGGER_ORIGIN}${STAFF_AUTH_PATH}`;
}

function looksLikeCode(value) {
  return /^[0-9]+$/.test(String(value || ''))
    && String(value).length >= CODE_MIN
    && String(value).length <= CODE_MAX;
}

export function sessionFromAuthBody(body) {
  const levels = body.levels && typeof body.levels === 'object' ? body.levels : {};
  return {
    token: body.token,
    expiresAt: body.expiresAt,
    staffRef: body.staffRef,
    name: body.name || '',
    isManager: body.isManager === true || body.isManager === 'true',
    links: Array.isArray(body.links) ? body.links : [],
    levels,
    legacyProduction: body.legacyProduction === true || body.legacyProduction === 'true',
    ts: Date.now(),
  };
}

function formatWait(seconds, lang) {
  if (seconds == null || !Number.isFinite(Number(seconds))) return null;
  const s = Math.max(1, Math.round(Number(seconds)));
  const es = lang === 'es';
  if (s < 60) {
    if (s === 1) return es ? '1 segundo' : '1 second';
    return es ? `${s} segundos` : `${s} seconds`;
  }
  const m = Math.ceil(s / 60);
  if (m === 1) return es ? '1 minuto' : '1 minute';
  return es ? `${m} minutos` : `${m} minutes`;
}

function secondsFromRetry(raw) {
  if (raw == null || raw === '') return null;
  const asNumber = Number(raw);
  if (Number.isFinite(asNumber) && String(raw).trim() !== '') return asNumber;
  const asDate = Date.parse(String(raw));
  if (Number.isFinite(asDate)) return Math.max(0, (asDate - Date.now()) / 1000);
  return null;
}

function retryAfterSeconds(response, body) {
  const fromBody = secondsFromRetry(body && body.retryAfter);
  if (fromBody != null) return fromBody;
  const header = response.headers && response.headers.get && response.headers.get('Retry-After');
  return secondsFromRetry(header);
}

async function readJson(response) {
  try {
    return await response.json();
  } catch (err) {
    return null;
  }
}

function authError(response, body, lang) {
  const text = copy(lang);
  const { error } = body || {};
  const { status } = response;
  if (status === 429 || error === 'locked') {
    const seconds = retryAfterSeconds(response, body);
    return new StaffAuthError(text.locked(formatWait(seconds, lang)), {
      kind: 'locked', status, error: error || 'locked', retryAfter: seconds,
    });
  }
  if (status === 401) {
    const kind = error === 'invalid_code' ? 'invalid' : 'unauthorized';
    const message = error === 'invalid_code' ? text.incorrect : text.signInAgain;
    return new StaffAuthError(message, { kind, status, error: error || 'unauthorized' });
  }
  if (status === 503 || error === 'auth_unconfigured') {
    return new StaffAuthError(text.unconfigured, {
      kind: 'unconfigured', status, error: error || 'auth_unconfigured',
    });
  }
  if (status === 400) {
    return new StaffAuthError(text.badRequest, {
      kind: 'bad_request', status, error: error || 'bad_request',
    });
  }
  return new StaffAuthError(text.unreachable, { kind: 'unreachable', status, error });
}

async function finishAuthResponse(response, lang) {
  const body = await readJson(response);
  if (response.ok && body && body.ok === true && body.token && body.staffRef) {
    const session = sessionFromAuthBody(body);
    setSessionUnlock(session);
    return session;
  }
  if (response.status === 401) clearSessionUnlock();
  throw authError(response, body, lang);
}

export async function loginWithStaffCode(code, { lang = 'en' } = {}) {
  const trimmed = String(code || '').trim();
  const text = copy(lang);
  if (!looksLikeCode(trimmed)) {
    throw new StaffAuthError(text.incomplete, { kind: 'bad_request', error: 'bad_request' });
  }
  let response;
  try {
    // Text body, not a query string: the worker rejects a code in the URL.
    response = await fetch(authUrl(), {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ code: trimmed }),
    });
  } catch (err) {
    throw new StaffAuthError(text.unreachable, { kind: 'unreachable' });
  }
  return finishAuthResponse(response, lang);
}

export async function refreshStaffSession({ lang = 'en' } = {}) {
  const session = getSessionUnlock();
  const text = copy(lang);
  if (!session) {
    throw new StaffAuthError(text.signInAgain, {
      kind: 'unauthorized', status: 401, error: 'no_token',
    });
  }
  let response;
  try {
    response = await fetch(authUrl(), {
      method: 'GET',
      cache: 'no-store',
      headers: staffTokenHeader(session),
    });
  } catch (err) {
    throw new StaffAuthError(text.unreachable, { kind: 'unreachable' });
  }
  return finishAuthResponse(response, lang);
}

export function requireAccess(pageKey) {
  return new Promise((resolve) => {
    (async () => {
      const cached = getSessionUnlock();
      if (!cached) {
        redirectToHub();
        return;
      }
      let session = cached;
      try {
        session = await refreshStaffSession();
      } catch (err) {
        if (err.kind === 'unauthorized' || err.status === 401) {
          clearSessionUnlock();
          redirectToHub();
          return;
        }
        if (err.kind === 'unreachable') {
          session = cached;
        } else {
          renderAuthProblem(err.message);
          return;
        }
      }
      if (!hasAccess(session, pageKey)) {
        renderDenied(pageKey, session);
        return;
      }
      resolve(session);
    })().catch(() => {
      renderAuthProblem("Can't reach sign-in. Try again.");
    });
  });
}

// Shared keypad. Submits only when the entry is long enough for the server
// check. Does not compare the entry to any local list.
export function bindStaffKeypad(gate, {
  onSubmit, minDigits = CODE_MIN, maxDigits = CODE_MAX, lang = 'en',
} = {}) {
  let entered = '';
  let busy = false;
  const dotRow = gate.querySelector('.pin-dots');
  const errorEl = gate.querySelector('.pin-error');
  const goBtn = gate.querySelector('[data-key="ok"]');
  const subEl = gate.querySelector('.pin-gate-sub');
  if (subEl) subEl.textContent = copy(lang).hint;
  const setError = (message) => { if (errorEl) errorEl.textContent = message || ''; };

  // Four dots until the entry is longer, then one more per extra digit, never past the max.
  const updateDots = () => {
    const visible = Math.max(minDigits, Math.min(entered.length, maxDigits));
    if (dotRow) {
      while (dotRow.children.length < visible) {
        const dot = document.createElement('span');
        dot.className = 'pin-dot';
        dotRow.appendChild(dot);
      }
      while (dotRow.children.length > visible) dotRow.removeChild(dotRow.lastElementChild);
      [...dotRow.children].forEach((dot, i) => {
        dot.classList.toggle('filled', i < entered.length);
      });
    }
    if (goBtn) goBtn.disabled = busy || entered.length < minDigits;
  };

  const shake = () => {
    gate.classList.add('pin-shake');
    setTimeout(() => {
      gate.classList.remove('pin-shake');
      entered = '';
      updateDots();
    }, 350);
  };

  const submit = () => {
    if (busy || gate.classList.contains('pin-gate-hidden')) return;
    if (entered.length < minDigits) {
      setError(copy(lang).incomplete);
      return;
    }
    const attempt = entered;
    busy = true;
    updateDots();
    Promise.resolve(onSubmit(attempt)).then((ok) => {
      busy = false;
      if (ok === false) shake();
    }).catch(() => {
      busy = false;
      shake();
    });
  };

  const pushDigit = (digit) => {
    if (entered.length >= maxDigits) return;
    entered += digit;
    setError('');
    updateDots();
    if (entered.length === maxDigits) submit();
  };

  const keypad = gate.querySelector('.pin-keypad');
  if (keypad) {
    keypad.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-key]');
      if (!btn || busy) return;
      const { key } = btn.dataset;
      if (key === 'ok') submit();
      else if (key === 'clr') {
        entered = '';
        setError('');
        updateDots();
      } else if (key === 'del') {
        entered = entered.slice(0, -1);
        setError('');
        updateDots();
      } else pushDigit(key);
    });
  }

  document.addEventListener('keydown', (e) => {
    if (gate.classList.contains('pin-gate-hidden') || busy) return;
    if (e.key === 'Enter') {
      submit();
      return;
    }
    if (/^[0-9]$/.test(e.key)) {
      pushDigit(e.key);
    } else if (e.key === 'Backspace') {
      entered = entered.slice(0, -1);
      updateDots();
    }
  });

  updateDots();
  return { setError, shake };
}
