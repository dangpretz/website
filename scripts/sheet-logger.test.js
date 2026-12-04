/* eslint-env node */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setSessionUnlock } from './staff-access.js';
import {
  appendLog, fetchLog, setStaffReauthHandler, writeNeedsReauth,
} from './sheet-logger.js';

const FUTURE = '2099-01-01T00:00:00.000Z';

function memorySession() {
  const map = new Map();
  const previous = global.sessionStorage;
  global.sessionStorage = {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    key: (index) => [...map.keys()][index] || null,
    get length() { return map.size; },
  };
  return {
    restore() {
      if (previous === undefined) delete global.sessionStorage;
      else global.sessionStorage = previous;
      setStaffReauthHandler(null);
    },
  };
}

describe('staff token on log writes', () => {
  it('sends the session token on reads and writes and omits it when logged out', async () => {
    const sessions = memorySession();
    const calls = [];
    const previous = global.fetch;
    global.fetch = async (url, opts = {}) => {
      calls.push({ url: String(url), method: opts.method || 'GET', headers: opts.headers || {} });
      return {
        ok: true,
        status: 200,
        json: async () => [],
        text: async () => '',
      };
    };
    try {
      setSessionUnlock({
        token: 'tok-1',
        expiresAt: FUTURE,
        staffRef: 'sr_aaaaaaaaaaaaaaaaaaaa',
        name: 'Ada',
        links: [],
        levels: {},
      });
      await fetchLog('/dangpretz/production');
      await appendLog('/dangpretz/production', { action: 'inventory', date: '2099-01-02' });
      assert.equal(calls[0].headers['X-Staff-Token'], 'tok-1');
      assert.equal(calls[1].method, 'POST');
      assert.equal(calls[1].headers['X-Staff-Token'], 'tok-1');
      sessions.restore();
      const loggedOut = memorySession();
      await appendLog('/dangpretz/production', { action: 'inventory', date: '2099-01-02' });
      assert.equal(calls[2].headers['X-Staff-Token'], undefined);
      loggedOut.restore();
    } finally {
      global.fetch = previous;
      setStaffReauthHandler(null);
    }
  });

  it('prompts once after an expired write and retries with the new token', async () => {
    const sessions = memorySession();
    const calls = [];
    let prompts = 0;
    setSessionUnlock({
      token: 'tok-old',
      expiresAt: FUTURE,
      staffRef: 'sr_aaaaaaaaaaaaaaaaaaaa',
      name: 'Ada',
      links: [],
      levels: {},
    });
    setStaffReauthHandler(async () => {
      prompts += 1;
      setSessionUnlock({
        token: 'tok-new',
        expiresAt: FUTURE,
        staffRef: 'sr_bbbbbbbbbbbbbbbbbbbb',
        name: 'Ada',
        links: [],
        levels: {},
      });
      return true;
    });
    const previous = global.fetch;
    global.fetch = async (url, opts = {}) => {
      calls.push({ headers: opts.headers || {} });
      if (calls.length === 1) {
        return { ok: false, status: 401, text: async () => JSON.stringify({ reason: 'expired' }) };
      }
      return { ok: true, status: 200, text: async () => '' };
    };
    try {
      await appendLog('/dangpretz/production', { action: 'cheese_done', date: '2099-01-02' });
      assert.equal(prompts, 1);
      assert.equal(calls.length, 2);
      assert.equal(calls[0].headers['X-Staff-Token'], 'tok-old');
      assert.equal(calls[1].headers['X-Staff-Token'], 'tok-new');
    } finally {
      global.fetch = previous;
      sessions.restore();
    }
  });

  it('does not prompt again when the retry is also rejected', async () => {
    const sessions = memorySession();
    let prompts = 0;
    let calls = 0;
    setSessionUnlock({
      token: 'tok-old', expiresAt: FUTURE, staffRef: 'sr_aaaaaaaaaaaaaaaaaaaa', name: 'Ada', links: [], levels: {},
    });
    setStaffReauthHandler(async () => {
      prompts += 1;
      setSessionUnlock({
        token: 'tok-new', expiresAt: FUTURE, staffRef: 'sr_bbbbbbbbbbbbbbbbbbbb', name: 'Ada', links: [], levels: {},
      });
      return true;
    });
    const previous = global.fetch;
    global.fetch = async () => {
      calls += 1;
      return { ok: false, status: 401, text: async () => JSON.stringify({ reason: 'revoked' }) };
    };
    try {
      await assert.rejects(() => appendLog('/dangpretz/production', { action: 'inventory' }));
      assert.equal(prompts, 1);
      assert.equal(calls, 2);
    } finally {
      global.fetch = previous;
      sessions.restore();
    }
  });

  it('does not prompt for an unrelated 401', async () => {
    const sessions = memorySession();
    let prompts = 0;
    setStaffReauthHandler(async () => { prompts += 1; return true; });
    const previous = global.fetch;
    global.fetch = async () => ({
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ reason: 'invalid_code' }),
    });
    try {
      await assert.rejects(() => appendLog('/dangpretz/production', { action: 'inventory' }));
      assert.equal(prompts, 0);
      assert.equal(writeNeedsReauth(401, { reason: 'no_token' }), true);
      assert.equal(writeNeedsReauth(401, { reason: 'invalid_code' }), false);
      assert.equal(writeNeedsReauth(403, { reason: 'expired' }), false);
    } finally {
      global.fetch = previous;
      sessions.restore();
    }
  });
});
