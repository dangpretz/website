/* eslint-env node */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lookalikeProspects } from './sales-crm-lookalikes.js';

describe('lookalike leads', () => {
  it('ranks a prospect similar to a best Active customer and names the reasons', () => {
    const accounts = [
      {
        id: 'a1',
        name: 'Hopkins Brewing',
        status: 'active',
        venueType: 'brewery',
        estVolume: 'M',
        address: 'Salt Lake City, UT 84101',
      },
      {
        id: 'p1',
        name: 'New Brewery',
        status: 'prospect',
        venueType: 'brewery',
        estVolume: 'M',
        address: 'Ogden, UT 84401',
      },
      {
        id: 'p2',
        name: 'Corner Cafe',
        status: 'prospect',
        venueType: 'cafe',
        estVolume: 'S',
        address: 'Denver, CO 80202',
      },
    ];
    const deliveriesFor = (account) => (account.id === 'a1' ? [{
      status: 'delivered',
      date: '2026-12-01',
      lineItems: '[{"sku":"7oz plain","quantity":4}]',
    }] : []);
    const rows = lookalikeProspects(accounts, deliveriesFor);
    assert.equal(rows[0].account.id, 'p1');
    assert.equal(rows[0].similarTo, 'Hopkins Brewing');
    assert.ok(rows[0].reasons.some((r) => /same venue type/.test(r)));
    assert.ok(rows[0].reasons.some((r) => /Hopkins Brewing buys 7oz plain/.test(r)));
    assert.equal(rows.find((r) => r.account.id === 'p2'), undefined);
  });
});
