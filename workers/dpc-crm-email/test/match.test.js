import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildMatchIndex, matchAccount, skipDomainMatch } from '../src/match.js';
import { processMessage } from '../src/process.js';
import { replayCrm } from '../src/crm-state.js';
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

  it('matches a shared-domain contact by the exact account email', () => {
    const shared = replayCrm([
      {
        action: 'create_account',
        id: 'acct-salt',
        name: 'Salt Palace',
        status: 'prospect',
        contactEmail: 'christian.long@sodexo.com',
        notes: 'Western Hunting thread',
        repId: '4569',
      },
      {
        action: 'create_contact',
        id: 'c-christian',
        accountId: 'acct-salt',
        name: 'Christian Long',
        email: 'christian.long@sodexo.com',
      },
    ]);
    const result = processMessage({
      raw: gmailRaw({
        from: 'Christian Long <christian.long@sodexo.com>',
        subject: 'Western Hunting / Salt Palace pretzels',
        snippet: 'Can we get pricing for Salt Palace?',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state: shared,
      config,
    });
    assert.equal(result.skipped, null);
    const comm = result.actions.find((a) => a.action === 'log_comm');
    assert.equal(comm.accountId, 'acct-salt');
    assert.equal(result.actions.some((a) => a.action === 'create_account'), false);
  });

  it('picks the venue named in the thread, or logs to both shared contacts', () => {
    const rooms = replayCrm([
      {
        action: 'create_account', id: 'acct-state', name: 'The State Room', status: 'prospect', repId: '4569',
      },
      {
        action: 'create_account', id: 'acct-common', name: 'Commonwealth Room', status: 'prospect', repId: '4569',
      },
      {
        action: 'create_contact', id: 'c-state', accountId: 'acct-state', name: 'Michele Manning', email: 'michele@stateroom.example',
      },
      {
        action: 'create_contact', id: 'c-common', accountId: 'acct-common', name: 'Michele Manning', email: 'michele@stateroom.example',
      },
    ]);
    const named = processMessage({
      raw: gmailRaw({
        from: 'Michele Manning <michele@stateroom.example>',
        subject: 'Commonwealth Room samples',
        snippet: 'Please send samples for the Commonwealth Room.',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state: rooms,
      config,
    });
    assert.equal(named.skipped, null);
    assert.equal(named.actions.find((a) => a.action === 'log_comm').accountId, 'acct-common');

    const both = processMessage({
      raw: gmailRaw({
        id: 'm-both',
        from: 'Michele Manning <michele@stateroom.example>',
        subject: 'Pretzel pricing',
        snippet: 'Can you send pricing?',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state: rooms,
      config,
    });
    assert.equal(both.skipped, null);
    const ids = both.actions.filter((a) => a.action === 'log_comm').map((a) => a.accountId).sort();
    assert.deepEqual(ids, ['acct-common', 'acct-state']);
  });

  it('matches alternate addresses saved in account notes', () => {
    const notesState = replayCrm([
      {
        action: 'create_account',
        id: 'acct-twisted',
        name: 'Twisted Sugar West Point',
        status: 'prospect',
        contactEmail: 'owner@twistedsugar.example',
        notes: 'Also writes from buyer.westpoint@twistedsugar.example',
        repId: '4569',
      },
      {
        action: 'create_account',
        id: 'acct-ice',
        name: 'Centennial Ice Arena',
        status: 'prospect',
        contactEmail: 'rink@centennial.example',
        notes: 'Alt: events@centennialice.example',
        repId: '4569',
      },
    ]);
    const twisted = processMessage({
      raw: gmailRaw({
        from: 'Buyer <buyer.westpoint@twistedsugar.example>',
        subject: 'Pretzel pricing',
        snippet: 'What is pricing?',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state: notesState,
      config,
    });
    assert.equal(twisted.skipped, null);
    assert.equal(twisted.actions.find((a) => a.action === 'log_comm').accountId, 'acct-twisted');
    const ice = processMessage({
      raw: gmailRaw({
        id: 'm-ice',
        from: 'Events <events@centennialice.example>',
        subject: 'Samples',
        snippet: 'Please send samples.',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state: notesState,
      config,
    });
    assert.equal(ice.skipped, null);
    assert.equal(ice.actions.find((a) => a.action === 'log_comm').accountId, 'acct-ice');
  });

  it('auto-creates a new prospect asking for pricing and refuses vendor, newsletter, and applicant mail', () => {
    const created = processMessage({
      raw: gmailRaw({
        from: 'Buyer <buyer@newarena.example>',
        subject: 'Pricing and samples',
        snippet: 'We are a venue buyer. Can you send pricing and samples?',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state,
      config,
    });
    assert.equal(created.skipped, null);
    assert.equal(created.actions.some((a) => a.action === 'create_account'), true);

    const vendor = processMessage({
      raw: gmailRaw({
        id: 'm-vendor',
        from: 'US Foods <orders@usfoods.com>',
        subject: 'Pricing and samples',
        snippet: 'Can you send pricing and samples?',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state,
      config,
    });
    assert.equal(vendor.skipped, 'vendor');

    const newsletter = processMessage({
      raw: gmailRaw({
        id: 'm-news',
        from: 'News <news@venueletter.example>',
        subject: 'Pricing and samples',
        snippet: 'Can you send pricing and samples?',
        extraHeaders: [{ name: 'List-Unsubscribe', value: '<mailto:u@x.com>' }],
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state,
      config,
    });
    assert.equal(newsletter.skipped, 'newsletter');

    const applicant = processMessage({
      raw: gmailRaw({
        id: 'm-app',
        from: 'Pat <pat@applicant.example>',
        subject: 'Job application',
        snippet: 'Please find my resume. I am an applicant.',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state,
      config,
    });
    assert.equal(applicant.skipped, 'applicant');
  });
});
