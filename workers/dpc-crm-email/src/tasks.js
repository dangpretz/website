import { SAMPLE_KEYWORDS } from './config.js';
import {
  addBusinessDays, businessDaysBetween, denverCalendarDate, nextBusinessDay,
} from './dates.js';
import { genId } from './parse.js';

export const TASK_FOLLOW_UP = 'Follow up';
export const TASK_SAMPLES = 'Send samples';
export const TASK_NUDGE = 'Nudge';

export function taskTypeOf(description) {
  const text = String(description || '').trim().toLowerCase();
  if (text === 'follow up' || text.startsWith('follow up')) return TASK_FOLLOW_UP;
  if (text === 'send samples' || text.startsWith('send samples')) return TASK_SAMPLES;
  if (text === 'nudge' || text.startsWith('nudge')) return TASK_NUDGE;
  return null;
}

export function openTaskOfType(state, accountId, type) {
  const tasks = [...state.tasks.values()];
  return tasks.find((task) => (
    task.accountId === accountId
    && String(task.done) !== 'true'
    && taskTypeOf(task.description) === type
  )) || null;
}

export function asksForSamples(subject, snippet) {
  const blob = `${subject || ''} ${snippet || ''}`.toLowerCase();
  return SAMPLE_KEYWORDS.some((kw) => blob.includes(kw));
}

function createTaskAction({
  accountId, description, dueDate, priority, repId, nowIso,
}) {
  return {
    action: 'create_task',
    id: genId(),
    accountId,
    description,
    dueDate,
    priority,
    done: 'false',
    repId,
    auto: 'true',
    timeStamp: nowIso,
  };
}

export function tasksForInboundProspectReply({
  state, account, comm, config, now = new Date(),
}) {
  const actions = [];
  if (!account || account.status !== 'prospect') return actions;
  if (comm.direction !== 'in') return actions;
  const today = denverCalendarDate(now);
  const nowIso = now.toISOString();

  if (!openTaskOfType(state, account.id, TASK_FOLLOW_UP)) {
    actions.push(createTaskAction({
      accountId: account.id,
      description: TASK_FOLLOW_UP,
      dueDate: nextBusinessDay(today),
      priority: 'high',
      repId: config.repId,
      nowIso,
    }));
  }

  const wantsSamples = asksForSamples(comm.subject, comm.snippet);
  if (wantsSamples && !openTaskOfType(state, account.id, TASK_SAMPLES)) {
    actions.push(createTaskAction({
      accountId: account.id,
      description: TASK_SAMPLES,
      dueDate: nextBusinessDay(today),
      priority: 'high',
      repId: config.repId,
      nowIso,
    }));
  }

  const nudge = openTaskOfType(state, account.id, TASK_NUDGE);
  if (nudge) {
    actions.push({
      ...nudge,
      action: 'update_task',
      done: 'true',
      auto: 'true',
      timeStamp: nowIso,
    });
  }
  return actions;
}

export function commsForAccount(state, accountId) {
  return state.comms
    .filter((c) => c.accountId === accountId && (c.type === 'email' || !c.type))
    .slice()
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))
      || String(a.timeStamp || '').localeCompare(String(b.timeStamp || '')));
}

export function nudgeActions({ state, config, now = new Date() }) {
  const today = denverCalendarDate(now);
  const nowIso = now.toISOString();
  const actions = [];

  state.accounts.forEach((account) => {
    if (account.status !== 'prospect') return;
    const comms = commsForAccount(state, account.id).filter((c) => c.direction === 'in' || c.direction === 'out');
    if (!comms.length) return;
    const last = comms[comms.length - 1];
    if (last.direction !== 'out') return;
    const lastDate = last.date || denverCalendarDate(new Date(last.timeStamp || now));
    if (businessDaysBetween(lastDate, today) < 3) return;
    if (openTaskOfType(state, account.id, TASK_NUDGE)) return;
    actions.push(createTaskAction({
      accountId: account.id,
      description: TASK_NUDGE,
      dueDate: addBusinessDays(today, 0) === today ? today : nextBusinessDay(today),
      priority: 'medium',
      repId: config.repId,
      nowIso,
    }));
  });

  return actions;
}
