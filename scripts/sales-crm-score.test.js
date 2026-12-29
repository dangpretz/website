/* eslint-env node */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  guessVenueType, hotLeads, isLocalAccount, scoreAccount, seasonalBoost,
} from './sales-crm-score.js';

describe('lead score', () => {
  it('guesses venue type from the account name', () => {
    assert.equal(guessVenueType('Park City Ski Resort'), 'ski');
    assert.equal(guessVenueType('Hopkins Brewing'), 'brewery');
    assert.equal(guessVenueType('Gaylord Pacific Resort and Convention Center'), 'other');
    assert.equal(guessVenueType('Snowbird'), 'ski');
    const gaylord = scoreAccount({
      id: 'g',
      name: 'Gaylord Pacific Resort and Convention Center',
      status: 'prospect',
    }, { today: '2026-12-29', comms: [] });
    assert.equal(gaylord.venueType, 'other');
    assert.equal(gaylord.chips.includes('Ski resort'), false);
    assert.equal(gaylord.chips.includes('In season'), false);
  });

  it('treats Salt Lake and Provo addresses as local', () => {
    assert.equal(isLocalAccount({ address: '352 W 600 S, Salt Lake City, UT 84101' }), true);
    assert.equal(isLocalAccount({ address: '1 Center St, Provo, UT 84601' }), true);
    assert.equal(isLocalAccount({ address: '100 Main, Denver, CO 80202' }), false);
    assert.equal(isLocalAccount({ address: 'Denver', localOverride: 'local' }), true);
  });

  it('boosts ski resorts in winter and universities in August', () => {
    assert.equal(seasonalBoost('ski', '2026-12-29'), true);
    assert.equal(seasonalBoost('ski', '2026-06-01'), false);
    assert.equal(seasonalBoost('university', '2026-08-15'), true);
  });

  it('scores a local ski prospect with a recent reply above a cold out-of-area cafe', () => {
    const ski = scoreAccount({
      id: 's', name: 'Alta Ski', address: 'Alta, UT 84092', venueType: 'ski', estVolume: 'L', status: 'prospect',
    }, {
      today: '2026-12-29',
      comms: [{
        accountId: 's', date: '2026-12-28', direction: 'in', summary: 'What is pricing?',
      }],
    });
    const cafe = scoreAccount({
      id: 'c', name: 'Corner Cafe', address: 'Denver, CO 80202', venueType: 'cafe', estVolume: 'S', status: 'prospect',
    }, { today: '2026-12-29', comms: [] });
    assert.ok(ski.score > cafe.score);
    assert.ok(ski.chips.includes('Local delivery'));
    assert.ok(ski.score <= 100);
  });

  it('applies an accepted score bump and stays within 0-100', () => {
    const base = scoreAccount({
      id: 's', name: 'Alta Ski', address: 'Alta, UT 84092', venueType: 'ski', estVolume: 'L', status: 'prospect',
    }, { today: '2026-12-29', comms: [] });
    const bumped = scoreAccount({
      id: 's', name: 'Alta Ski', address: 'Alta, UT 84092', venueType: 'ski', estVolume: 'L', status: 'prospect', scoreBump: '8',
    }, { today: '2026-12-29', comms: [] });
    assert.equal(bumped.score, Math.min(100, base.score + 8));
  });

  it('returns the top hot leads by score', () => {
    const accounts = [
      {
        id: '1', name: 'Alta Ski', address: 'Alta UT 84092', status: 'prospect', repId: '4569',
      },
      {
        id: '2', name: 'Lost Cafe', address: 'SLC 84101', status: 'lost', repId: '4569',
      },
    ];
    const hot = hotLeads(accounts, [], { today: '2026-12-29', isAdmin: true });
    assert.equal(hot.length, 1);
    assert.equal(hot[0].account.id, '1');
  });
});
