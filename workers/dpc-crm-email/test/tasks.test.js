import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { replayCrm } from '../src/crm-state.js';
import { nextBusinessDay } from '../src/dates.js';
import {
  TASK_FOLLOW_UP,
  TASK_NUDGE,
  TASK_SAMPLES,
  nudgeActions,
  openTaskOfType,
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
    assert.ok(actions.some((a) => a.description === TASK_SAMPLES));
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
});
