import { applyProposed } from './crm-state.js';
import { denverCalendarDate } from './dates.js';
import {
  accountNameFromParty,
  buildMatchIndex,
  matchAccount,
  subjectMentionsKnownAccount,
  domainUsedByAnyAccount,
  outsideParties,
  emailIsSharedOrDuplicate,
  findAccountByName,
  likelyDuplicateOf,
  namedAccountInText,
  referenceAccountIds,
  sharedAddressMayFanOut,
  threadAccountIds,
} from './match.js';
import {
  extractPlainText,
  genId,
  headerMap,
  looksLikeForward,
  normalizeEmail,
  ownMessageText,
  parseAddress,
  parseAddressList,
  parseForwardedOriginal,
  snippet200,
} from './parse.js';
import {
  classifyReplyIntent, intentLogFields, isDeclineText, looksLikeOutOfOffice,
} from './intent.js';
import {
  bouncedRecipient, isBillingMail, isBounceNotice, isVendorParty, skipReason,
} from './skip.js';
import { tasksForInboundProspectReply, isAutoReplyComm } from './tasks.js';

const SALES_WORDS = /\b(pretzels?|samples?|sampling|wholesale|concessions?|menu|distributor|sysco|us foods|pricing|price list)\b/i;
const NON_SALES_WORDS = /\b(invoice|invoices|payment|paid|statement|paystub|paystubs|payroll|insurance|coverage|loan|quote request|settlement|termination|tax exempt|permit|permits|schedule is out|shifts?|verification|receipt|sales report|whistleblower|case no)\b/i;
const STAFF_DOMAINS = ['pauljfoley.com'];

// Auto-create only for real outside sales correspondence that does not
// already belong to an existing account.
export function blockNewAccountReason({
  message, party, config,
}) {
  const email = normalizeEmail(party && party.email);
  const domain = email.split('@')[1] || '';
  if (!email) return 'no-counterparty';
  if (STAFF_DOMAINS.includes(domain)) return 'staff';
  if ((config.sharedDomains || []).includes(domain)) return 'unmatched-shared-domain';
  const blob = `${message.subject || ''} ${message.snippet || ''}`;
  if (NON_SALES_WORDS.test(message.subject || '')) return 'not-sales';
  if (!SALES_WORDS.test(blob)) return 'not-sales';
  // Cold vendor pitches and software sales are inbound and not about buying pretzels
  // from us as a venue; still require pretzel/sample language, which they often use.
  // Reject obvious solicitations.
  if (/\b(catering software|resident perks|custom packaging|beta is live|price increase notification)\b/i.test(blob)) {
    return 'solicitation';
  }
  if (/\b(resume|application|applicant|now hiring|job opening)\b/i.test(blob)) {
    return 'applicant';
  }
  return null;
}

export function normalizeSubject(subject) {
  let s = String(subject || '').toLowerCase();
  let prev;
  do {
    prev = s;
    s = s.replace(/^\s*((re|fwd?|fw)\s*:\s*|\[(external|external: use caution|ext)\]\s*)/i, '');
  } while (s !== prev);
  return s.replace(/[^a-z0-9]+/g, ' ').trim();
}

function dayDiff(a, b) {
  const da = Date.parse(`${a}T12:00:00Z`);
  const db = Date.parse(`${b}T12:00:00Z`);
  if (Number.isNaN(da) || Number.isNaN(db)) return 99;
  return Math.abs(da - db) / 86400000;
}

// A forwarded copy counts as already logged when the same account has an
// auto-logged email with the same subject within 3 days.
export function alreadyLoggedNearby(state, accountId, subject, date) {
  const want = normalizeSubject(subject);
  if (!want) return false;
  return (state.comms || []).some((c) => (
    c.accountId === accountId
    && c.gmailMessageId
    && normalizeSubject(c.subject || c.summary) === want
    && dayDiff(c.date, date) <= 3
  ));
}

export function gmailMessageToRecord(raw, mailbox) {
  const headers = headerMap(raw.payload && raw.payload.headers);
  const from = parseAddress(headers.from) || { name: '', email: '' };
  return {
    mailbox,
    gmailMessageId: raw.id,
    gmailThreadId: raw.threadId,
    rfcMessageId: headers['message-id'] || '',
    rfcReferences: `${headers['in-reply-to'] || ''} ${headers.references || ''}`.trim(),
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

  if (isBounceNotice(message)) {
    const bounced = bouncedRecipient(message);
    const index = buildMatchIndex(state, config);
    const hit = bounced ? matchAccount(bounced, index, config) : null;
    let accountId = hit && hit.accountId;
    if (hit && hit.via === 'ambiguous-email' && hit.candidates && hit.candidates.length === 1) {
      [accountId] = hit.candidates;
    }
    if (!accountId) {
      return {
        skipped: 'bounce', keys, actions: [], message,
      };
    }
    const canonicalName = likelyDuplicateOf(state.accounts.get(accountId));
    const canonical = canonicalName ? findAccountByName(state, canonicalName) : null;
    if (canonical) accountId = canonical.id;
    const rfc = String(message.rfcMessageId || '').toLowerCase();
    const alreadyOnCrm = (state.comms || []).some((c) => (
      (c.gmailMessageId && c.gmailMessageId === message.gmailMessageId)
      || (rfc && c.rfcMessageId && String(c.rfcMessageId).toLowerCase() === rfc)
    ));
    if (alreadyOnCrm) {
      return {
        skipped: 'already-logged', keys, actions: [], message,
      };
    }
    return {
      skipped: null,
      keys,
      message,
      matchVia: 'bounce',
      actions: [{
        action: 'log_comm',
        id: genId(),
        accountId,
        type: 'email',
        date: denverCalendarDate(message.internalDate),
        summary: 'bad email',
        subject: message.subject || '',
        snippet: snippet200(`bad email ${bounced}`),
        direction: 'in',
        gmailMessageId: message.gmailMessageId,
        rfcMessageId: String(message.rfcMessageId || '').toLowerCase(),
        gmailThreadId: message.gmailThreadId,
        mailbox,
        auto: 'true',
        badEmail: 'true',
        repId: config.repId,
        timeStamp: now.toISOString(),
      }],
    };
  }

  const { direction, parties: rawParties, forwarded } = counterparties(message, config);
  const internalHandoff = Boolean(forwarded);
  // Distributors cc'd on a prospect thread are not the prospect.
  const nonVendor = rawParties.filter((p) => !isVendorParty(p, config));
  const parties = nonVendor.length ? nonVendor : rawParties;
  const index = buildMatchIndex(state, config);
  let match = null;
  let party = parties[0] || null;
  let ambiguous = null;
  let alsoAccountIds = [];

  // A thread or RFC References chain that is already logged stays on those
  // accounts. Fresh matching runs only when the thread has no prior log.
  const stickyIds = [
    ...threadAccountIds(state, message.gmailThreadId),
    ...referenceAccountIds(state, message.headers),
  ].filter((id, i, all) => all.indexOf(id) === i);
  if (stickyIds.length === 1) {
    match = { accountId: stickyIds[0], via: 'thread' };
  } else if (stickyIds.length > 1) {
    alsoAccountIds = stickyIds;
    match = { accountId: stickyIds[0], via: 'thread' };
  }

  if (!match) {
    for (const candidate of parties) {
      const hit = matchAccount(candidate.email, index, config);
      if (hit && hit.via === 'ambiguous-email') {
        ambiguous = ambiguous || hit;
        party = candidate;
        continue;
      }
      if (hit) {
        match = hit;
        party = candidate;
        break;
      }
    }
  }
  if (!party) party = parties[0] || message.from;

  if (!match && ambiguous) {
    const blob = `${message.subject || ''} ${message.snippet || ''} ${message.bodyText || ''}`.toLowerCase();
    const words = new Set(blob.split(/[^a-z0-9']+/).filter((w) => w.length >= 4));
    const named = ambiguous.candidates.filter((id) => {
      const acct = state.accounts.get(id);
      const name = String((acct && acct.name) || '').toLowerCase().replace(/^the\s+/, '');
      if (name && blob.includes(name)) return true;
      const tokens = name.split(/[^a-z0-9']+/).filter((w) => w.length >= 6);
      return tokens.some((t) => words.has(t));
    });
    if (named.length === 1) match = { accountId: named[0], via: 'email+venue' };
    else if (sharedAddressMayFanOut(state, ambiguous.candidates)) {
      alsoAccountIds = ambiguous.candidates.filter((id) => state.accounts.has(id));
    } else {
      return {
        skipped: 'ambiguous-account', keys, actions: [], message,
      };
    }
  }

  // Thread stickiness wins. A name redirect is allowed only before the
  // thread has a log, and only when the sender is a duplicate or shared address.
  if (match && match.accountId && match.via !== 'thread') {
    const sender = normalizeEmail((party && party.email) || (message.from && message.from.email));
    const matched = state.accounts.get(match.accountId);
    const own = ownMessageText(message.bodyText || message.snippet || '');
    const named = emailIsSharedOrDuplicate(state, sender)
      ? namedAccountInText(state, `${message.subject || ''} ${own}`, match.accountId)
      : null;
    const canonicalName = likelyDuplicateOf(matched);
    const canonical = canonicalName ? findAccountByName(state, canonicalName) : null;
    if (named && !likelyDuplicateOf(named)) {
      match = { accountId: named.id, via: 'duplicate-named' };
      alsoAccountIds = [];
    } else if (canonical) {
      match = { accountId: canonical.id, via: 'duplicate-canonical' };
      alsoAccountIds = [];
    }
  } else if (match && match.accountId) {
    const matched = state.accounts.get(match.accountId);
    const canonicalName = likelyDuplicateOf(matched);
    const canonical = canonicalName ? findAccountByName(state, canonicalName) : null;
    if (canonical) {
      match = { accountId: canonical.id, via: 'duplicate-canonical' };
      alsoAccountIds = alsoAccountIds
        .map((id) => {
          const acct = state.accounts.get(id);
          const name = likelyDuplicateOf(acct);
          const canon = name ? findAccountByName(state, name) : null;
          return canon ? canon.id : id;
        })
        .filter((id, i, all) => (
          all.indexOf(id) === i && !likelyDuplicateOf(state.accounts.get(id))
        ));
    }
  }

  const matchedAccount = match ? state.accounts.get(match.accountId) : null;
  const probe = {
    ...message,
    from: party || message.from,
  };
  const ownNow = ownMessageText(message.bodyText || message.snippet || '');
  const shortAck = /^(awesome,?\s*)?(thanks|thank you)([!,. ].*)?$/i.test(ownNow)
    || /^(ok|okay)[,!. ].{0,80}$/i.test(ownNow);
  const threadReply = match && match.via === 'thread';
  const timingReply = /\b(sooner|earliest|schedule|get them|timing)\b/i.test(ownNow)
    && !/\b(still open|amount due|pay link|invoice)\b/i.test(ownNow);
  if (isBillingMail(message) && !((shortAck || timingReply) && threadReply)) {
    return {
      skipped: 'billing', keys, actions: [], message,
    };
  }
  const reason = skipReason(probe, config, matchedAccount, { party });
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

  if (!accountId && alsoAccountIds.length) {
    [accountId] = alsoAccountIds;
    account = state.accounts.get(accountId);
    match = { accountId, via: 'email+both' };
  }

  if (!accountId) {
    const createBlock = blockNewAccountReason({
      message, party, direction, config,
    })
      || (domainUsedByAnyAccount(party.email, index) ? 'unmatched-known-domain' : null)
      || (subjectMentionsKnownAccount(message.subject, state, message.snippet) ? 'possible-duplicate' : null);
    if (createBlock) {
      return {
        skipped: createBlock, keys, actions: [], message,
      };
    }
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

  const commDate = denverCalendarDate(message.internalDate);
  if (internalHandoff && alreadyLoggedNearby(state, accountId, message.subject, commDate)) {
    // The forwarded original is already on this account (synced from the
    // mailbox that sent or received it). Don't log the hand-off twice.
    return {
      skipped: 'forward-duplicate', keys, actions: [], message,
    };
  }

  // Content-level idempotency: if this Gmail message (or its RFC copy in
  // the other mailbox) is already on the CRM, don't log it again even if
  // the worker's seen-keys were lost.
  const rfc = String(message.rfcMessageId || '').toLowerCase();
  const alreadyOnCrm = (state.comms || []).some((c) => (
    (c.gmailMessageId && c.gmailMessageId === message.gmailMessageId)
    || (rfc && c.rfcMessageId && String(c.rfcMessageId).toLowerCase() === rfc)
  ));
  if (alreadyOnCrm) {
    return {
      skipped: 'already-logged', keys, actions: [], message,
    };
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
    rfcMessageId: String(message.rfcMessageId || '').toLowerCase(),
    gmailThreadId: message.gmailThreadId,
    rfcReferences: message.rfcReferences || '',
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
  const ooo = looksLikeOutOfOffice(
    message.subject,
    message.snippet,
    message.bodyText,
    message.headers || {},
  ) || comm.intent === 'ooo';
  const declined = direction === 'in' && isDeclineText(
    message.subject,
    message.snippet,
    message.bodyText,
  );
  // Out-of-office replies stay on one account.
  if (!ooo) {
    alsoAccountIds.filter((id) => id !== accountId).forEach((id) => {
      actions.push({
        ...comm,
        id: genId(),
        accountId: id,
      });
    });
  }

  const nextState = applyProposed({
    accounts: new Map(state.accounts),
    contacts: state.contacts.slice(),
    comms: state.comms.slice(),
    tasks: new Map(state.tasks),
  }, actions);

  const loggedIds = ooo
    ? [accountId]
    : [accountId, ...alsoAccountIds.filter((id) => id !== accountId)];
  loggedIds.forEach((id) => {
    const liveAccount = nextState.accounts.get(id);
    const logged = actions.find((a) => a.action === 'log_comm' && a.accountId === id) || comm;
    // Billing threads and automatic replies are not prospect replies.
    const ackText = ownMessageText(message.bodyText || message.snippet || '');
    const ackOnly = /^(awesome,?\s*)?(thanks|thank you)([!,. ].*)?$/i.test(ackText)
      || /^(ok|okay)[,!. ].{0,80}$/i.test(ackText);
    if (!declined && !ackOnly && !isAutoReplyComm(logged)) {
      tasksForInboundProspectReply({
        state: nextState,
        account: liveAccount,
        comm: logged,
        config,
        now,
      }).forEach((task) => actions.push(task));
    }
  });

  return {
    skipped: null,
    keys,
    actions,
    message,
    matchVia: match ? match.via : 'created',
  };
}
