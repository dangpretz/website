import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildMatchIndex, matchAccount, skipDomainMatch } from '../src/match.js';
import { processMessage } from '../src/process.js';
import { applyProposed, replayCrm } from '../src/crm-state.js';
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

  it('keeps later thread and References messages on the account already logged', () => {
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
    const first = processMessage({
      raw: gmailRaw({
        id: 'm-first',
        threadId: 't-sticky',
        from: 'Michele Manning <michele@stateroom.example>',
        subject: 'Commonwealth Room samples',
        snippet: 'Please send samples for the Commonwealth Room.',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state: rooms,
      config,
    });
    assert.equal(first.actions.find((a) => a.action === 'log_comm').accountId, 'acct-common');
    applyProposed(rooms, first.actions);

    const later = processMessage({
      raw: gmailRaw({
        id: 'm-later',
        threadId: 't-sticky',
        from: 'Michele Manning <michele@stateroom.example>',
        subject: 'Re: Commonwealth Room samples',
        snippet: 'Can you send pricing too?',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state: rooms,
      config,
    });
    assert.equal(later.skipped, null);
    assert.deepEqual(
      later.actions.filter((a) => a.action === 'log_comm').map((a) => a.accountId),
      ['acct-common'],
    );

    const referenced = processMessage({
      raw: gmailRaw({
        id: 'm-ref',
        threadId: 't-other',
        from: 'Michele Manning <michele@stateroom.example>',
        subject: 'Pretzel pricing',
        snippet: 'Following up on pricing.',
        extraHeaders: [{ name: 'References', value: '<m-first@mail.example>' }],
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state: rooms,
      config,
    });
    assert.equal(referenced.skipped, null);
    assert.equal(referenced.actions.find((a) => a.action === 'log_comm').accountId, 'acct-common');
  });

  it('does not fan out an address on more than two accounts or on duplicate accounts', () => {
    const many = replayCrm([
      {
        action: 'create_account', id: 'a1', name: 'North Hall', status: 'prospect', repId: '4569',
      },
      {
        action: 'create_account', id: 'a2', name: 'South Hall', status: 'prospect', repId: '4569',
      },
      {
        action: 'create_account', id: 'a3', name: 'West Hall', status: 'prospect', repId: '4569',
      },
      {
        action: 'create_contact', id: 'c1', accountId: 'a1', name: 'Sam', email: 'sam@halls.example',
      },
      {
        action: 'create_contact', id: 'c2', accountId: 'a2', name: 'Sam', email: 'sam@halls.example',
      },
      {
        action: 'create_contact', id: 'c3', accountId: 'a3', name: 'Sam', email: 'sam@halls.example',
      },
    ]);
    const skipped = processMessage({
      raw: gmailRaw({
        from: 'Sam <sam@halls.example>',
        subject: 'Pretzel pricing',
        snippet: 'Can you send pricing?',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state: many,
      config,
    });
    assert.equal(skipped.skipped, 'ambiguous-account');

    const named = processMessage({
      raw: gmailRaw({
        id: 'm-named',
        from: 'Sam <sam@halls.example>',
        subject: 'West Hall pricing',
        snippet: 'Can you send pricing for West Hall?',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state: many,
      config,
    });
    assert.equal(named.skipped, null);
    assert.equal(named.actions.find((a) => a.action === 'log_comm').accountId, 'a3');

    const dups = replayCrm([
      {
        action: 'create_account', id: 'h1', name: 'Huntsman Center', status: 'prospect', notes: 'possible duplicate', repId: '4569',
      },
      {
        action: 'create_account', id: 'h2', name: 'Huntsman Center', status: 'prospect', repId: '4569',
      },
      {
        action: 'create_contact', id: 'hc1', accountId: 'h1', name: 'Pat', email: 'pat@huntsman.example',
      },
      {
        action: 'create_contact', id: 'hc2', accountId: 'h2', name: 'Pat', email: 'pat@huntsman.example',
      },
    ]);
    const dupSkip = processMessage({
      raw: gmailRaw({
        from: 'Pat <pat@huntsman.example>',
        subject: 'Pretzel pricing',
        snippet: 'Can you send pricing?',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state: dups,
      config,
    });
    assert.equal(dupSkip.skipped, 'ambiguous-account');
  });

  it('does not log billing mail, and still logs a sales reply that mentions an invoice', () => {
    const customers = replayCrm([
      {
        action: 'create_account', id: 'acct-roha', name: 'RoHa Brewing', status: 'active', contactEmail: 'hello@roha.example', repId: '4569',
      },
      {
        action: 'create_account', id: 'acct-hop', name: 'Hopkins Brewing', status: 'active', contactEmail: 'cole@hopkinsbrewing.com', repId: '4569',
      },
    ]);
    const invoice = processMessage({
      raw: gmailRaw({
        from: 'QuickBooks <invoice@quickbooks.com>',
        subject: 'Invoice 1842 from Dangerous Pretzel',
        snippet: 'Your invoice is ready.',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state: customers,
      config,
    });
    assert.equal(invoice.skipped, 'billing');
    assert.equal(invoice.actions.length, 0);

    const square = processMessage({
      raw: gmailRaw({
        id: 'm-square',
        from: 'Square <receipts@squareup.com>',
        subject: 'Payment receipt',
        snippet: 'Thank you for your payment.',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state: customers,
      config,
    });
    assert.equal(square.skipped, 'billing');

    const paid = processMessage({
      raw: gmailRaw({
        id: 'm-paid',
        from: 'RoHa <hello@roha.example>',
        subject: 'Re: last week',
        snippet: 'Payment received, thank you.',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state: customers,
      config,
    });
    assert.equal(paid.skipped, 'billing');

    const roha = processMessage({
      raw: gmailRaw({
        id: 'm-roha',
        from: 'RoHa <hello@roha.example>',
        subject: 'Saturday pretzel order',
        snippet: 'The invoice looked fine. Can we add two cases of pretzels?',
        body: 'The invoice looked fine. Can we add two cases of pretzels for Saturday?',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state: customers,
      config,
    });
    assert.equal(roha.skipped, null);
    assert.equal(roha.actions.find((a) => a.action === 'log_comm').accountId, 'acct-roha');

    const hopkins = processMessage({
      raw: gmailRaw({
        id: 'm-hop',
        from: 'Cole <cole@hopkinsbrewing.com>',
        subject: 'Samples this week',
        snippet: 'Please send samples. The last invoice was fine.',
        body: 'Please send samples. The last invoice was fine.',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state: customers,
      config,
    });
    assert.equal(hopkins.skipped, null);
    assert.equal(hopkins.actions.find((a) => a.action === 'log_comm').accountId, 'acct-hop');
  });

  it('logs an out-of-office reply on one account only', () => {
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
    const ooo = processMessage({
      raw: gmailRaw({
        from: 'Michele Manning <michele@stateroom.example>',
        subject: 'Out of office',
        snippet: 'I am away until January 5',
        extraHeaders: [{ name: 'Auto-Submitted', value: 'auto-replied' }],
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state: rooms,
      config,
    });
    assert.equal(ooo.skipped, null);
    assert.equal(ooo.actions.filter((a) => a.action === 'log_comm').length, 1);
  });

  it('logs human order replies in invoice threads and still skips pure invoice notices', () => {
    const orders = replayCrm([
      {
        action: 'create_account', id: 'acct-highland', name: 'Twisted Sugar Highland', status: 'active', contactEmail: 'calvin@highland.example', repId: '4569',
      },
      {
        action: 'create_account', id: 'acct-stg', name: 'St George', status: 'active', contactEmail: 'diane@stgeorge.example', repId: '4569',
      },
      {
        action: 'create_account', id: 'acct-herriman', name: 'Herriman', status: 'active', contactEmail: 'herriman@venue.example', repId: '4569',
      },
      {
        action: 'create_account', id: 'acct-brian', name: 'Brian Venue', status: 'prospect', contactEmail: 'brian@venue.example', repId: '4569',
      },
    ]);
    const cases = [
      {
        id: 'calvin',
        from: 'Calvin Hill <calvin@highland.example>',
        subject: 'Re: Invoice for Highland, Spanish Fork and Payson',
        snippet: 'Order for Highland, Spanish Fork and Payson. What delivery date can you do?',
        accountId: 'acct-highland',
      },
      {
        id: 'stg',
        from: 'Diane <diane@stgeorge.example>',
        subject: 'Re: Invoice',
        snippet: 'Pickup order for Derek. Can you seal the bags?',
        accountId: 'acct-stg',
      },
      {
        id: 'herriman',
        from: 'Herriman <herriman@venue.example>',
        subject: 'Re: Invoice Dec 16',
        snippet: 'Order a box of plain and a box of garlic parm. Is that available through Sysco?',
        accountId: 'acct-herriman',
      },
      {
        id: 'brian',
        from: 'Brian <brian@venue.example>',
        subject: 'Re: Invoice',
        snippet: 'Let me know when we can order from Sysco.',
        accountId: 'acct-brian',
      },
    ];
    cases.forEach((row) => {
      const result = processMessage({
        raw: gmailRaw({
          id: row.id,
          from: row.from,
          subject: row.subject,
          snippet: row.snippet,
          body: `${row.snippet}\n\nOn Tue, Dec 1, 2026, billing wrote:\n> Invoice 1842 is attached. Amount due.`,
        }),
        mailbox: 'emery@dangerouspretzel.com',
        state: orders,
        config,
      });
      assert.equal(result.skipped, null, row.id);
      assert.equal(result.actions.find((a) => a.action === 'log_comm').accountId, row.accountId);
    });

    const notice = processMessage({
      raw: gmailRaw({
        id: 'notice',
        from: 'QuickBooks <invoice@quickbooks.com>',
        subject: 'Invoice 2201',
        snippet: 'Your invoice is ready. Amount due.',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state: orders,
      config,
    });
    assert.equal(notice.skipped, 'billing');
  });

  it('does not treat a passing auto-reply mention or a normal reply as out of office', () => {
    const oooState = replayCrm([
      {
        action: 'create_account', id: 'acct-michele', name: 'The State Room', status: 'prospect', contactEmail: 'pat@venue.example', repId: '4569',
      },
      {
        action: 'create_account', id: 'acct-kylee', name: 'Kylee Venue', status: 'prospect', contactEmail: 'kylee@venue.example', repId: '4569',
      },
      {
        action: 'create_account', id: 'acct-tracy', name: 'Tracy Aviary', status: 'prospect', contactEmail: 'tracy@aviary.example', repId: '4569',
      },
    ]);
    const mention = processMessage({
      raw: gmailRaw({
        from: 'Pat <pat@venue.example>',
        subject: 'Re: Pretzels',
        snippet: "Michele's auto-reply sent me your way. Can we talk pricing?",
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state: oooState,
      config,
    });
    assert.equal(mention.skipped, null);
    assert.notEqual(mention.actions.find((a) => a.action === 'log_comm').intent, 'ooo');

    const kylee = processMessage({
      raw: gmailRaw({
        id: 'kylee',
        from: 'Kylee <kylee@venue.example>',
        subject: 'Re: Samples',
        snippet: 'lemme check in with our supply. Back soon',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state: oooState,
      config,
    });
    assert.equal(kylee.skipped, null);
    assert.notEqual(kylee.actions.find((a) => a.action === 'log_comm').intent, 'ooo');

    const tracy = processMessage({
      raw: gmailRaw({
        id: 'tracy',
        from: 'Tracy <tracy@aviary.example>',
        subject: 'Re: Pretzels',
        snippet: 'Can we meet next week to talk about pretzels?',
      }),
      mailbox: 'emery@dangerouspretzel.com',
      state: oooState,
      config,
    });
    assert.equal(tracy.skipped, null);
    assert.notEqual(tracy.actions.find((a) => a.action === 'log_comm').intent, 'ooo');
  });

  it('logs Drew West Point mail to Twisted Sugar West Point, not the Syracuse duplicate', () => {
    const sugar = replayCrm([
      {
        action: 'create_account',
        id: 'acct-syr',
        name: 'Twisted Sugar Syracuse',
        status: 'prospect',
        contactEmail: 'syracuse@twistedsugar.com',
        notes: 'Likely duplicate of Twisted Sugar - West Point',
        repId: '4569',
      },
      {
        action: 'create_account',
        id: 'acct-wp',
        name: 'Twisted Sugar - West Point',
        status: 'prospect',
        contactEmail: 'westpoint@twistedsugar.com',
        repId: '4569',
      },
    ]);
    const result = processMessage({
      raw: gmailRaw({
        from: 'Drew Sparks <drew@dangerouspretzel.com>',
        to: 'syracuse@twistedsugar.com',
        subject: 'Re: Pretzels this week for West Point?',
        snippet: 'Checking on pretzels this week for West Point.',
      }),
      mailbox: 'drew@dangerouspretzel.com',
      state: sugar,
      config,
    });
    assert.equal(result.skipped, null);
    assert.equal(result.actions.find((a) => a.action === 'log_comm').accountId, 'acct-wp');
  });

  it('logs a clear decline and does not create a Follow up task', () => {
    const declines = [
      ['Meadowlark', 'not interested'],
      ['Bananas', "we'll pass"],
      ['Howelsen', 'no thanks'],
      ['Stumptown', 'not at this time'],
      ['Maverick', 'we already have a vendor'],
      ['The Ruth', 'no thanks'],
      ['Parker Theatre', 'not interested'],
    ];
    declines.forEach(([name, phrase], i) => {
      const email = `buyer${i}@decline.example`;
      const declineState = replayCrm([
        {
          action: 'create_account',
          id: `acct-${i}`,
          name,
          status: 'prospect',
          contactEmail: email,
          repId: '4569',
        },
      ]);
      const result = processMessage({
        raw: gmailRaw({
          id: `dec-${i}`,
          from: `Buyer <${email}>`,
          subject: 'Re: Pretzels',
          snippet: phrase,
        }),
        mailbox: 'emery@dangerouspretzel.com',
        state: declineState,
        config,
      });
      assert.equal(result.skipped, null, name);
      assert.equal(result.actions.some((a) => a.action === 'log_comm'), true, name);
      assert.equal(result.actions.some((a) => a.action === 'create_task'), false, name);
    });
  });

  it('does not redirect on a venue name buried in another word or in quoted history', () => {
    const state2 = replayCrm([
      {
        action: 'create_account', id: 'acct-lab', name: 'The Lab', status: 'active', contactEmail: 'lab@example.com', repId: '4569',
      },
      {
        action: 'create_account', id: 'acct-sara', name: 'Twisted Sugar - Saratoga Springs', status: 'prospect', contactEmail: 'sara@twistedsugar.example', repId: '4569',
      },
    ]);
    const result = processMessage({
      raw: gmailRaw({
        from: 'Kelsey <sara@twistedsugar.example>',
        subject: 'Re: How are the twists doing?',
        snippet: 'They are selling well.',
        body: 'They are selling well.\n\nOn Mon, Drew wrote:\n> pretzels are available now',
      }),
      mailbox: 'drew@dangerouspretzel.com',
      state: state2,
      config,
    });
    assert.equal(result.skipped, null);
    assert.equal(result.actions.find((a) => a.action === 'log_comm').accountId, 'acct-sara');
  });

  it('logs a short thread reply and skips a plural invoice notice', () => {
    const herriman = replayCrm([
      {
        action: 'create_account', id: 'acct-her', name: 'Herriman Shop', status: 'prospect', contactEmail: 'shop@herriman.example', repId: '4569',
      },
      {
        action: 'log_comm', id: 'c-her', accountId: 'acct-her', type: 'email', date: '2026-12-22', direction: 'out', subject: 'Sysco availability', gmailThreadId: 't-her',
      },
    ]);
    const ack = processMessage({
      raw: gmailRaw({
        id: 'ack',
        threadId: 't-her',
        from: 'Shop <shop@herriman.example>',
        subject: 'Re: Dangerous Pretzel invoice #1422',
        snippet: 'Awesome, thanks for letting me know!',
        body: 'Awesome, thanks for letting me know!\n\nOn Wed, Drew wrote:\n> Sysco confirmed',
      }),
      mailbox: 'drew@dangerouspretzel.com',
      state: herriman,
      config,
    });
    assert.equal(ack.skipped, null);
    assert.equal(ack.actions.find((a) => a.action === 'log_comm').accountId, 'acct-her');
    assert.equal(ack.actions.some((a) => a.action === 'create_task'), false);

    const invoices = processMessage({
      raw: gmailRaw({
        id: 'invs',
        from: 'Drew Sparks <drew@dangerouspretzel.com>',
        to: 'shop@herriman.example',
        subject: 'Dangerous Pretzel invoices #1421 and #1428',
        snippet: 'Attached are the December invoices.',
        body: 'Hi, attached are the December invoices for the stores.',
      }),
      mailbox: 'drew@dangerouspretzel.com',
      state: herriman,
      config,
    });
    assert.equal(invoices.skipped, 'billing');
  });

  it('logs a timing reply on an invoice thread and flags a bounce as bad email', () => {
    const highland = replayCrm([
      {
        action: 'create_account', id: 'acct-high', name: 'Highland Shop', status: 'prospect', contactEmail: 'buyer@highland.example', repId: '4569',
      },
      {
        action: 'log_comm', id: 'c-high', accountId: 'acct-high', type: 'email', date: '2026-12-03', direction: 'in', subject: 'Re: invoices', gmailThreadId: 't-high',
      },
    ]);
    const timing = processMessage({
      raw: gmailRaw({
        id: 'timing',
        threadId: 't-high',
        from: 'Buyer <buyer@highland.example>',
        subject: 'Re: Dangerous Pretzel invoices #1385 and #1387 (paid)',
        snippet: 'If we can get them sooner that would be awesome.',
        body: 'If we can get them sooner that would be awesome.',
      }),
      mailbox: 'drew@dangerouspretzel.com',
      state: highland,
      config,
    });
    assert.equal(timing.skipped, null);
    assert.equal(timing.actions.find((a) => a.action === 'log_comm').accountId, 'acct-high');

    const bounceState = replayCrm([
      {
        action: 'create_account', id: 'acct-bounce', name: 'Bounce Shop', status: 'prospect', contactEmail: 'info@bounce.example', repId: '4569',
      },
    ]);
    const bounce = processMessage({
      raw: gmailRaw({
        id: 'bounce',
        from: 'Mail Delivery Subsystem <mailer-daemon@google.com>',
        to: 'drew@dangerouspretzel.com',
        subject: 'Delivery Status Notification (Failure)',
        snippet: 'Your message to info@bounce.example has been blocked.',
        body: 'Your message to info@bounce.example has been blocked.',
      }),
      mailbox: 'drew@dangerouspretzel.com',
      state: bounceState,
      config,
    });
    assert.equal(bounce.skipped, null);
    const flag = bounce.actions.find((a) => a.action === 'log_comm');
    assert.equal(flag.accountId, 'acct-bounce');
    assert.equal(flag.summary, 'bad email');
  });
});
