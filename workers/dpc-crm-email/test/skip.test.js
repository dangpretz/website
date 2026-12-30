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

describe('own message text', () => {
  it('does not cut the sender text at the word "on" before a quoted reply', async () => {
    const { ownMessageText } = await import('../src/parse.js');
    const body = [
      'Hi Jen,',
      '',
      'One more I should have included yesterday: Centerville #1345 for $228.00 (the 11/9 twists, due 11/30) is still open on our side too.',
      '',
      "If it's already in your next batch or already paid, no worries, just let me know.",
      '',
      'Thanks,',
      'Drew',
      '',
      'On Mon, Dec 14, 2026 at 3:08 PM Drew Sparks <drew@dangerouspretzel.com> wrote:',
      '',
      '> Hi Jen,',
    ].join('\n');
    const own = ownMessageText(body);
    assert.match(own, /already paid/);
    assert.doesNotMatch(own, /Cottonwood/);
  });
});
