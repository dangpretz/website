/* eslint-env node */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildEmeryDigest, buildWeeklyDigest, renderEmeryText, renderWeeklyText,
} from './sales-crm-digest.js';
import {
  assertSalesCrmLoaded, replaySalesCrm, staffTokenFromAuthBody, unwrapLogRows,
} from './sales-crm-log.js';
import { resolveRepIds } from './sales-crm-rep.js';

const logs = [
  {
    action: 'create_account',
    id: 'ski',
    name: 'Alta Ski',
    status: 'prospect',
    address: 'Alta, UT 84092',
    venueType: 'ski',
    estVolume: 'L',
    repId: '4569',
    timeStamp: '2026-12-20T18:00:00Z',
  },
  {
    action: 'create_account',
    id: 'brew',
    name: 'Hopkins Brewing',
    status: 'contacted',
    address: 'Salt Lake City, UT 84101',
    venueType: 'brewery',
    estVolume: 'M',
    repId: '4569',
    timeStamp: '2026-12-28T18:00:00Z',
  },
  {
    action: 'update_account',
    id: 'brew',
    name: 'Hopkins Brewing',
    status: 'engaged',
    timeStamp: '2026-12-28T19:00:00Z',
  },
  {
    action: 'create_account',
    id: 'hop',
    name: 'Active Hop',
    status: 'active',
    address: 'Salt Lake City, UT 84101',
    repId: '4569',
    timeStamp: '2026-11-01T18:00:00Z',
  },
  {
    action: 'log_comm',
    id: 'c1',
    accountId: 'ski',
    type: 'email',
    date: '2026-12-28',
    direction: 'in',
    summary: 'What is pricing?',
    repId: '4569',
  },
  {
    action: 'create_task',
    id: 't1',
    accountId: 'ski',
    description: 'Follow up',
    dueDate: '2026-12-28',
    done: 'false',
    repId: '4569',
    snoozeCount: '1',
    originalDueDate: '2026-12-20',
  },
  {
    action: 'create_task',
    id: 't2',
    accountId: 'ski',
    description: 'How did the samples go?',
    dueDate: '2026-12-29',
    done: 'false',
    type: 'sample_followup',
    repId: '4569',
  },
  {
    action: 'log_sample',
    id: 's1',
    accountId: 'ski',
    product: 'Pretzel',
    dateSent: '2026-12-26',
    repId: '4569',
  },
  {
    action: 'update_task',
    id: 't9',
    accountId: 'brew',
    description: 'Call',
    dueDate: '2026-12-27',
    done: 'true',
    repId: '4569',
    timeStamp: '2026-12-27T18:00:00Z',
  },
];

const plannerLogs = [
  {
    action: 'create',
    deliveryId: 'd1',
    customer: 'Active Hop',
    date: '2026-11-01',
    status: 'delivered',
    lineItems: '[{"sku":"7oz plain","quantity":4}]',
  },
  {
    action: 'create',
    deliveryId: 'd2',
    customer: 'Active Hop',
    date: '2026-11-15',
    status: 'delivered',
    lineItems: '[{"sku":"7oz plain","quantity":4}]',
  },
  {
    action: 'create',
    deliveryId: 'd3',
    customer: 'Active Hop',
    date: '2026-11-29',
    status: 'delivered',
    lineItems: '[{"sku":"7oz plain","quantity":4}]',
  },
];

describe('crm digests', () => {
  it('builds Emery top 10 with chips, next action, and due tasks', () => {
    const digest = buildEmeryDigest({ logs, plannerLogs, today: '2026-12-29' });
    assert.equal(digest.top[0].name, 'Alta Ski');
    assert.ok(digest.top[0].chips.includes('Asked pricing'));
    assert.ok(digest.top[0].tasks.some((t) => t.overdue && t.snoozed));
    assert.equal(digest.sampleFollowups.length, 1);
    assert.ok(digest.reorderOverdue.some((f) => f.account === 'Active Hop'));
    assert.ok(digest.upsell.some((f) => f.account === 'Active Hop'));
    const text = renderEmeryText(digest);
    assert.match(text, /Alta Ski/);
    assert.match(text, /How did the samples go/);
  });

  it('builds a weekly summary from log counts only', () => {
    const digest = buildWeeklyDigest({ logs, plannerLogs, today: '2026-12-29' });
    assert.equal(digest.touches, 1);
    assert.equal(digest.newAccounts.includes('Hopkins Brewing'), true);
    assert.equal(digest.stageMoves.some((m) => m.name === 'Hopkins Brewing' && m.to === 'engaged'), true);
    assert.equal(digest.samples[0].followUp.includes('follow-up open'), true);
    assert.equal(digest.tasksCompleted, 1);
    assert.ok(digest.emeryActivity >= 1);
    assert.ok(digest.notes.every((n) => !/about|maybe|probably/i.test(n)));
    const text = renderWeeklyText(digest);
    assert.match(text, /Touches logged: 1/);
  });

  it('replays a wrapped live-shaped log and rejects an empty account load', () => {
    const wrapped = {
      rows: [
        {
          action: 'create_account',
          id: 'acct-1',
          name: 'Hopkins Brewing',
          status: 'prospect',
          repId: '4569',
          contactEmail: 'cole@hopkinsbrewing.com',
          timeStamp: '2026-12-01T18:00:00.000Z',
        },
        {
          action: 'create_task',
          id: 'task-1',
          accountId: 'acct-1',
          description: 'Follow up',
          dueDate: '2026-12-28',
          done: 'false',
          priority: 'high',
          repId: '4569',
          timeStamp: '2026-12-27T18:00:00.000Z',
        },
        {
          action: 'update_task',
          id: 'task-1',
          dueDate: '2026-12-29',
          done: 'false',
          timeStamp: '2026-12-28T18:00:00.000Z',
        },
      ],
    };
    assert.equal(unwrapLogRows(wrapped).length, 3);
    const state = replaySalesCrm(wrapped);
    assert.equal(state.accounts.size, 1);
    assert.equal(state.accounts.get('acct-1').name, 'Hopkins Brewing');
    assert.equal(state.tasks.get('task-1').dueDate, '2026-12-29');
    assert.equal(state.tasks.get('task-1').description, 'Follow up');
    const digest = buildEmeryDigest({
      logs: wrapped,
      plannerLogs: { rows: [] },
      today: '2026-12-29',
    });
    assert.equal(digest.top.length, 1);
    assert.equal(digest.top[0].name, 'Hopkins Brewing');
    assert.equal(staffTokenFromAuthBody({ ok: true, token: 'abc', staffRef: '4569' }), 'abc');
    assert.throws(() => assertSalesCrmLoaded({ rows: [] }), /0 rows/);
    assert.throws(() => assertSalesCrmLoaded({ error: 'unauthorized' }), /0 rows/);
  });

  it('treats Emery legacy and staff ids as the same rep', () => {
    const staff = [{
      action: 'set_staff',
      code: '4569',
      staffRef: 'sr_08caac7f3fb0bfa6a43a',
      email: 'emery@dangerouspretzel.com',
      name: 'Emery',
    }];
    const ids = resolveRepIds(staff);
    assert.ok(ids.includes('4569'));
    assert.ok(ids.includes('sr_08caac7f3fb0bfa6a43a'));
    const digest = buildEmeryDigest({
      logs: [{
        action: 'create_account',
        id: 'brew',
        name: 'Hopkins Brewing',
        status: 'prospect',
        address: 'Salt Lake City, UT 84101',
        repId: 'sr_08caac7f3fb0bfa6a43a',
      }],
      plannerLogs: [],
      today: '2026-12-29',
      repIds: ids,
    });
    assert.equal(digest.top.length, 1);
    assert.equal(digest.top[0].name, 'Hopkins Brewing');
  });

  it('falls back to the latest Emery Gray staff row when the directory has no email', () => {
    const staff = [
      {
        action: 'set_staff',
        code: 'sr_old',
        name: 'Emery Gray',
        isManager: 'false',
        links: 'sales-crm',
      },
      {
        action: 'set_staff',
        code: 'sr_08caac7f3fb0bfa6a43a',
        name: 'Emery Gray',
        isManager: 'false',
        links: 'sales-crm',
      },
      { action: 'delete_staff', code: 'sr_old' },
    ];
    const ids = resolveRepIds(staff);
    assert.ok(ids.includes('4569'));
    assert.ok(ids.includes('sr_08caac7f3fb0bfa6a43a'));
    assert.equal(ids.includes('sr_old'), false);
    const digest = buildEmeryDigest({
      logs: [{
        action: 'create_account',
        id: 'brew',
        name: 'Hopkins Brewing',
        status: 'prospect',
        address: 'Salt Lake City, UT 84101',
        repId: 'sr_08caac7f3fb0bfa6a43a',
      }],
      plannerLogs: [],
      today: '2026-12-29',
      repIds: ids,
    });
    assert.equal(digest.top.length, 1);
  });
});
