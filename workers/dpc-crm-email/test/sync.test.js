import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMemoryStore } from '../src/store.js';
import { healthStatus, runSync } from '../src/sync.js';
import { gmailRaw, testConfig } from './helpers.js';

function fakeGmail({
  history, messages, profileHistoryId = '200', historyError = null,
}) {
  return {
    async getProfile() { return { historyId: profileHistoryId }; },
    async listHistory() {
      if (historyError) throw historyError;
      return history;
    },
    async listMessages() { return { messages: Object.keys(messages).map((id) => ({ id })) }; },
    async getMessage(_mailbox, id) { return messages[id]; },
  };
}

describe('incremental sync', () => {
  it('initializes the history cursor on first run and does not import old mail', async () => {
    const store = createMemoryStore();
    const config = testConfig({ MAILBOXES: 'emery@dangerouspretzel.com' });
    let listed = false;
    const gmail = {
      async getProfile() { return { historyId: '555' }; },
      async listHistory() { listed = true; return { history: [] }; },
      async getMessage() { throw new Error('should not fetch'); },
    };
    const health = await runSync({
      config,
      store,
      gmail,
      fetchCrm: async () => [],
    });
    assert.equal(listed, false);
    assert.equal(health.ok, true);
    const cursor = await store.getCursor('emery@dangerouspretzel.com');
    assert.equal(cursor.historyId, '555');
  });

  it('persists the new historyId after processing a message in log-only mode', async () => {
    const store = createMemoryStore({
      cursors: { 'emery@dangerouspretzel.com': { historyId: '100', lastSuccessAt: '2026-12-29T18:00:00.000Z' } },
    });
    const config = testConfig({ MAILBOXES: 'emery@dangerouspretzel.com' });
    const raw = gmailRaw({ id: 'abc' });
    const health = await runSync({
      config,
      store,
      gmail: fakeGmail({
        history: {
          historyId: '150',
          history: [{ messagesAdded: [{ message: { id: 'abc' } }] }],
        },
        messages: { abc: raw },
        profileHistoryId: '150',
      }),
      fetchCrm: async () => ([{
        action: 'create_account',
        id: 'acct-venue',
        name: 'Hopkins Brewing',
        status: 'prospect',
        contactEmail: 'cole@hopkinsbrewing.com',
        repId: '4569',
      }]),
    });
    assert.equal(health.ok, true);
    assert.equal(health.logOnly, true);
    const cursor = await store.getCursor('emery@dangerouspretzel.com');
    assert.equal(cursor.historyId, '150');
    const review = await store.listReview();
    assert.ok(review.some((row) => (row.actions || []).some((a) => a.action === 'log_comm')));
    assert.equal(await store.hasSeen('gmail:emery@dangerouspretzel.com:abc'), true);
  });

  it('recovers with a bounded resync when historyId expires', async () => {
    const store = createMemoryStore({
      cursors: {
        'emery@dangerouspretzel.com': {
          historyId: '1',
          lastSuccessAt: '2026-12-28T18:00:00.000Z',
        },
      },
    });
    const err = new Error('expired');
    err.status = 404;
    const raw = gmailRaw({ id: 'resync1' });
    const health = await runSync({
      config: testConfig({ MAILBOXES: 'emery@dangerouspretzel.com' }),
      store,
      gmail: fakeGmail({
        historyError: err,
        messages: { resync1: raw },
        profileHistoryId: '999',
      }),
      fetchCrm: async () => ([{
        action: 'create_account',
        id: 'acct-venue',
        name: 'Hopkins Brewing',
        status: 'prospect',
        contactEmail: 'cole@hopkinsbrewing.com',
        repId: '4569',
      }]),
      now: new Date('2026-12-29T18:10:00Z'),
    });
    assert.equal(health.mailboxes['emery@dangerouspretzel.com'].recovered, true);
    const cursor = await store.getCursor('emery@dangerouspretzel.com');
    assert.equal(cursor.historyId, '999');
    assert.equal(cursor.mode, 'resync');
  });

  it('marks health stale when the last success is too old', () => {
    const config = testConfig();
    const status = healthStatus(
      { ok: true, lastSuccessAt: '2026-12-29T17:00:00.000Z' },
      config,
      new Date('2026-12-29T18:00:00.000Z'),
    );
    assert.equal(status.stale, true);
    assert.equal(status.ok, false);
  });
});
