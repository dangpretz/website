import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildMatchIndex, matchAccount, skipDomainMatch } from '../src/match.js';
import { processMessage } from '../src/process.js';
import { gmailRaw, sampleState, testConfig } from './helpers.js';

describe('matching', () => {
  const config = testConfig();
  const state = sampleState();
  const index = buildMatchIndex(state, config);

  it('matches a contact email before domain', () => {
    const hit = matchAccount('cole@hopkinsbrewing.com', index, config);
    assert.equal(hit.accountId, 'acct-venue');
    assert.equal(hit.via, 'email');
  });

  it('matches another address at the account domain', () => {
    const hit = matchAccount('buyer@hopkinsbrewing.com', index, config);
    assert.equal(hit.accountId, 'acct-venue');
    assert.equal(hit.via, 'domain');
  });

  it('does not domain-match freemail or shared operator domains', () => {
    assert.equal(skipDomainMatch('gmail.com', config), true);
    assert.equal(skipDomainMatch('levyrestaurants.com', config), true);
    assert.equal(matchAccount('other@gmail.com', index, config), null);
    assert.equal(matchAccount('chef@levyrestaurants.com', index, config), null);
  });

  it('still matches a freemail address exactly', () => {
    const hit = matchAccount('paxtonpub@gmail.com', index, config);
    assert.equal(hit.accountId, 'acct-gmail');
    assert.equal(hit.via, 'email');
  });

  it('parses Drew forwards to Emery and matches the original prospect', () => {
    const body = [
      'FYI',
      '---------- Forwarded message ---------',
      'From: Pat Buyer <pat@newvenue.com>',
      'Date: Mon, Dec 28, 2026',
      'Subject: Pretzels',
      'To: drew@dangerouspretzel.com',
    ].join('\n');
    const raw = gmailRaw({
      from: 'Drew Sparks <drew@dangerouspretzel.com>',
      to: 'emery@dangerouspretzel.com',
      subject: 'Fwd: Pretzels',
      body,
    });
    const result = processMessage({
      raw, mailbox: 'emery@dangerouspretzel.com', state, config,
    });
    assert.equal(result.skipped, null);
  });

  it('still parses a forward that went to an outside address', () => {
    const body = [
      'FYI',
      '---------- Forwarded message ---------',
      'From: Pat Buyer <pat@newvenue.com>',
      'Date: Mon, Dec 28, 2026',
      'Subject: Pretzels',
      'To: drew@dangerouspretzel.com',
    ].join('\n');
    const raw = gmailRaw({
      from: 'Drew Sparks <drew@dangerouspretzel.com>',
      to: 'pat@newvenue.com',
      subject: 'Fwd: Pretzels',
      body,
    });
    const result = processMessage({
      raw, mailbox: 'drew@dangerouspretzel.com', state, config,
    });
    assert.equal(result.skipped, null);
    const created = result.actions.find((a) => a.action === 'create_account');
    assert.ok(created);
    assert.equal(created.contactEmail, 'pat@newvenue.com');
    assert.equal(created.repId, '4569');
    const comm = result.actions.find((a) => a.action === 'log_comm');
    assert.equal(comm.direction, 'in');
    assert.equal(comm.auto, 'true');
  });
});
