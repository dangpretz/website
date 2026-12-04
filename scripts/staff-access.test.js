/* eslint-env node */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  LOGIN_SERVER_NOT_UPDATED,
  LOGGER_ORIGIN,
  STAFF_AUTH_PATH,
  ensureSession,
  formatLockout,
  getSessionUnlock,
  loginWithStaffCode,
  productionAccessAllowed,
  productionPageKey,
  requestStaffAuth,
  resolveStaffDirectory,
  sessionCanOpen,
  setSessionUnlock,
} from './staff-access.js';

const FUTURE = '2099-01-01T00:00:00.000Z';
const REF_A = 'sr_aaaaaaaaaaaaaaaaaaaa';
const REF_B = 'sr_bbbbbbbbbbbbbbbbbbbb';

function memorySession() {
  const map = new Map();
  const previous = global.sessionStorage;
  const store = {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    key: (index) => [...map.keys()][index] || null,
    get length() { return map.size; },
  };
  global.sessionStorage = store;
  return {
    store,
    restore() {
      if (previous === undefined) delete global.sessionStorage;
      else global.sessionStorage = previous;
    },
  };
}

function jsonResponse(status, body, headers = {}) {
  const text = JSON.stringify(body);
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get(name) {
        const wanted = String(name || '').toLowerCase();
        const found = Object.keys(headers).find((key) => key.toLowerCase() === wanted);
        return found ? headers[found] : null;
      },
    },
    json: async () => body,
    text: async () => text,
  };
}

function mockFetch(handler) {
  const calls = [];
  const previous = global.fetch;
  global.fetch = async (url, opts = {}) => {
    const call = {
      url: String(url),
      method: opts.method || 'GET',
      headers: opts.headers || {},
      body: opts.body,
    };
    calls.push(call);
    return handler(call);
  };
  return {
    calls,
    restore() { global.fetch = previous; },
  };
}

describe('staff auth', () => {
  it('posts the code in a text body and stores a session without the code', async () => {
    const sessions = memorySession();
    const fetchMock = mockFetch(async (call) => {
      const url = new URL(call.url);
      assert.equal(url.origin, LOGGER_ORIGIN);
      assert.equal(url.pathname, STAFF_AUTH_PATH);
      assert.equal(url.search, '');
      assert.equal(call.method, 'POST');
      assert.equal(call.headers['Content-Type'], 'text/plain');
      assert.equal(call.body, JSON.stringify({ code: '0000' }));
      return jsonResponse(200, {
        ok: true,
        token: 'tok-1',
        expiresAt: FUTURE,
        staffRef: REF_A,
        name: 'Ada',
        isManager: false,
        links: ['production:shape'],
        levels: { 'production:shape': 'edit' },
        legacyProduction: false,
      });
    });
    try {
      const result = await loginWithStaffCode('0000');
      assert.equal(result.ok, true);
      const stored = JSON.parse(sessions.store.getItem('dpc-unlock'));
      assert.equal(stored.token, 'tok-1');
      assert.equal(stored.staffRef, REF_A);
      assert.equal(stored.name, 'Ada');
      assert.equal(stored.legacyProduction, false);
      assert.equal(Object.hasOwn(stored, 'code'), false);
      assert.equal(stored.code, undefined);
      assert.equal(getSessionUnlock().staffRef, REF_A);
    } finally {
      fetchMock.restore();
      sessions.restore();
    }
  });

  it('accepts a longer numeric code without putting it on the URL', async () => {
    const fetchMock = mockFetch(async (call) => {
      assert.equal(new URL(call.url).search, '');
      assert.equal(JSON.parse(call.body).code, '00000000');
      return jsonResponse(200, {
        ok: true,
        token: 'tok-8',
        expiresAt: FUTURE,
        staffRef: REF_B,
        name: 'Eight',
        isManager: true,
        links: [],
        levels: {},
        legacyProduction: true,
      });
    });
    const sessions = memorySession();
    try {
      const result = await requestStaffAuth('00000000');
      assert.equal(result.ok, true);
      assert.equal(result.session.legacyProduction, true);
      assert.equal(sessions.store.getItem('dpc-unlock'), null);
    } finally {
      fetchMock.restore();
      sessions.restore();
    }
  });

  it('reports an incorrect code on 401', async () => {
    const fetchMock = mockFetch(async () => jsonResponse(401, { reason: 'invalid_code' }));
    try {
      const result = await requestStaffAuth('0000');
      assert.equal(result.ok, false);
      assert.equal(result.status, 401);
      assert.equal(result.message, 'Incorrect code');
    } finally {
      fetchMock.restore();
    }
  });

  it('shows a countdown from a lockout body and header', async () => {
    const fetchMock = mockFetch(async () => jsonResponse(429, { reason: 'locked', retryAfter: 90 }, { 'Retry-After': '15' }));
    try {
      const result = await requestStaffAuth('0000');
      assert.equal(result.ok, false);
      assert.equal(result.status, 429);
      assert.equal(result.retryAfter, 90);
      assert.equal(result.message, 'Too many tries. Try again in 1:30.');
      assert.equal(formatLockout(45), 'Too many tries. Try again in 0:45.');
    } finally {
      fetchMock.restore();
    }
  });

  it('uses the Retry-After header when the body has no retry', async () => {
    const fetchMock = mockFetch(async () => jsonResponse(429, { reason: 'locked' }, { 'Retry-After': '45' }));
    try {
      const result = await requestStaffAuth('0000');
      assert.equal(result.retryAfter, 45);
      assert.equal(result.message, formatLockout(45));
    } finally {
      fetchMock.restore();
    }
  });

  it('tells the keypad the login server is not updated on 404', async () => {
    const fetchMock = mockFetch(async () => jsonResponse(404, { error: 'not_found' }));
    try {
      const result = await requestStaffAuth('0000');
      assert.equal(result.ok, false);
      assert.equal(result.message, LOGIN_SERVER_NOT_UPDATED);
      assert.equal(result.message, 'login server not updated yet');
    } finally {
      fetchMock.restore();
    }
  });

  it('uses the same message when the login request cannot connect', async () => {
    const fetchMock = mockFetch(async () => { throw new Error('network down'); });
    try {
      const result = await requestStaffAuth('0000');
      assert.equal(result.ok, false);
      assert.equal(result.message, 'login server not updated yet');
    } finally {
      fetchMock.restore();
    }
  });

  it('does not call the network for a code that is too short', async () => {
    let calls = 0;
    const fetchMock = mockFetch(async () => { calls += 1; return jsonResponse(200, {}); });
    try {
      const result = await requestStaffAuth('000');
      assert.equal(result.ok, false);
      assert.equal(result.status, 400);
      assert.equal(calls, 0);
    } finally {
      fetchMock.restore();
    }
  });
});

describe('session storage', () => {
  it('drops a saved session that still contains a code', () => {
    const sessions = memorySession();
    try {
      sessions.store.setItem('dpc-unlock', JSON.stringify({ code: '0000', name: 'Old' }));
      sessions.store.setItem('prod-pin-unlocked', '1');
      sessions.store.setItem('receiving-pin-code', '0000');
      assert.equal(getSessionUnlock(), null);
      assert.equal(sessions.store.getItem('dpc-unlock'), null);
      assert.equal(sessions.store.getItem('prod-pin-unlocked'), null);
      assert.equal(sessions.store.getItem('receiving-pin-code'), null);
    } finally {
      sessions.restore();
    }
  });

  it('ignores an expired token and never writes a code field', () => {
    const sessions = memorySession();
    try {
      setSessionUnlock({
        token: 'tok-old',
        expiresAt: '2000-01-01T00:00:00.000Z',
        staffRef: REF_A,
        name: 'Ada',
        code: '0000',
        links: ['inventory'],
        levels: { inventory: 'edit' },
      });
      const raw = sessions.store.getItem('dpc-unlock');
      assert.equal(raw.includes('0000'), false);
      assert.equal(getSessionUnlock(), null);
    } finally {
      sessions.restore();
    }
  });

  it('keeps a local session when validation is not deployed and clears a rejected token', async () => {
    const sessions = memorySession();
    setSessionUnlock({
      token: 'tok-1',
      expiresAt: FUTURE,
      staffRef: REF_A,
      name: 'Ada',
      links: ['sales-crm'],
      levels: { 'sales-crm': 'edit' },
    });
    const missing = mockFetch(async (call) => {
      assert.equal(call.method, 'GET');
      assert.equal(call.headers['X-Staff-Token'], 'tok-1');
      assert.equal(new URL(call.url).search, '');
      return jsonResponse(404, {});
    });
    try {
      const kept = await ensureSession();
      assert.equal(kept.staffRef, REF_A);
    } finally {
      missing.restore();
    }
    const rejected = mockFetch(async () => jsonResponse(401, { reason: 'revoked' }));
    try {
      assert.equal(await ensureSession(), null);
      assert.equal(sessions.store.getItem('dpc-unlock'), null);
    } finally {
      rejected.restore();
      sessions.restore();
    }
  });
});

describe('production page access', () => {
  it('lets a directory grant open only that production view', () => {
    const links = ['production:shape', 'production:bfp', 'production:stock'];
    assert.equal(productionAccessAllowed({ links, pageKey: 'production:shape' }), true);
    assert.equal(productionAccessAllowed({ links, pageKey: 'production:bfp' }), true);
    assert.equal(productionAccessAllowed({ links, pageKey: 'production:stock' }), true);
    assert.equal(productionAccessAllowed({ links, pageKey: 'production:manager' }), false);
    assert.equal(productionAccessAllowed({ links, pageKey: 'production:dips' }), false);
    assert.equal(productionAccessAllowed({ links, pageKey: 'production:foh' }), false);
    assert.equal(sessionCanOpen({ links, legacyProduction: false }, 'production:manager'), false);
  });

  it('uses the server legacy flag instead of a local code list', () => {
    const session = { links: [], legacyProduction: true };
    assert.equal(sessionCanOpen(session, 'production:manager'), true);
    assert.equal(sessionCanOpen(session, 'production:foh'), true);
    assert.equal(sessionCanOpen(session, 'shape-ingredients'), true);
    assert.equal(sessionCanOpen(session, 'receiving-history'), true);
    assert.equal(sessionCanOpen(session, 'sales-crm'), false);
    assert.equal(productionAccessAllowed({
      links: ['sales-crm'], pageKey: 'sales-crm', legacyProduction: true,
    }), true);
  });

  it('maps each production role onto its own page key', () => {
    assert.equal(productionPageKey(''), 'production:manager');
    assert.equal(productionPageKey('manager'), 'production:manager');
    assert.equal(productionPageKey('Shape'), 'production:shape');
    assert.equal(productionPageKey('bfp'), 'production:bfp');
    assert.equal(productionPageKey('dips'), 'production:dips');
    assert.equal(productionPageKey('stock'), 'production:stock');
    assert.equal(productionPageKey('FOH'), 'production:foh');
    assert.equal(productionPageKey('nope'), 'production:manager');
  });
});

describe('staff directory', () => {
  it('keys rows by ref and ignores a code field', () => {
    const directory = resolveStaffDirectory([
      {
        action: 'set_staff',
        ref: REF_A,
        code: '0000',
        name: 'Ada',
        isManager: 'true',
        links: 'inventory,production:shape:view',
      },
      {
        action: 'set_staff', code: '0000', name: 'Ignored', links: 'inventory',
      },
    ]);
    assert.deepEqual(Object.keys(directory), [REF_A]);
    assert.equal(directory[REF_A].name, 'Ada');
    assert.equal(directory[REF_A].isManager, true);
    assert.deepEqual(directory[REF_A].links, ['inventory', 'production:shape']);
    assert.equal(directory[REF_A].levels['production:shape'], 'view');
    assert.equal(Object.keys(resolveStaffDirectory([])).length, 0);
  });

  it('removes a ref on delete and does not invent a fallback manager', () => {
    const directory = resolveStaffDirectory([
      {
        action: 'set_staff', ref: REF_B, name: 'Bea', isManager: 'true', links: 'inventory',
      },
      { action: 'delete_staff', ref: REF_B },
    ]);
    assert.equal(directory[REF_B], undefined);
  });
});

describe('no staff codes in the helper', () => {
  it('has no 4-8 digit code literals in staff-access.js', () => {
    const src = readFileSync(new URL('./staff-access.js', import.meta.url), 'utf8');
    assert.equal(/\b\d{4,8}\b/.test(src), false);
    assert.equal(src.includes('BOOTSTRAP_MANAGER_CODE'), false);
    assert.equal(src.includes('LEGACY_PRODUCTION_PIN_CODES'), false);
  });

  it('does not keep a second hard-coded PIN list on the keypad pages', () => {
    const production = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');
    const history = readFileSync(new URL('../static/receiving-history/index.html', import.meta.url), 'utf8');
    const shape = readFileSync(new URL('../static/shape-ingredients/index.html', import.meta.url), 'utf8');
    [production, history, shape].forEach((html) => {
      assert.equal(html.includes('const PIN_CODES'), false);
      assert.equal(html.includes('PIN_CODES'), false);
    });
    assert.match(production, /bindStaffKeypad|requestStaffAuth|sessionCanOpen/);
    assert.match(production, /staff-access\.js\?v=/);
    assert.match(production, /timeZone:\s*'America\/Denver'/);
    assert.match(production, /action:\s*'inventory',\s*date:\s*toDateStr\(new Date\(\)\)/);
  });
});
