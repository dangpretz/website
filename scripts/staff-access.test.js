/* eslint-env node */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
/* eslint-disable import/no-unresolved */
import { appendLog, fetchLog } from './sheet-logger.js?v=2026-12-09-pin-length';
import {
  ACCESS_EDIT,
  getSessionUnlock,
  LINK_CATALOG,
  loginWithStaffCode,
  productionAccessAllowed,
  productionPageKey,
  productionUnlockKind,
  resolveStaffDirectory,
  SESSION_KEY,
  setSessionUnlock,
  STAFF_AUTH_PATH,
  STAFF_TOKEN_HEADER,
} from './staff-access.js?v=2026-12-09-pin-length';
/* eslint-enable import/no-unresolved */

// These tests are pure. They must not call the live dpc-log worker.
global.fetch = () => {
  throw new Error('dpc-log must not be called from staff-access tests');
};

const PRODUCTION_VIEWS = [
  'production:manager',
  'production:shape',
  'production:bfp',
  'production:dips',
  'production:stock',
  'production:foh',
];

const STAFF_REF = `sr_${'ab'.repeat(10)}`;
const ISSUED_TOKEN = 'issued-session';

function installStorage() {
  const store = new Map();
  global.sessionStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  return store;
}

function quotedDigitLiterals(src) {
  return src.match(/['"`]\d{4,8}['"`]/g) || [];
}

describe('production page access', () => {
  it('lets a legacy session open every production view', () => {
    const session = { legacyProduction: true, links: [] };
    PRODUCTION_VIEWS.forEach((pageKey) => {
      assert.equal(productionAccessAllowed({ ...session, pageKey }), true);
      assert.equal(productionUnlockKind(session, pageKey), 'legacy');
    });
  });

  it('lets a directory grant open only that production view', () => {
    const links = ['production:shape', 'production:bfp', 'production:stock'];
    const session = { legacyProduction: false, links };
    assert.equal(productionAccessAllowed({ links, pageKey: 'production:shape' }), true);
    assert.equal(productionAccessAllowed({ links, pageKey: 'production:bfp' }), true);
    assert.equal(productionAccessAllowed({ links, pageKey: 'production:stock' }), true);
    assert.equal(productionAccessAllowed({ links, pageKey: 'production:manager' }), false);
    assert.equal(productionAccessAllowed({ links, pageKey: 'production:dips' }), false);
    assert.equal(productionAccessAllowed({ links, pageKey: 'production:foh' }), false);
    assert.equal(productionUnlockKind(session, 'production:shape'), 'directory');
    assert.equal(productionUnlockKind(session, 'production:manager'), 'deny');
    assert.equal(productionUnlockKind(null, 'production:shape'), 'deny');
  });

  it('does not treat a missing session as a grant', () => {
    assert.equal(productionAccessAllowed({
      legacyProduction: false, links: [], pageKey: 'production:manager',
    }), false);
    assert.equal(productionUnlockKind(undefined, 'production:manager'), 'deny');
  });

  it('maps each production role onto its own page key', () => {
    assert.equal(productionPageKey(''), 'production:manager');
    assert.equal(productionPageKey('manager'), 'production:manager');
    assert.equal(productionPageKey('Shape'), 'production:shape');
    assert.equal(productionPageKey('dough'), 'production:shape');
    assert.equal(productionPageKey('Dough'), 'production:shape');
    assert.equal(productionPageKey('bfp'), 'production:bfp');
    assert.equal(productionPageKey('dips'), 'production:dips');
    assert.equal(productionPageKey('stock'), 'production:stock');
    assert.equal(productionPageKey('FOH'), 'production:foh');
    assert.equal(productionPageKey('nope'), 'production:manager');
  });
});

describe('staff directory', () => {
  it('does not invent an entry when the log is empty', () => {
    assert.deepEqual(resolveStaffDirectory([]), {});
    assert.deepEqual(resolveStaffDirectory(null), {});
  });

  it('keeps a saved row and drops it on delete', () => {
    const saved = ['production:manager', 'inventory'];
    const directory = resolveStaffDirectory([
      {
        action: 'set_staff',
        code: STAFF_REF,
        name: 'Saved Manager',
        isManager: 'true',
        links: saved.join(','),
      },
    ]);
    assert.equal(directory[STAFF_REF].name, 'Saved Manager');
    assert.equal(directory[STAFF_REF].isManager, true);
    assert.deepEqual(directory[STAFF_REF].links, saved);
    assert.equal(directory[STAFF_REF].levels.inventory, ACCESS_EDIT);
    const removed = resolveStaffDirectory([
      {
        action: 'set_staff',
        code: STAFF_REF,
        name: 'Saved Manager',
        isManager: 'true',
        links: 'inventory',
      },
      { action: 'delete_staff', code: STAFF_REF },
    ]);
    assert.equal(removed[STAFF_REF], undefined);
  });

  it('still lists every hub tool', () => {
    assert.ok(LINK_CATALOG.some((link) => link.key === 'recipes'));
    assert.ok(LINK_CATALOG.some((link) => link.key === 'inventory'));
  });
});

describe('server sign-in', () => {
  it('posts the code in a text body and stores the issued session', async () => {
    installStorage();
    const entered = '8'.repeat(6);
    const seen = [];
    global.fetch = async (url, opts) => {
      seen.push({ url: String(url), opts });
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          ok: true,
          token: ISSUED_TOKEN,
          expiresAt: '2099-01-01T00:00:00.000Z',
          staffRef: STAFF_REF,
          name: 'Test Person',
          isManager: false,
          links: ['inventory'],
          levels: { inventory: 'edit' },
          legacyProduction: false,
        }),
      };
    };
    const session = await loginWithStaffCode(entered);
    assert.equal(seen.length, 1);
    const url = new URL(seen[0].url);
    assert.equal(url.origin, 'https://dpc-log.drew-f39.workers.dev');
    assert.equal(url.pathname, STAFF_AUTH_PATH);
    assert.equal(url.search, '');
    assert.equal(seen[0].opts.method, 'POST');
    assert.equal(seen[0].opts.headers['Content-Type'], 'text/plain');
    assert.equal(JSON.parse(seen[0].opts.body).code, entered);
    assert.equal(session.staffRef, STAFF_REF);
    assert.equal(session.token, ISSUED_TOKEN);
    assert.equal(session.code, undefined);
    assert.equal(getSessionUnlock().staffRef, STAFF_REF);
  });

  it('does not unlock when sign-in cannot be reached', async () => {
    installStorage();
    global.fetch = async () => { throw new Error('offline'); };
    await assert.rejects(
      () => loginWithStaffCode('8'.repeat(4)),
      (err) => err.kind === 'unreachable',
    );
    assert.equal(getSessionUnlock(), null);
  });

  it('explains a lockout with the wait time', async () => {
    installStorage();
    global.fetch = async () => ({
      ok: false,
      status: 429,
      headers: { get: (name) => (name === 'Retry-After' ? '90' : null) },
      json: async () => ({ ok: false, error: 'locked', retryAfter: 90 }),
    });
    await assert.rejects(
      () => loginWithStaffCode('8'.repeat(4)),
      (err) => err.kind === 'locked' && /2 minutes/.test(err.message),
    );
    assert.equal(sessionStorage.getItem(SESSION_KEY), null);
  });

  it('drops an expired session', () => {
    installStorage();
    setSessionUnlock({
      token: ISSUED_TOKEN,
      staffRef: STAFF_REF,
      expiresAt: '2000-01-01T00:00:00.000Z',
      links: ['inventory'],
    });
    assert.equal(getSessionUnlock(), null);
  });
});

describe('log requests', () => {
  it('sends the staff token on reads and writes', async () => {
    installStorage();
    setSessionUnlock({
      token: ISSUED_TOKEN,
      staffRef: STAFF_REF,
      expiresAt: '2099-01-01T00:00:00.000Z',
      links: ['recipes'],
    });
    const seen = [];
    global.fetch = async (url, opts) => {
      seen.push({ url: String(url), headers: opts.headers || {}, method: opts.method });
      return { ok: true, json: async () => [], text: async () => '' };
    };
    await fetchLog('/dangpretz/recipes');
    await appendLog('/dangpretz/recipes', { action: 'note', updatedBy: STAFF_REF });
    assert.equal(seen.length, 2);
    seen.forEach((call) => {
      assert.equal(call.headers[STAFF_TOKEN_HEADER], ISSUED_TOKEN);
      assert.equal(new URL(call.url).origin, 'https://dpc-log.drew-f39.workers.dev');
    });
    assert.equal(seen[1].method, 'POST');
    const params = new URL(seen[1].url).searchParams;
    assert.equal(params.get('updatedBy'), STAFF_REF);
    assert.equal(params.get('code'), null);
  });

  it('returns a staff hub page to the keypad on 401 with no token', async () => {
    installStorage();
    const redirects = [];
    global.window = {
      location: {
        pathname: '/static/inventory/index.html',
        search: '',
        hash: '',
        replace: (url) => { redirects.push(String(url)); },
      },
    };
    global.fetch = async () => ({
      ok: false,
      status: 401,
      text: async () => '{"error":"unauthorized"}',
    });
    try {
      await assert.rejects(() => fetchLog('/dangpretz/inventory'), /Sign in again/);
      assert.equal(redirects.length, 1);
      assert.match(redirects[0], /^\/static\/index\.html\?return=/);
    } finally {
      delete global.window;
    }
  });

  it('leaves a public page on a generic error when 401 has no token', async () => {
    installStorage();
    const redirects = [];
    global.window = {
      location: {
        pathname: '/widgets/suggestions/suggestions.html',
        search: '',
        hash: '',
        replace: (url) => { redirects.push(String(url)); },
      },
    };
    global.fetch = async () => ({
      ok: false,
      status: 401,
      text: async () => '{"error":"unauthorized"}',
    });
    try {
      await assert.rejects(() => fetchLog('/dangpretz/suggestions/box'), /HTTP 401/);
      assert.equal(redirects.length, 0);
    } finally {
      delete global.window;
    }
  });
});

describe('production page wiring', () => {
  const html = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');

  it('does not keep a second hard-coded PIN list', () => {
    assert.equal(html.includes('const PIN_CODES'), false);
    assert.equal(html.includes('LEGACY_PRODUCTION_PIN_CODES'), false);
    assert.match(html, /staff-access\.js\?v=/);
  });

  it('still stamps pretzel stock counts in America/Denver', () => {
    assert.match(html, /timeZone:\s*'America\/Denver'/);
    assert.match(html, /action:\s*'inventory',\s*date:\s*toDateStr\(new Date\(\)\)/);
  });
});

describe('served files do not embed code literals', () => {
  const paths = [
    '../scripts/staff-access.js',
    '../scripts/sheet-logger.js',
    '../static/receiving-history/index.html',
    '../static/shape-ingredients/index.html',
    '../static/index.html',
  ];

  paths.forEach((rel) => {
    it(rel, () => {
      const src = readFileSync(new URL(rel, import.meta.url), 'utf8');
      assert.equal(quotedDigitLiterals(src).length, 0);
      assert.equal(src.includes('PIN_CODES'), false);
      assert.equal(src.includes('LEGACY_PRODUCTION_PIN_CODES'), false);
      assert.equal(src.includes('BOOTSTRAP_MANAGER_CODE'), false);
    });
  });
});
