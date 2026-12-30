import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { replayCrm } from '../src/crm-state.js';
import { nextBusinessDay } from '../src/dates.js';
import {
  TASK_FOLLOW_UP,
  TASK_NUDGE,
  TASK_SAMPLES,
  TYPE_FOLLOW_UP,
  TYPE_SAMPLES,
  nudgeActions,
  openTaskOfType,
  taskHasIntent,
  taskTypeOf,
  tasksForInboundProspectReply,
} from '../src/tasks.js';
import { sampleState, testConfig } from './helpers.js';

describe('auto tasks', () => {
  const config = testConfig();

  it('creates Follow up due the next business day for a prospect reply', () => {
    const state = sampleState();
    const friday = new Date('2026-12-18T18:00:00Z'); // Friday in Denver
    const actions = tasksForInboundProspectReply({
      state,
      account: state.accounts.get('acct-venue'),
      comm: { direction: 'in', subject: 'Thanks', snippet: 'Sounds good' },
      config,
      now: friday,
    });
    const follow = actions.find((a) => a.description === TASK_FOLLOW_UP);
    assert.ok(follow);
    assert.equal(follow.dueDate, nextBusinessDay('2026-12-18'));
    assert.equal(follow.dueDate, '2026-12-21');
    assert.equal(follow.repId, '4569');
    assert.equal(follow.type, TYPE_FOLLOW_UP);
  });

  it('creates Send samples when the reply asks for samples', () => {
    const state = sampleState();
    const actions = tasksForInboundProspectReply({
      state,
      account: state.accounts.get('acct-venue'),
      comm: { direction: 'in', subject: 'Samples?', snippet: 'Can you send samples this week?' },
      config,
      now: new Date('2026-12-29T18:00:00Z'),
    });
    const samples = actions.find((a) => a.description === TASK_SAMPLES);
    assert.ok(samples);
    assert.equal(samples.type, TYPE_SAMPLES);
  });

  it('does not duplicate an open task of the same type', () => {
    const state = sampleState();
    state.tasks.set('t1', {
      id: 't1',
      accountId: 'acct-venue',
      description: 'Follow up',
      done: 'false',
    });
    const actions = tasksForInboundProspectReply({
      state,
      account: state.accounts.get('acct-venue'),
      comm: { direction: 'in', subject: 'Hi', snippet: 'Checking in' },
      config,
    });
    assert.equal(actions.some((a) => a.description === TASK_FOLLOW_UP), false);
    assert.ok(openTaskOfType(state, 'acct-venue', TASK_FOLLOW_UP));
  });

  it('creates a Nudge after 3 business days with no reply, and closes it when a reply arrives', () => {
    const state = replayCrm([
      {
        action: 'create_account',
        id: 'acct-venue',
        name: 'Hopkins',
        status: 'prospect',
        contactEmail: 'cole@hopkinsbrewing.com',
        repId: '4569',
      },
      {
        action: 'log_comm',
        id: 'c-out',
        accountId: 'acct-venue',
        type: 'email',
        date: '2026-12-22',
        direction: 'out',
        subject: 'Checking in',
      },
    ]);
    const nudges = nudgeActions({
      state, config, now: new Date('2026-12-28T18:00:00Z'),
    });
    assert.equal(nudges.length, 1);
    assert.equal(nudges[0].description, TASK_NUDGE);
    assert.equal(nudges[0].type, 'nudge');

    state.tasks.set(nudges[0].id, nudges[0]);
    const close = tasksForInboundProspectReply({
      state,
      account: state.accounts.get('acct-venue'),
      comm: { direction: 'in', subject: 'Re: Checking in', snippet: 'Yes' },
      config,
      now: new Date('2026-12-28T19:00:00Z'),
    });
    assert.ok(close.some((a) => a.action === 'update_task' && a.done === 'true'));
  });

  it('does not nudge active customers', () => {
    const state = sampleState();
    state.comms.push({
      action: 'log_comm',
      id: 'x',
      accountId: 'acct-gmail',
      type: 'email',
      date: '2026-12-20',
      direction: 'out',
    });
    const nudges = nudgeActions({
      state, config, now: new Date('2026-12-29T18:00:00Z'),
    });
    assert.equal(nudges.some((n) => n.accountId === 'acct-gmail'), false);
  });

  it('treats Emery free-form FU and sample names as the same intent', () => {
    assert.equal(taskHasIntent({ description: 'FU - Samples' }, TYPE_FOLLOW_UP), true);
    assert.equal(taskHasIntent({ description: 'FU - Samples' }, TYPE_SAMPLES), true);
    assert.equal(taskHasIntent({ description: 'FU' }, TYPE_FOLLOW_UP), true);
    assert.equal(taskHasIntent({ description: 'Follow up w/ Scott' }, TYPE_FOLLOW_UP), true);
    assert.equal(taskHasIntent({ description: 'FFU - No response' }, TYPE_FOLLOW_UP), true);
    assert.equal(taskHasIntent({ description: 'Sample drop' }, TYPE_SAMPLES), true);
    assert.equal(taskHasIntent({ description: 'Samples Drop off date?' }, TYPE_SAMPLES), true);
    assert.equal(taskHasIntent({ description: 'Get warmer' }, TYPE_FOLLOW_UP), false);
    assert.equal(taskTypeOf({ type: 'follow_up', description: 'Anything' }), TYPE_FOLLOW_UP);
  });

  it('does not create Follow up or Send samples when a matching open FU/sample task exists', () => {
    const state = sampleState();
    state.tasks.set('t-fu', {
      id: 't-fu',
      accountId: 'acct-venue',
      description: 'FU - Samples',
      done: 'false',
    });
    const actions = tasksForInboundProspectReply({
      state,
      account: state.accounts.get('acct-venue'),
      comm: { direction: 'in', subject: 'Samples?', snippet: 'Can you send samples?' },
      config,
    });
    assert.equal(actions.some((a) => a.description === TASK_FOLLOW_UP), false);
    assert.equal(actions.some((a) => a.description === TASK_SAMPLES), false);
  });

  it('does not treat an out-of-office reply as the last inbound email for a nudge', () => {
    const state = replayCrm([
      {
        action: 'create_account',
        id: 'acct-venue',
        name: 'Hopkins',
        status: 'prospect',
        contactEmail: 'cole@hopkinsbrewing.com',
        repId: '4569',
      },
      {
        action: 'log_comm',
        id: 'c-out',
        accountId: 'acct-venue',
        type: 'email',
        date: '2026-12-22',
        direction: 'out',
        subject: 'Checking in',
      },
      {
        action: 'log_comm',
        id: 'c-ooo',
        accountId: 'acct-venue',
        type: 'email',
        date: '2026-12-23',
        direction: 'in',
        subject: 'Re: Checking in',
        snippet: 'I am out of the office until January 5',
        intent: 'ooo',
      },
    ]);
    const nudges = nudgeActions({
      state, config, now: new Date('2026-12-28T18:00:00Z'),
    });
    assert.equal(nudges.length, 1);
    assert.equal(nudges[0].description, TASK_NUDGE);
  });

  it('never nudges an account noted as a likely duplicate', () => {
    const state = replayCrm([
      {
        action: 'create_account',
        id: 'acct-dup',
        name: 'Twisted Sugar Syracuse',
        status: 'prospect',
        notes: 'Likely duplicate of Twisted Sugar - West Point',
        contactEmail: 'syracuse@twistedsugar.com',
        repId: '4569',
      },
      {
        action: 'log_comm',
        id: 'c-out',
        accountId: 'acct-dup',
        type: 'email',
        date: '2026-12-22',
        direction: 'out',
        subject: 'Checking in',
      },
    ]);
    const nudges = nudgeActions({
      state, config, now: new Date('2026-12-28T18:00:00Z'),
    });
    assert.equal(nudges.length, 0);
  });

  it('does not nudge after a clear decline', () => {
    const state = replayCrm([
      {
        action: 'create_account',
        id: 'acct-venue',
        name: 'Meadowlark',
        status: 'prospect',
        contactEmail: 'hello@meadowlark.example',
        repId: '4569',
      },
      {
        action: 'log_comm',
        id: 'c-out',
        accountId: 'acct-venue',
        type: 'email',
        date: '2026-12-20',
        direction: 'out',
        subject: 'Pretzels',
      },
      {
        action: 'log_comm',
        id: 'c-in',
        accountId: 'acct-venue',
        type: 'email',
        date: '2026-12-21',
        direction: 'in',
        subject: 'Re: Pretzels',
        snippet: 'not interested',
      },
      {
        action: 'log_comm',
        id: 'c-out-2',
        accountId: 'acct-venue',
        type: 'email',
        date: '2026-12-22',
        direction: 'out',
        subject: 'Checking in',
      },
    ]);
    const nudges = nudgeActions({
      state, config, now: new Date('2026-12-28T18:00:00Z'),
    });
    assert.equal(nudges.length, 0);
  });

  it('does not nudge an account whose outreach bounced', () => {
    const state = replayCrm([
      {
        action: 'create_account', id: 'acct-bounce', name: 'Prost Fixture', status: 'prospect', contactEmail: 'info@bounce.example', repId: '4569',
      },
      {
        action: 'log_comm', id: 'c-out', accountId: 'acct-bounce', type: 'email', date: '2026-12-20', direction: 'out', subject: 'Pretzels',
      },
      {
        action: 'log_comm', id: 'c-bad', accountId: 'acct-bounce', type: 'email', date: '2026-12-21', direction: 'in', summary: 'bad email', badEmail: 'true',
      },
    ]);
    const nudges = nudgeActions({
      state, config, now: new Date('2026-12-28T18:00:00Z'),
    });
    assert.equal(nudges.length, 0);
  });

  it('does not nudge when a reply landed on another account with the same domain', () => {
    const state = replayCrm([
      {
        action: 'create_account', id: 'acct-tf', name: 'TF Fixture', status: 'prospect', contactEmail: 'britt@sharedbrew.example', repId: '4569', notes: 'Likely duplicate of Templin Fixture',
      },
      {
        action: 'create_account', id: 'acct-templin', name: 'Templin Fixture', status: 'active', contactEmail: 'jamie@sharedbrew.example', repId: '4569',
      },
      {
        action: 'log_comm', id: 'c-out', accountId: 'acct-tf', type: 'email', date: '2026-12-10', direction: 'out', subject: 'Pretzels',
      },
      {
        action: 'log_comm', id: 'c-in', accountId: 'acct-templin', type: 'email', date: '2026-12-11', direction: 'in', subject: 'Re: Pretzels', snippet: 'That works for me',
      },
    ]);
    const nudges = nudgeActions({
      state, config, now: new Date('2026-12-28T18:00:00Z'),
    });
    assert.equal(nudges.some((n) => n.accountId === 'acct-tf'), false);
  });

  it('still nudges when an unrelated account on gmail, sodexo, or a franchise domain replied', () => {
    const rows = [];
    const pairs = [
      ['gmail.com', 'brewskisbooking'],
      ['sodexo.com', 'northwest.dining'],
      ['aramark.com', 'uccs.dining'],
      ['twistedsugar.com', 'cottonwood'],
      ['ssprd.org', 'family.sports'],
      ['example.edu', 'campus.dining'],
    ];
    pairs.forEach(([domain, local], i) => {
      rows.push({
        action: 'create_account', id: `acct-a${i}`, name: `Quiet Prospect ${i}`, status: 'prospect', contactEmail: `${local}@${domain}`, repId: '4569',
      });
      rows.push({
        action: 'create_account', id: `acct-b${i}`, name: `Other Business ${i}`, status: 'prospect', contactEmail: `other${i}@${domain}`, repId: '4569',
      });
      rows.push({
        action: 'log_comm', id: `c-out${i}`, accountId: `acct-a${i}`, type: 'email', date: '2026-12-10', direction: 'out', subject: 'Pretzels',
      });
      rows.push({
        action: 'log_comm', id: `c-in${i}`, accountId: `acct-b${i}`, type: 'email', date: '2026-12-12', direction: 'in', subject: 'Re: Pretzels', snippet: 'Sounds good, send samples',
      });
    });
    const nudges = nudgeActions({
      state: replayCrm(rows), config, now: new Date('2026-12-28T18:00:00Z'),
    });
    pairs.forEach((_, i) => {
      assert.equal(nudges.some((n) => n.accountId === `acct-a${i}`), true, `acct-a${i} should still be nudged`);
    });
  });

  it('does not nudge when the account already has an open FU task', () => {
    const state = replayCrm([
      {
        action: 'create_account',
        id: 'acct-venue',
        name: 'Hopkins',
        status: 'prospect',
        contactEmail: 'cole@hopkinsbrewing.com',
        repId: '4569',
      },
      {
        action: 'log_comm',
        id: 'c-out',
        accountId: 'acct-venue',
        type: 'email',
        date: '2026-12-22',
        direction: 'out',
        subject: 'Checking in',
      },
      {
        action: 'create_task',
        id: 't-fu',
        accountId: 'acct-venue',
        description: 'FU on last email',
        done: 'false',
      },
    ]);
    const nudges = nudgeActions({
      state, config, now: new Date('2026-12-28T18:00:00Z'),
    });
    assert.equal(nudges.length, 0);
  });
});
