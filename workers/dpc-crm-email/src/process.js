import { applyProposed } from './crm-state.js';
import { denverCalendarDate } from './dates.js';
import {
  accountNameFromParty,
  buildMatchIndex,
  matchAccount,
  outsideParties,
} from './match.js';
import {
  extractPlainText,
  genId,
  headerMap,
  looksLikeForward,
  normalizeEmail,
  parseAddress,
  parseAddressList,
  parseForwardedOriginal,
  snippet200,
} from './parse.js';
import { classifyReplyIntent, intentLogFields } from './intent.js';
import { skipReason } from './skip.js';
import { tasksForInboundProspectReply } from './tasks.js';

export function gmailMessageToRecord(raw, mailbox) {
  const headers = headerMap(raw.payload && raw.payload.headers);
  const from = parseAddress(headers.from) || { name: '', email: '' };
  return {
    mailbox,
    gmailMessageId: raw.id,
    gmailThreadId: raw.threadId,
    rfcMessageId: headers['message-id'] || '',
    labelIds: raw.labelIds || [],
    snippet: snippet200(raw.snippet || ''),
    subject: headers.subject || '',
    from,
    to: parseAddressList(headers.to),
    cc: parseAddressList(headers.cc),
    headers,
    internalDate: raw.internalDate ? new Date(Number(raw.internalDate)) : new Date(),
    bodyText: extractPlainText(raw.payload),
  };
}

function counterparties(message, config) {
  const fromEmail = normalizeEmail(message.from.email);
  const recipients = [...message.to, ...message.cc];
  let original = null;
  if (looksLikeForward(
    message.subject,
    fromEmail,
    recipients.map((r) => r.email),
    config.ownerEmail,
    config.repEmail,
  )) {
    original = parseForwardedOriginal(message.bodyText);
  }
  if (original && original.email && original.email.split('@')[1] !== config.internalDomain) {
    return { direction: 'in', parties: [original], forwarded: true };
  }
  const fromInternal = fromEmail.endsWith(`@${config.internalDomain}`);
  if (fromInternal) {
    return { direction: 'out', parties: outsideParties(recipients, config), forwarded: false };
  }
  return { direction: 'in', parties: [message.from], forwarded: false };
}

function seenKeys(message) {
  const keys = [`gmail:${message.mailbox}:${message.gmailMessageId}`];
  if (message.rfcMessageId) keys.push(`rfc:${message.rfcMessageId.toLowerCase()}`);
  return keys;
}

export function processMessage({
  raw, mailbox, state, config, now = new Date(), alreadySeen,
}) {
  const message = gmailMessageToRecord(raw, mailbox);
  const keys = seenKeys(message);
  if (alreadySeen && keys.some((k) => alreadySeen(k))) {
    return {
      skipped: 'duplicate', keys, actions: [], message,
    };
  }

  const { direction, parties } = counterparties(message, config);
  const index = buildMatchIndex(state, config);
  let match = null;
  let party = parties[0] || null;
  for (const candidate of parties) {
    const hit = matchAccount(candidate.email, index, config);
    if (hit) {
      match = hit;
      party = candidate;
      break;
    }
  }
  if (!party) party = parties[0] || message.from;

  const matchedAccount = match ? state.accounts.get(match.accountId) : null;
  const probe = {
    ...message,
    from: party || message.from,
  };
  const reason = skipReason(probe, config, matchedAccount);
  if (reason) {
    return {
      skipped: reason, keys, actions: [], message,
    };
  }

  if (!party || !party.email || party.email.endsWith(`@${config.internalDomain}`)) {
    return {
      skipped: 'internal', keys, actions: [], message,
    };
  }

  const actions = [];
  const nowIso = now.toISOString();
  let account = matchedAccount;
  let accountId = match && match.accountId;

  if (!accountId) {
    accountId = genId();
    const contactId = genId();
    const name = accountNameFromParty(party);
    account = {
      action: 'create_account',
      id: accountId,
      name,
      segment: 'restaurant',
      status: 'prospect',
      contactName: party.name || '',
      contactTitle: '',
      contactPhone: '',
      contactEmail: party.email,
      address: '',
      notes: 'Auto-created from email',
      nextFollowUp: '',
      repId: config.repId,
      auto: 'true',
      timeStamp: nowIso,
    };
    actions.push(account);
    actions.push({
      action: 'create_contact',
      id: contactId,
      accountId,
      name: party.name || party.email,
      title: '',
      phone: '',
      email: party.email,
      repId: config.repId,
      auto: 'true',
      timeStamp: nowIso,
    });
  }

  const comm = {
    action: 'log_comm',
    id: genId(),
    accountId,
    type: 'email',
    date: denverCalendarDate(message.internalDate),
    summary: snippet200(message.subject || message.snippet || 'Email'),
    subject: message.subject || '',
    snippet: message.snippet || '',
    direction,
    gmailMessageId: message.gmailMessageId,
    gmailThreadId: message.gmailThreadId,
    mailbox,
    auto: 'true',
    repId: config.repId,
    timeStamp: nowIso,
  };
  if (direction === 'in') {
    const classified = classifyReplyIntent({
      subject: message.subject,
      snippet: message.snippet,
      body: message.bodyText,
      today: comm.date,
    });
    Object.assign(comm, intentLogFields(classified));
  }
  actions.push(comm);

  const nextState = applyProposed({
    accounts: new Map(state.accounts),
    contacts: state.contacts.slice(),
    comms: state.comms.slice(),
    tasks: new Map(state.tasks),
  }, actions);

  const liveAccount = nextState.accounts.get(accountId);
  tasksForInboundProspectReply({
    state: nextState,
    account: liveAccount,
    comm,
    config,
    now,
  }).forEach((task) => actions.push(task));

  return {
    skipped: null,
    keys,
    actions,
    message,
    matchVia: match ? match.via : 'created',
  };
}
