/* eslint-env node */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  accountsSuggestedActive,
  canonicalStage,
  denverToday,
  findDuplicateAccounts,
  missingContactFields,
  preserveAccountNotes,
  sampleBoard,
  snoozeDueDate,
  todayQueue,
} from './sales-crm-workbench.js';

describe('sales crm workbench', () => {
  it('uses the America/Denver calendar day after 5pm Mountain', () => {
    // 2026-12-30 01:30 UTC is still 2026-12-29 evening in Denver (MST).
    assert.equal(denverToday(new Date('2026-12-30T01:30:00.000Z')), '2026-12-29');
  });

  it('maps old inactive status onto Lost / Not now', () => {
    assert.equal(canonicalStage('inactive'), 'lost');
    assert.equal(canonicalStage('prospect'), 'prospect');
    assert.equal(canonicalStage('engaged'), 'engaged');
  });

  it('flags missing contact email, name, and phone', () => {
    assert.deepEqual(missingContactFields({ contactEmail: '', contactName: 'A', contactPhone: '' }), ['email', 'phone']);
  });

  it('warns on duplicate name, email, or domain', () => {
    const accounts = [
      { id: '1', name: 'Slick City Action Park', contactEmail: '' },
      { id: '2', name: 'Hopkins', contactEmail: 'cole@hopkinsbrewing.com' },
    ];
    assert.equal(findDuplicateAccounts(accounts, { name: 'Slick City Action Park' }).length, 1);
    assert.equal(findDuplicateAccounts(accounts, { name: 'Other', contactEmail: 'pat@hopkinsbrewing.com' })[0].id, '2');
  });

  it('builds a today queue of overdue tasks, due-today tasks, and stale prospects', () => {
    const accounts = new Map([
      ['a1', {
        id: 'a1', name: 'Stale Co', status: 'prospect', repId: '4569',
      }],
      ['a2', {
        id: 'a2', name: 'Fresh Co', status: 'prospect', repId: '4569',
      }],
    ]);
    const tasks = new Map([
      ['t1', {
        id: 't1', accountId: 'a2', description: 'FU', dueDate: '2026-12-20', done: 'false',
      }],
      ['t2', {
        id: 't2', accountId: 'a2', description: 'Call', dueDate: '2026-12-29', done: 'false',
      }],
    ]);
    const comms = [{ accountId: 'a2', date: '2026-12-28' }];
    const queue = todayQueue({
      accounts, tasks, comms, today: '2026-12-29', repId: '4569', isAdmin: false,
    });
    assert.equal(queue.counts.overdue, 1);
    assert.equal(queue.counts.dueToday, 1);
    assert.equal(queue.stale.some((a) => a.id === 'a1'), true);
  });

  it('suggests Active for prospects with confirmed planner deliveries', () => {
    const accounts = [
      { id: 'p1', name: 'Alta', status: 'prospect' },
      { id: 'a1', name: 'Kiitos', status: 'active' },
    ];
    const deliveries = [
      { customer: 'Alta', status: 'delivered' },
      { customer: 'Kiitos', status: 'delivered' },
    ];
    const suggested = accountsSuggestedActive(accounts, deliveries, (n) => n);
    assert.deepEqual(suggested.map((a) => a.id), ['p1']);
  });

  it('feeds the sample board from sample tasks, drops, and logged samples', () => {
    const board = sampleBoard({
      accounts: new Map([['a1', { id: 'a1', name: 'Hopkins' }]]),
      tasks: new Map([['t1', {
        id: 't1', accountId: 'a1', description: 'Send Samples', done: 'false', dueDate: '2026-12-30',
      }]]),
      samples: [{
        id: 's1', accountId: 'a1', product: '7oz', quantity: '1', dateSent: '2026-12-20', outcome: 'liked',
      }],
      comms: [{
        id: 'c1', accountId: 'a1', type: 'sample-drop', date: '2026-12-21', summary: 'Dropped a case',
      }],
    });
    assert.equal(board.requested.length, 1);
    assert.equal(board.sent.length, 1);
    assert.equal(board.feedback.length, 1);
  });

  it('keeps existing notes when an edit omits the notes field', () => {
    assert.equal(preserveAccountNotes({ notes: 'Keep me' }, undefined), 'Keep me');
    assert.equal(preserveAccountNotes({ notes: 'Keep me' }, ''), '');
  });

  it('computes snooze dates from today', () => {
    assert.equal(snoozeDueDate('2026-12-29', '1d'), '2026-12-30');
    assert.equal(snoozeDueDate('2026-12-29', '3d'), '2027-01-01');
    assert.equal(snoozeDueDate('2026-12-29', '1w'), '2027-01-05');
    assert.equal(snoozeDueDate('2026-12-29', 'pick', '2027-02-01'), '2027-02-01');
  });
});
