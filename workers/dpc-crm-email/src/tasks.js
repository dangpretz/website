import { DEFAULT_FREEMAIL_DOMAINS, DEFAULT_SHARED_DOMAINS } from './config.js';
import { likelyDuplicateOf } from './match.js';
import { SAMPLE_KEYWORDS } from './config.js';
import {
  addBusinessDays, businessDaysBetween, denverCalendarDate, nextBusinessDay,
} from './dates.js';
import { HOLD_AUTO_TASK_INTENTS, isDeclineText, looksLikeOutOfOffice } from './intent.js';
import { genId } from './parse.js';

export const TASK_FOLLOW_UP = 'Follow up';
export const TASK_SAMPLES = 'Send samples';
export const TASK_NUDGE = 'Nudge';

export const TYPE_FOLLOW_UP = 'follow_up';
export const TYPE_SAMPLES = 'samples';
export const TYPE_NUDGE = 'nudge';

const FOLLOW_UP_RE = /\b(follow[\s-]?ups?|ffu|fu|hu|check[\s-]?ins?|nudge)\b/i;
const SAMPLE_RE = /\b(samples?|sample[\s-]?drops?)\b/i;

export function taskTypeOf(taskOrDescription) {
  if (taskOrDescription && typeof taskOrDescription === 'object') {
    const tagged = String(taskOrDescription.type || '').trim().toLowerCase();
    if (tagged === TYPE_FOLLOW_UP || tagged === 'follow-up' || tagged === 'followup') {
      return TYPE_FOLLOW_UP;
    }
    if (tagged === TYPE_SAMPLES || tagged === 'sample') return TYPE_SAMPLES;
    if (tagged === TYPE_NUDGE) return TYPE_NUDGE;
    return taskTypeOf(taskOrDescription.description);
  }
  const text = String(taskOrDescription || '').trim().toLowerCase();
  if (!text) return null;
  // Samples win when both appear ("FU - Samples") so a samples task is not
  // treated as only a follow-up. Follow-up de-dupe still sees FU separately.
  if (SAMPLE_RE.test(text) && !FOLLOW_UP_RE.test(text)) return TYPE_SAMPLES;
  if (FOLLOW_UP_RE.test(text) && SAMPLE_RE.test(text)) return TYPE_SAMPLES;
  if (SAMPLE_RE.test(text)) return TYPE_SAMPLES;
  if (/\bnudge\b/i.test(text)) return TYPE_NUDGE;
  if (FOLLOW_UP_RE.test(text)) return TYPE_FOLLOW_UP;
  if (text === 'follow up' || text.startsWith('follow up')) return TYPE_FOLLOW_UP;
  if (text === 'send samples' || text.startsWith('send samples')) return TYPE_SAMPLES;
  return null;
}

export function taskHasIntent(task, intent) {
  if (!task) return false;
  const tagged = String(task.type || '').trim().toLowerCase().replace(/-/g, '_');
  const text = String(task.description || '');
  if (intent === TYPE_SAMPLES || intent === TASK_SAMPLES) {
    return tagged === TYPE_SAMPLES || SAMPLE_RE.test(text);
  }
  if (intent === TYPE_NUDGE || intent === TASK_NUDGE) {
    return tagged === TYPE_NUDGE
      || tagged === TYPE_FOLLOW_UP
      || FOLLOW_UP_RE.test(text);
  }
  // Follow-up intent: FU / FFU / check in / nudge / follow up, including
  // mixed names like "FU - Samples".
  return tagged === TYPE_FOLLOW_UP
    || tagged === TYPE_NUDGE
    || FOLLOW_UP_RE.test(text);
}

export function openTaskOfType(state, accountId, type) {
  let intent = TYPE_FOLLOW_UP;
  if (type === TASK_SAMPLES || type === TYPE_SAMPLES) intent = TYPE_SAMPLES;
  else if (type === TASK_NUDGE || type === TYPE_NUDGE) intent = TYPE_NUDGE;
  const tasks = [...state.tasks.values()];
  return tasks.find((task) => (
    task.accountId === accountId
    && String(task.done) !== 'true'
    && taskHasIntent(task, intent)
  )) || null;
}

export function asksForSamples(subject, snippet) {
  const blob = `${subject || ''} ${snippet || ''}`.toLowerCase();
  return SAMPLE_KEYWORDS.some((kw) => blob.includes(kw));
}

function createTaskAction({
  accountId, description, dueDate, priority, repId, nowIso, type,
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
    type,
    timeStamp: nowIso,
  };
}

export function tasksForInboundProspectReply({
  state, account, comm, config, now = new Date(),
}) {
  const actions = [];
  if (!account || account.status !== 'prospect') return actions;
  if (comm.direction !== 'in') return actions;
  if (HOLD_AUTO_TASK_INTENTS.has(comm.intent)) return actions;
  if (isDeclineText(comm.subject, comm.snippet, '')) return actions;
  const today = denverCalendarDate(now);
  const nowIso = now.toISOString();

  if (!openTaskOfType(state, account.id, TYPE_FOLLOW_UP)) {
    actions.push(createTaskAction({
      accountId: account.id,
      description: TASK_FOLLOW_UP,
      dueDate: nextBusinessDay(today),
      priority: 'high',
      repId: config.repId,
      nowIso,
      type: TYPE_FOLLOW_UP,
    }));
  }

  const wantsSamples = asksForSamples(comm.subject, comm.snippet);
  if (wantsSamples && !openTaskOfType(state, account.id, TYPE_SAMPLES)) {
    actions.push(createTaskAction({
      accountId: account.id,
      description: TASK_SAMPLES,
      dueDate: nextBusinessDay(today),
      priority: 'high',
      repId: config.repId,
      nowIso,
      type: TYPE_SAMPLES,
    }));
  }

  const nudge = [...state.tasks.values()].find((task) => (
    task.accountId === account.id
    && String(task.done) !== 'true'
    && (String(task.type || '') === TYPE_NUDGE || /\bnudge\b/i.test(task.description || ''))
  ));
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

const BILLING_SUBJECT_RE = /\b(invoice|invoices|payment|payments|credit card|statement|receipt|paid)\b/i;
const AUTO_REPLY_SUBJECT_RE = /^\s*(automatic reply|auto[- ]?reply|autoreply|out of (the )?office|ooo)\b/i;

export function isBillingSubject(subject) {
  return BILLING_SUBJECT_RE.test(String(subject || ''));
}

export function isAutoReplyComm(comm) {
  if (!comm) return false;
  if (String(comm.intent || '') === 'ooo') return true;
  const subject = String(comm.subject || comm.summary || '');
  if (AUTO_REPLY_SUBJECT_RE.test(subject)) return true;
  return looksLikeOutOfOffice(subject, comm.snippet || '', '');
}

function accountDomains(state, account) {
  const domains = new Set();
  const add = (email) => {
    const domain = String(email || '').toLowerCase().split('@')[1];
    if (domain) domains.add(domain);
  };
  add(account && account.contactEmail);
  (state.contacts || []).forEach((contact) => {
    if (contact.accountId === account.id) add(contact.email);
  });
  return domains;
}

// Freemail and shared operator domains (Sodexo, Aramark, Levy, ...) say
// nothing about which business replied, so they never link accounts.
function isLinkableDomain(domain, config) {
  const d = String(domain || '').toLowerCase();
  if (!d) return false;
  const freemail = (config && config.freemailDomains) || DEFAULT_FREEMAIL_DOMAINS;
  const shared = (config && config.sharedDomains) || DEFAULT_SHARED_DOMAINS;
  if (freemail.includes(d) || shared.includes(d)) return false;
  if (/\.edu$/i.test(d)) return false;
  return true;
}

function normalizedName(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

// Two accounts are the same business when one is noted as a likely duplicate
// of the other (e.g. TF Brewing -> Templin Family Brewing).
function duplicateLinked(a, b) {
  const aOf = normalizedName(likelyDuplicateOf(a));
  const bOf = normalizedName(likelyDuplicateOf(b));
  return (aOf && aOf === normalizedName(b.name)) || (bOf && bOf === normalizedName(a.name));
}

function domainHasLaterReply(state, account, comms, config) {
  const outbound = comms.filter((c) => c.direction === 'out');
  if (!outbound.length) return false;
  const lastOut = outbound[outbound.length - 1];
  const domains = new Set([...accountDomains(state, account)].filter((d) => isLinkableDomain(d, config)));
  if (!domains.size) return false;
  const siblingIds = new Set();
  state.accounts.forEach((other) => {
    if (other.id === account.id) return;
    // Only a duplicate of this account counts as the same business. Other
    // stores of a franchise or venues of one district are separate accounts.
    if (!duplicateLinked(account, other)) return;
    const otherDomains = accountDomains(state, other);
    if ([...otherDomains].some((d) => domains.has(d))) siblingIds.add(other.id);
  });
  if (!siblingIds.size) return false;
  return (state.comms || []).some((c) => (
    siblingIds.has(c.accountId)
    && c.direction === 'in'
    && !isAutoReplyComm(c)
    && String(c.date || '') >= String(lastOut.date || '')
  ));
}

export function nudgeActions({ state, config, now = new Date() }) {
  const today = denverCalendarDate(now);
  const nowIso = now.toISOString();
  const actions = [];

  state.accounts.forEach((account) => {
    if (account.status !== 'prospect') return;
    if (/likely duplicate of/i.test(String(account.notes || ''))) return;
    const all = commsForAccount(state, account.id);
    if (all.some((c) => c.badEmail === 'true' || /^bad email\b/i.test(String(c.summary || '')))) return;
    if (domainHasLaterReply(state, account, all, config)) return;
    // Automatic replies are not a human response, so they don't count.
    const comms = all.filter((c) => (c.direction === 'in' || c.direction === 'out') && !isAutoReplyComm(c));
    if (!comms.length) return;
    const last = comms[comms.length - 1];
    if (last.direction !== 'out') return;
    const declinedEarlier = comms.some((c) => (
      c.direction === 'in' && isDeclineText(c.subject, c.snippet, '')
    ));
    if (declinedEarlier) return;
    const lastDate = last.date || denverCalendarDate(new Date(last.timeStamp || now));
    // A manual CRM entry (call, visit, note) dated on or after our last email
    // means someone already followed up. Manual entries have no direction.
    const manualLater = all.some((c) => (
      c.direction !== 'in' && c.direction !== 'out'
      && String(c.date || '') >= String(lastDate)
    ));
    if (manualLater) return;
    if (businessDaysBetween(lastDate, today) < 3) return;
    if (openTaskOfType(state, account.id, TYPE_NUDGE)) return;
    actions.push(createTaskAction({
      accountId: account.id,
      description: TASK_NUDGE,
      dueDate: addBusinessDays(today, 0) === today ? today : nextBusinessDay(today),
      priority: 'medium',
      repId: config.repId,
      nowIso,
      type: TYPE_NUDGE,
    }));
  });

  return actions;
}
