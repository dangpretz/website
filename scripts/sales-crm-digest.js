// Pure digest builders. The CLI reads live logs; tests pass fixtures.

import { resolveDeliveries, normalizeCustomerName } from './inventory.js';
import {
  canonicalStage, denverToday, originalDueDate, snoozeCount, todayQueue,
} from './sales-crm-workbench.js';
import { hotLeads, scoreAccount } from './sales-crm-score.js';
import {
  SAMPLE_FOLLOWUP_DESC, activeCareFlags, hasOpenSampleFollowup,
} from './sales-crm-care.js';

export const EMERY_REP_ID = '4569';
export const DPC_LOG_ORIGIN = 'https://dpc-log.drew-f39.workers.dev';
export const STAFF_AUTH_ORIGIN = 'https://www.dangerouspretzel.com';

export function replaySalesCrm(logs) {
  const accounts = new Map();
  const tasks = new Map();
  const comms = [];
  const samples = [];
  (Array.isArray(logs) ? logs : []).forEach((row) => {
    if (!row || !row.action) return;
    if (row.action === 'create_account' && row.id) {
      accounts.set(row.id, { ...row, repId: row.repId || 'admin' });
    } else if (row.action === 'update_account' && row.id) {
      const existing = accounts.get(row.id) || {};
      accounts.set(row.id, { ...existing, ...row, repId: existing.repId || row.repId || 'admin' });
    } else if (row.action === 'delete_account' && row.id) {
      accounts.delete(row.id);
    } else if (row.action === 'reassign_account' && row.id) {
      const existing = accounts.get(row.id);
      if (existing) existing.repId = row.repId;
    } else if (row.action === 'create_task' || row.action === 'update_task') {
      if (row.id) tasks.set(row.id, { ...(tasks.get(row.id) || {}), ...row });
    } else if (row.action === 'log_comm') {
      if (!comms.find((c) => c.id === row.id)) comms.push(row);
    } else if (row.action === 'log_sample') {
      if (!samples.find((s) => s.id === row.id)) samples.push(row);
    } else if (row.action === 'accept_suggestion') {
      const comm = comms.find((c) => c.id === row.commId);
      if (comm) comm.suggestionAccepted = 'true';
    }
  });
  return {
    accounts, tasks, comms, samples,
  };
}

export function deliveriesForAccount(account, deliveries) {
  const key = String(normalizeCustomerName(account.name || '') || account.name || '')
    .trim()
    .toLowerCase();
  return (deliveries || []).filter((d) => {
    const other = String(normalizeCustomerName(d.customer || '') || d.customer || '')
      .trim()
      .toLowerCase();
    return other && other === key;
  });
}

function accountName(accounts, id) {
  const acct = accounts.get(id);
  return acct ? acct.name : 'No account';
}

function suggestedAction(account, scored, tasks, today) {
  const open = [...tasks.values()].filter((t) => (
    t.accountId === account.id && String(t.done) !== 'true'
  ));
  const due = open.find((t) => t.dueDate && t.dueDate <= today);
  if (due) return due.description;
  if (scored.chips.includes('Asked samples')) return 'Send samples';
  if (scored.chips.includes('Asked pricing')) return 'Reply with pricing next step';
  if (scored.chips.includes('Recent reply')) return 'Reply while the conversation is warm';
  if (scored.chips.includes('Going cold')) return 'Log a touch';
  return 'Log a touch or add a follow-up';
}

function tasksForAccountToday(tasks, accountId, today) {
  return [...tasks.values()].filter((t) => {
    if (t.accountId !== accountId || String(t.done) === 'true' || !t.dueDate) return false;
    return t.dueDate <= today;
  }).map((t) => ({
    id: t.id,
    description: t.description,
    dueDate: t.dueDate,
    overdue: t.dueDate < today,
    snoozed: snoozeCount(t) > 0 || (originalDueDate(t) && originalDueDate(t) !== t.dueDate),
  }));
}

export function buildEmeryDigest({
  logs, plannerLogs, today = denverToday(), repId = EMERY_REP_ID,
}) {
  const state = replaySalesCrm(logs);
  const deliveries = resolveDeliveries(Array.isArray(plannerLogs) ? plannerLogs : []);
  const hot = hotLeads(state.accounts, state.comms, {
    today, repId, isAdmin: false, limit: 10,
  });
  const queue = todayQueue({
    accounts: state.accounts,
    tasks: state.tasks,
    comms: state.comms,
    today,
    repId,
    isAdmin: false,
  });
  const top = hot.map((row) => ({
    accountId: row.account.id,
    name: row.account.name,
    score: row.score,
    chips: row.chips,
    nextAction: suggestedAction(row.account, row, state.tasks, today),
    tasks: tasksForAccountToday(state.tasks, row.account.id, today),
  }));
  const sampleFollowups = [...state.tasks.values()].filter((t) => (
    String(t.done) !== 'true'
    && t.dueDate
    && t.dueDate <= today
    && (t.type === 'sample_followup' || /how did the samples go/i.test(t.description || ''))
    && (!t.repId || t.repId === repId)
  )).map((t) => ({
    account: accountName(state.accounts, t.accountId),
    description: t.description || SAMPLE_FOLLOWUP_DESC,
    dueDate: t.dueDate,
  }));
  const care = [...state.accounts.values()]
    .filter((a) => !repId || a.repId === repId || !a.repId)
    .flatMap((account) => activeCareFlags(
      account,
      deliveriesForAccount(account, deliveries),
      today,
    ).map((flag) => ({
      account: account.name,
      kind: flag.kind,
      label: flag.label,
      detail: flag.detail,
    })));
  return {
    kind: 'emery',
    today,
    top,
    overdueCount: queue.counts.overdue,
    dueTodayCount: queue.counts.dueToday,
    sampleFollowups,
    reorderOverdue: care.filter((f) => f.kind === 'reorder'),
    upsell: care.filter((f) => f.kind === 'upsell'),
  };
}

function ymdFromStamp(row) {
  const raw = row.date || row.timeStamp || '';
  return String(raw).slice(0, 10);
}

function inWindow(ymd, start, end) {
  return ymd && ymd >= start && ymd <= end;
}

function addDays(ymd, days) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

function stageMoves(logs, start, end) {
  const status = new Map();
  const moves = [];
  (logs || []).forEach((row) => {
    if (!row || !row.id) return;
    if (row.action === 'create_account') {
      status.set(row.id, canonicalStage(row.status));
      return;
    }
    if (row.action !== 'update_account') return;
    const prev = status.get(row.id);
    const next = canonicalStage(row.status || prev);
    if (prev && next && prev !== next && inWindow(ymdFromStamp(row), start, end)) {
      moves.push({
        accountId: row.id,
        from: prev,
        to: next,
        date: ymdFromStamp(row),
      });
    }
    if (row.status) status.set(row.id, next);
  });
  return moves;
}

export function buildWeeklyDigest({
  logs, plannerLogs, today = denverToday(), emeryRepId = EMERY_REP_ID,
}) {
  const start = addDays(today, -6);
  const state = replaySalesCrm(logs);
  const deliveries = resolveDeliveries(Array.isArray(plannerLogs) ? plannerLogs : []);
  const touches = state.comms.filter((c) => inWindow(c.date || ymdFromStamp(c), start, today));
  const newAccounts = (logs || []).filter((row) => (
    row.action === 'create_account' && inWindow(ymdFromStamp(row), start, today)
  ));
  const moves = stageMoves(logs, start, today);
  const samples = state.samples.filter((s) => (
    inWindow(s.dateSent || ymdFromStamp(s), start, today)
  ));
  const sampleRows = samples.map((s) => {
    const follow = [...state.tasks.values()].find((t) => (
      t.accountId === s.accountId
      && (t.type === 'sample_followup' || /how did the samples go/i.test(t.description || ''))
    ));
    let followUp = 'no follow-up task';
    if (follow && String(follow.done) === 'true') followUp = 'follow-up done';
    else if (follow) followUp = `follow-up open, due ${follow.dueDate || 'unset'}`;
    else if (hasOpenSampleFollowup(state.tasks, s.accountId)) followUp = 'follow-up open';
    return {
      account: accountName(state.accounts, s.accountId),
      product: s.product || 'Sample',
      dateSent: s.dateSent || ymdFromStamp(s),
      followUp,
    };
  });
  const completed = (logs || []).filter((row) => (
    row.action === 'update_task'
    && String(row.done) === 'true'
    && inWindow(ymdFromStamp(row), start, today)
  ));
  const slipped = [...state.tasks.values()].filter((t) => (
    String(t.done) !== 'true' && t.dueDate && t.dueDate < today && t.dueDate >= start
  ));
  const earlier = addDays(today, -7);
  const movers = [...state.accounts.values()].map((account) => {
    const now = scoreAccount(account, { comms: state.comms, today }).score;
    const thenComms = state.comms.filter((c) => (c.date || '') <= earlier);
    const then = scoreAccount(account, { comms: thenComms, today: earlier }).score;
    return {
      name: account.name,
      score: now,
      previous: then,
      delta: now - then,
    };
  }).sort((a, b) => b.delta - a.delta || b.score - a.score).slice(0, 5);
  const reorder = [...state.accounts.values()].flatMap((account) => activeCareFlags(
    account,
    deliveriesForAccount(account, deliveries),
    today,
  ).filter((f) => f.kind === 'reorder').map((flag) => ({
    account: account.name,
    detail: flag.detail,
  })));
  const emeryTouches = touches.filter((c) => c.repId === emeryRepId).length;
  const emeryTasks = (logs || []).filter((row) => (
    (row.action === 'create_task' || row.action === 'update_task')
    && row.repId === emeryRepId
    && inWindow(ymdFromStamp(row), start, today)
  )).length;
  const notes = [];
  notes.push(`${touches.length} touches were logged from ${start} through ${today}.`);
  notes.push(`${moves.length} stage moves and ${newAccounts.length} new accounts in that window.`);
  notes.push(`${completed.length} tasks were completed and ${slipped.length} open tasks slipped past due.`);
  if (reorder.length) {
    notes.push(`${reorder.length} Active customers are reorder overdue.`);
  } else {
    notes.push('No Active customers are reorder overdue.');
  }
  notes.push(`Emery activity count: ${emeryTouches + emeryTasks}.`);
  return {
    kind: 'weekly',
    start,
    today,
    touches: touches.length,
    stageMoves: moves.map((m) => ({
      ...m,
      name: (state.accounts.get(m.accountId) || {}).name || m.accountId,
    })),
    newAccounts: newAccounts.map((a) => a.name),
    samples: sampleRows,
    tasksCompleted: completed.length,
    tasksSlipped: slipped.length,
    topMovers: movers,
    reorderOverdue: reorder,
    emeryActivity: emeryTouches + emeryTasks,
    notes,
  };
}

function esc(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function renderEmeryText(digest) {
  const lines = [`Emery morning digest · ${digest.today} MT`, ''];
  lines.push('Top 10');
  if (!digest.top.length) lines.push('- None');
  digest.top.forEach((row, i) => {
    lines.push(`${i + 1}. ${row.name} · score ${row.score}`);
    lines.push(`   Why: ${row.chips.join(', ')}`);
    lines.push(`   Next: ${row.nextAction}`);
    if (row.tasks.length) {
      row.tasks.forEach((t) => {
        const tag = t.overdue ? 'overdue' : 'due today';
        lines.push(`   Task (${tag}${t.snoozed ? ', snoozed' : ''}): ${t.description}`);
      });
    }
  });
  lines.push('', 'Sample follow-ups due');
  if (!digest.sampleFollowups.length) lines.push('- None');
  digest.sampleFollowups.forEach((t) => lines.push(`- ${t.account}: ${t.description} (${t.dueDate})`));
  lines.push('', 'Reorder overdue');
  if (!digest.reorderOverdue.length) lines.push('- None');
  digest.reorderOverdue.forEach((f) => lines.push(`- ${f.account}: ${f.detail}`));
  lines.push('', 'Upsell');
  if (!digest.upsell.length) lines.push('- None');
  digest.upsell.forEach((f) => lines.push(`- ${f.account}: ${f.detail}`));
  return `${lines.join('\n')}\n`;
}

export function renderWeeklyText(digest) {
  const lines = [
    `Weekly CRM summary · ${digest.start} to ${digest.today} MT`,
    '',
    `Touches logged: ${digest.touches}`,
    `Stage moves: ${digest.stageMoves.length}`,
    `New accounts: ${digest.newAccounts.length}`,
    `Samples dropped: ${digest.samples.length}`,
    `Tasks completed: ${digest.tasksCompleted}`,
    `Tasks slipped: ${digest.tasksSlipped}`,
    `Emery activity: ${digest.emeryActivity}`,
    '',
    'Stage moves',
  ];
  if (!digest.stageMoves.length) lines.push('- None');
  digest.stageMoves.forEach((m) => lines.push(`- ${m.name}: ${m.from} → ${m.to}`));
  lines.push('', 'New accounts');
  if (!digest.newAccounts.length) lines.push('- None');
  digest.newAccounts.forEach((n) => lines.push(`- ${n}`));
  lines.push('', 'Samples');
  if (!digest.samples.length) lines.push('- None');
  digest.samples.forEach((s) => lines.push(`- ${s.account}: ${s.product} on ${s.dateSent} · ${s.followUp}`));
  lines.push('', 'Top movers by score');
  digest.topMovers.forEach((m) => lines.push(`- ${m.name}: ${m.previous} → ${m.score} (${m.delta >= 0 ? '+' : ''}${m.delta})`));
  lines.push('', 'Reorder overdue');
  if (!digest.reorderOverdue.length) lines.push('- None');
  digest.reorderOverdue.forEach((f) => lines.push(`- ${f.account}: ${f.detail}`));
  lines.push('', 'Notes');
  digest.notes.forEach((n) => lines.push(`- ${n}`));
  return `${lines.join('\n')}\n`;
}

export function renderEmeryHtml(digest) {
  const items = digest.top.map((row) => `<li><strong>${esc(row.name)}</strong> · score ${row.score}<br>
    Why: ${esc(row.chips.join(', '))}<br>Next: ${esc(row.nextAction)}
    ${row.tasks.map((t) => `<br>Task: ${esc(t.description)} (${t.overdue ? 'overdue' : 'due today'})`).join('')}
    </li>`).join('');
  return `<!DOCTYPE html><html><body>
    <h1>Emery morning digest · ${esc(digest.today)} MT</h1>
    <ol>${items || '<li>None</li>'}</ol>
    <h2>Sample follow-ups due</h2>
    <ul>${digest.sampleFollowups.map((t) => `<li>${esc(t.account)}: ${esc(t.description)}</li>`).join('') || '<li>None</li>'}</ul>
    <h2>Reorder overdue</h2>
    <ul>${digest.reorderOverdue.map((f) => `<li>${esc(f.account)}: ${esc(f.detail)}</li>`).join('') || '<li>None</li>'}</ul>
    <h2>Upsell</h2>
    <ul>${digest.upsell.map((f) => `<li>${esc(f.account)}: ${esc(f.detail)}</li>`).join('') || '<li>None</li>'}</ul>
  </body></html>`;
}

export function renderWeeklyHtml(digest) {
  return `<!DOCTYPE html><html><body>
    <h1>Weekly CRM summary · ${esc(digest.start)} to ${esc(digest.today)} MT</h1>
    <p>Touches ${digest.touches}. Stage moves ${digest.stageMoves.length}. New accounts ${digest.newAccounts.length}.
    Samples ${digest.samples.length}. Tasks completed ${digest.tasksCompleted}. Slipped ${digest.tasksSlipped}.
    Emery activity ${digest.emeryActivity}.</p>
    <h2>Notes</h2>
    <ul>${digest.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>
  </body></html>`;
}
