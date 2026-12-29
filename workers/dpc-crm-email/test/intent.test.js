/* eslint-env node */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { classifyReplyIntent, parseMentionedDate } from '../src/intent.js';
import { gmailMessageToRecord, processMessage } from '../src/process.js';
import { skipReason } from '../src/skip.js';
import { gmailRaw, sampleState, testConfig } from './helpers.js';

describe('reply intent', () => {
  it('detects pricing and samples', () => {
    assert.equal(classifyReplyIntent({
      subject: 'Pretzel pricing', snippet: 'Can you send pricing?', today: '2026-12-29',
    }).intent, 'pricing');
    assert.equal(classifyReplyIntent({
      snippet: 'Please send samples', today: '2026-12-29',
    }).suggestedStage, 'samples');
  });

  it('turns check back in March into a March 1 follow-up date', () => {
    const hit = classifyReplyIntent({
      snippet: 'Not now, check back in March', today: '2026-12-29',
    });
    assert.equal(hit.intent, 'not_now');
    assert.equal(hit.suggestedFollowUpDate, '2027-03-01');
    assert.equal(parseMentionedDate('back on March 12', '2026-12-29'), '2027-03-12');
  });

  it('reads an out-of-office return date', () => {
    const hit = classifyReplyIntent({
      subject: 'Out of office',
      snippet: 'I am away until January 5',
      today: '2026-12-29',
    });
    assert.equal(hit.intent, 'ooo');
    assert.equal(hit.suggestedFollowUpDate, '2027-01-05');
  });

  it('parses a referral name and email', () => {
    const hit = classifyReplyIntent({
      snippet: 'Please talk to Jane, jane@venue.com', today: '2026-12-29',
    });
    assert.equal(hit.intent, 'referral');
    assert.equal(hit.referralName, 'Jane');
    assert.equal(hit.referralEmail, 'jane@venue.com');
  });

  it('suggests Lost for not interested and unsubscribe', () => {
    assert.equal(classifyReplyIntent({
      snippet: 'Not interested, thanks', today: '2026-12-29',
    }).suggestedStage, 'lost');
    assert.equal(classifyReplyIntent({
      snippet: 'Please unsubscribe', today: '2026-12-29',
    }).suggestedLostReason, 'Unsubscribe / stop');
  });

  it('writes suggestion fields on the logged comm and does not change stage', () => {
    const result = processMessage({
      raw: gmailRaw({ snippet: 'Can you send pricing?' }),
      mailbox: 'emery@dangerouspretzel.com',
      state: sampleState(),
      config: testConfig(),
    });
    const comm = result.actions.find((a) => a.action === 'log_comm');
    assert.equal(comm.intent, 'pricing');
    assert.equal(comm.suggestedStage, 'negotiating');
    assert.equal(comm.suggestionAccepted, 'false');
    assert.equal(result.actions.some((a) => a.action === 'update_account'), false);
  });

  it('does not skip an out-of-office reply from a matched prospect', () => {
    const config = testConfig();
    const raw = gmailRaw({
      subject: 'Out of office',
      snippet: 'I am away until January 5',
      extraHeaders: [{ name: 'Auto-Submitted', value: 'auto-replied' }],
    });
    const message = gmailMessageToRecord(raw, 'emery@dangerouspretzel.com');
    assert.equal(skipReason(message, config, sampleState().accounts.get('acct-venue')), null);
  });
});
