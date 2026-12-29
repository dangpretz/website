/* eslint-env node */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  activeCareFlags, hasOpenSampleFollowup, pendingReplySuggestions, sampleFollowupTask,
} from './sales-crm-care.js';
import {
  DEFAULT_TEMPLATES, templateHasBannedOffer,
} from './sales-crm-templates.js';
import { hasSeenTour, markTourSeen, tourStorageKey } from './sales-crm-tour.js';

describe('sample follow-up and active care', () => {
  it('creates a how-did-samples-go task four days later', () => {
    const task = sampleFollowupTask({
      accountId: 'a1', fromDate: '2026-12-29', repId: '4569', nowIso: '2026-12-29T18:00:00Z',
    });
    assert.equal(task.dueDate, '2027-01-02');
    assert.equal(task.description, 'How did the samples go?');
  });

  it('dedupes an open sample follow-up on the same account', () => {
    const tasks = new Map([['t1', {
      id: 't1', accountId: 'a1', description: 'How did the samples go?', done: 'false',
    }]]);
    assert.equal(hasOpenSampleFollowup(tasks, 'a1'), true);
    assert.equal(hasOpenSampleFollowup(tasks, 'a2'), false);
  });

  it('flags reorder overdue and single-SKU upsell for Active accounts', () => {
    const deliveries = [
      {
        status: 'delivered', date: '2026-11-01', lineItems: '[{"sku":"7oz plain","quantity":10}]',
      },
      {
        status: 'delivered', date: '2026-11-15', lineItems: '[{"sku":"7oz plain","quantity":10}]',
      },
      {
        status: 'delivered', date: '2026-11-29', lineItems: '[{"sku":"7oz plain","quantity":10}]',
      },
    ];
    const flags = activeCareFlags({ status: 'active' }, deliveries, '2026-12-29');
    assert.ok(flags.some((f) => f.kind === 'reorder'));
    assert.ok(flags.some((f) => f.kind === 'upsell'));
  });

  it('lists unaccepted reply suggestions', () => {
    const comms = [
      {
        id: 'c1', accountId: 'a1', intent: 'pricing', suggestionAccepted: 'false',
      },
      {
        id: 'c2', accountId: 'a1', intent: 'samples', suggestionAccepted: 'true',
      },
    ];
    const pending = pendingReplySuggestions(comms, { isAdmin: true });
    assert.equal(pending.length, 1);
    assert.equal(pending[0].id, 'c1');
  });
});

describe('templates and tour storage', () => {
  it('keeps approved talking points and rejects bite offers', () => {
    assert.match(DEFAULT_TEMPLATES.pricing, /approved Sysco supplier/);
    assert.equal(templateHasBannedOffer(DEFAULT_TEMPLATES.samples), false);
    assert.equal(templateHasBannedOffer('Want some bites?'), true);
  });

  it('remembers the tour per version per user', () => {
    const store = {
      data: {},
      getItem(k) { return this.data[k] || null; },
      setItem(k, v) { this.data[k] = v; },
    };
    assert.equal(hasSeenTour('v1.14', '4569', store), false);
    markTourSeen('v1.14', '4569', store);
    assert.equal(hasSeenTour('v1.14', '4569', store), true);
    assert.equal(hasSeenTour('v1.14', '6647', store), false);
    assert.equal(tourStorageKey('v1.14', '4569'), 'crm-tour-seen:v1.14:4569');
  });
});
