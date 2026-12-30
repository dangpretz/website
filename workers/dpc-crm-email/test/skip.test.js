import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { gmailMessageToRecord, processMessage } from '../src/process.js';
import { skipReason } from '../src/skip.js';
import { gmailRaw, sampleState, testConfig } from './helpers.js';

describe('skip rules', () => {
  const config = testConfig();
  const state = sampleState();

  function reasonFor(opts, account) {
    const raw = gmailRaw(opts);
    const message = gmailMessageToRecord(raw, 'emery@dangerouspretzel.com');
    return skipReason(message, config, account);
  }

  it('skips internal-only threads', () => {
    assert.equal(reasonFor({
      from: 'drew@dangerouspretzel.com',
      to: 'emery@dangerouspretzel.com',
    }), 'internal');
  });

  it('skips newsletters and bulk mail', () => {
    assert.equal(reasonFor({
      extraHeaders: [{ name: 'List-Unsubscribe', value: '<mailto:u@x.com>' }],
    }), 'newsletter');
    assert.equal(reasonFor({
      extraHeaders: [{ name: 'Precedence', value: 'bulk' }],
    }), 'newsletter');
  });

  it('skips auto-replies and no-reply senders', () => {
    assert.equal(reasonFor({
      subject: 'Delivery receipt',
      snippet: 'Thanks, this is an automatic response.',
      extraHeaders: [{ name: 'Auto-Submitted', value: 'auto-replied' }],
    }), 'auto-reply');
    assert.equal(reasonFor({
      from: 'No Reply <noreply@venue.com>',
    }), 'noreply');
  });

  it('skips configured vendors', () => {
    assert.equal(reasonFor({
      from: 'US Foods <orders@usfoods.com>',
      subject: 'Delivery tomorrow',
    }), 'vendor');
  });

  it('skips order and invoice mail for existing customers', () => {
    const result = processMessage({
      raw: gmailRaw({
        from: 'Paxton Pub <paxtonpub@gmail.com>',
        subject: 'Invoice #1842',
        snippet: 'Attached is the invoice for your delivery.',
        body: 'Attached is the invoice for your delivery.',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state,
      config,
    });
    assert.equal(result.skipped, 'billing');
  });

  it('does not skip a prospect pricing email', () => {
    const result = processMessage({
      raw: gmailRaw(),
      mailbox: 'emery@dangerouspretzel.com',
      state,
      config,
    });
    assert.equal(result.skipped, null);
    assert.equal(result.actions.some((a) => a.action === 'log_comm'), true);
  });
});
