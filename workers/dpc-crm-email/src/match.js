import { emailDomain, normalizeEmail } from './parse.js';

// Domains that belong to a platform rather than one business. Mail from a
// different address on one of these never identifies a single account.
export const PLATFORM_DOMAINS = [
  'indeed.com', 'indeedemail.com', 'linkedin.com', 'facebookmail.com',
  'google.com', 'microsoft.com', 'apple.com', 'craigslist.org',
];

function domainInList(domain, list) {
  const d = String(domain || '').toLowerCase();
  return (list || []).some((entry) => d === entry || d.endsWith(`.${entry}`));
}

export function isPlatformDomain(domain) {
  return domainInList(domain, PLATFORM_DOMAINS);
}

export function skipDomainMatch(domain, config) {
  const d = String(domain || '').toLowerCase();
  if (!d) return true;
  if (d === config.internalDomain) return true;
  if (config.freemailDomains.includes(d)) return true;
  if (config.sharedDomains.includes(d)) return true;
  if (isPlatformDomain(d)) return true;
  if (domainInList(d, config.vendorDomains)) return true;
  return false;
}

// Second-level label, e.g. "hopkinsbrewing" for hopkinsbrewing.co and
// hopkinsbrewing.com. Used only as a last resort and only when unique.
export function domainStem(domain) {
  const parts = String(domain || '').toLowerCase().split('.').filter(Boolean);
  if (parts.length < 2) return '';
  if (parts.length >= 3 && ['co', 'com', 'org', 'gov'].includes(parts[parts.length - 2])) {
    return parts[parts.length - 3];
  }
  return parts[parts.length - 2];
}

function addTo(map, key, accountId) {
  if (!key || !accountId) return;
  if (!map.has(key)) map.set(key, new Set());
  map.get(key).add(accountId);
}

export function buildMatchIndex(state, config) {
  const byEmail = new Map();
  const emailOwners = new Map();
  const byDomain = new Map();
  const byStem = new Map();

  const addEmail = (email, accountId) => {
    const key = normalizeEmail(email);
    if (!key || !accountId || !state.accounts.has(accountId)) return;
    if (!byEmail.has(key)) byEmail.set(key, accountId);
    addTo(emailOwners, key, accountId);
    const domain = emailDomain(key);
    if (!domain || config.freemailDomains.includes(domain)) return;
    if (domain === config.internalDomain) return;
    if (isPlatformDomain(domain)) return;
    addTo(byDomain, domain, accountId);
    const stem = domainStem(domain);
    if (stem && stem.length >= 5) addTo(byStem, stem, accountId);
  };

  const addEmailsInText = (text, accountId) => {
    const found = String(text || '').match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [];
    found.forEach((email) => addEmail(email, accountId));
  };

  state.accounts.forEach((account) => {
    addEmail(account.contactEmail, account.id);
    addEmailsInText(account.notes, account.id);
    addEmailsInText(account.contactEmail, account.id);
  });

  state.contacts.forEach((contact) => {
    addEmail(contact.email, contact.accountId);
    addEmailsInText(contact.notes, contact.accountId);
    addEmailsInText(contact.email, contact.accountId);
  });

  (state.comms || []).forEach((comm) => {
    if (!comm || !comm.accountId) return;
    addEmailsInText(comm.from, comm.accountId);
    addEmailsInText(comm.to, comm.accountId);
    addEmailsInText(comm.email, comm.accountId);
    addEmailsInText(comm.summary, comm.accountId);
    addEmailsInText(comm.snippet, comm.accountId);
    addEmailsInText(comm.subject, comm.accountId);
  });

  return {
    byEmail, emailOwners, byDomain, byStem,
  };
}

// Domain matching only when exactly one account uses that domain. A domain
// shared by several accounts (Twisted Sugar stores, Sodexo, Levy, ...) is
// ambiguous, so it never picks one of them.
export function matchAccount(email, index, config) {
  const key = normalizeEmail(email);
  if (!key) return null;
  if (index.byEmail.has(key)) {
    const owners = index.emailOwners && index.emailOwners.get(key);
    // One address on several accounts (e.g. one contact for two venues):
    // ambiguous, so let the thread decide instead of guessing.
    if (owners && owners.size > 1) return { accountId: null, via: 'ambiguous-email', candidates: [...owners] };
    return { accountId: index.byEmail.get(key), via: 'email' };
  }
  const domain = emailDomain(key);
  if (skipDomainMatch(domain, config)) return null;
  const owners = index.byDomain.get(domain);
  if (owners && owners.size === 1) {
    return { accountId: [...owners][0], via: 'domain' };
  }
  if (owners && owners.size > 1) return null;
  const stem = domainStem(domain);
  const stemOwners = stem && index.byStem ? index.byStem.get(stem) : null;
  if (stemOwners && stemOwners.size === 1) {
    return { accountId: [...stemOwners][0], via: 'domain-stem' };
  }
  return null;
}

export function outsideParties(addresses, config) {
  return (addresses || []).filter((addr) => {
    const domain = emailDomain(addr.email);
    return domain && domain !== config.internalDomain;
  });
}

const GENERIC_LOCAL = /^(info|hello|contact|sales|orders?|office|admin|support|team|events?|catering|concessions?|frontdesk|front[.-]?desk|accounts?|accounting|billing|boxoffice|guestrelations|customerservice|service|mail|inquiries|booking|bookings|manager|gm)$/i;
const FREEMAIL = ['gmail.com', 'googlemail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'icloud.com', 'aol.com', 'live.com', 'msn.com', 'me.com'];

export function accountNameFromParty(party) {
  const email = normalizeEmail(party && party.email);
  const domain = emailDomain(email);
  const local = email.split('@')[0] || '';
  if (party && party.name && !party.name.includes('@')) return party.name;
  if (FREEMAIL.includes(domain)) return local || email || 'Unknown prospect';
  const base = domain.split('.')[0] || domain;
  const domainName = base.charAt(0).toUpperCase() + base.slice(1);
  if (local && !GENERIC_LOCAL.test(local)) return `${domainName} (${local})`;
  return domainName || email || 'Unknown prospect';
}

const NAME_STOP = new Set([
  'the', 'and', 'for', 'with', 'from', 'your', 'this', 'that',
  'concessions', 'concession', 'dining', 'center', 'centre',
  'arena', 'rink', 'company', 'resort', 'club', 'county', 'city', 'mountain',
  'sports', 'events', 'event', 'lodge', 'grill', 'brewery', 'brewing',
  'food', 'services', 'snack', 'stand', 'park', 'college', 'university',
  'school', 'state', 'lake', 'salt', 'utah', 'colorado', 'montana', 'wyoming',
  'market', 'corporate', 'winter', 'summer', 'holiday', 'holidays', 'store',
  'shop', 'cafe', 'restaurant', 'hotel', 'group', 'team', 'north', 'south',
  'east', 'valley', 'creek', 'river', 'springs', 'grand',
]);

function nameTokens(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .split(/[^a-z0-9']+/)
    .filter((t) => t.length >= 4 && !NAME_STOP.has(t));
}

function subjectTokens(subject) {
  return new Set(String(subject || '').toLowerCase().split(/[^a-z0-9']+/).filter(Boolean));
}

// Subject match only when it is unambiguous:
// - two or more distinctive words of one account appear in the subject, or
// - the account's only distinctive word appears, is long (>= 6), and no other
//   account shares it.
// "Christmas market" or "Corporate Events" never match on a generic word.
export function matchAccountBySubject(subject, state) {
  const words = subjectTokens(subject);
  if (!words.size) return null;
  const strong = new Set();
  const single = new Map();
  state.accounts.forEach((account) => {
    const tokens = [...new Set(nameTokens(account.name))];
    if (!tokens.length) return;
    const present = tokens.filter((t) => words.has(t));
    if (present.length >= 2) strong.add(account.id);
    present.forEach((t) => {
      if (!single.has(t)) single.set(t, new Set());
      single.get(t).add(account.id);
    });
  });
  if (strong.size === 1) return { accountId: [...strong][0], via: 'subject' };
  if (strong.size > 1) return null;
  const candidates = new Set();
  single.forEach((ids, token) => {
    if (token.length >= 6 && ids.size === 1) ids.forEach((id) => candidates.add(id));
  });
  if (candidates.size === 1) return { accountId: [...candidates][0], via: 'subject' };
  return null;
}

// True when the subject shares a distinctive word with any existing account.
// Used to avoid auto-creating a duplicate of an account we could not match.
export function subjectMentionsKnownAccount(subject, state, snippet = '') {
  const words = subjectTokens(`${subject || ''} ${snippet || ''}`);
  let found = false;
  state.accounts.forEach((account) => {
    if (found) return;
    if (nameTokens(account.name).some((t) => t.length >= 4 && words.has(t))) found = true;
  });
  return found;
}

export function domainUsedByAnyAccount(email, index) {
  const domain = emailDomain(normalizeEmail(email));
  if (!domain) return false;
  const owners = index.byDomain.get(domain);
  return Boolean(owners && owners.size);
}

export function threadAccountId(state, threadId) {
  const ids = threadAccountIds(state, threadId);
  return ids[0] || null;
}

export function threadAccountIds(state, threadId) {
  if (!threadId) return [];
  const ids = [];
  (state.comms || []).forEach((c) => {
    if (c.gmailThreadId && c.gmailThreadId === threadId && state.accounts.has(c.accountId)) {
      if (!ids.includes(c.accountId)) ids.push(c.accountId);
    }
  });
  return ids;
}

function rfcIdsFromHeader(value) {
  return String(value || '')
    .toLowerCase()
    .match(/<[^>]+>/g) || [];
}

// Prior logs whose RFC Message-ID appears in this message's In-Reply-To
// or References chain.
export function referenceAccountIds(state, headers) {
  const refs = [
    ...rfcIdsFromHeader(headers && headers['in-reply-to']),
    ...rfcIdsFromHeader(headers && headers.references),
  ];
  if (!refs.length) return [];
  const want = new Set(refs);
  const ids = [];
  (state.comms || []).forEach((c) => {
    const id = String(c.rfcMessageId || '').toLowerCase();
    if (id && want.has(id) && state.accounts.has(c.accountId) && !ids.includes(c.accountId)) {
      ids.push(c.accountId);
    }
  });
  return ids;
}

function normalizedAccountName(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function accountsLookDuplicate(a, b) {
  if (!a || !b) return false;
  const flagged = `${a.notes || ''} ${b.notes || ''} ${a.status || ''} ${b.status || ''}`.toLowerCase();
  if (/\b(possible duplicate|duplicate of|dup of)\b/.test(flagged)) return true;
  if (a.possibleDuplicate === 'true' || b.possibleDuplicate === 'true') return true;
  const na = normalizedAccountName(a.name);
  const nb = normalizedAccountName(b.name);
  if (!na || !nb) return false;
  return na === nb || na.includes(nb) || nb.includes(na);
}

export function likelyDuplicateOf(account) {
  const notes = String((account && account.notes) || '');
  const hit = notes.match(/likely duplicate of\s+(.+)/i);
  return hit ? hit[1].trim() : '';
}

export function findAccountByName(state, name) {
  const want = normalizedAccountName(name);
  if (!want) return null;
  let found = null;
  state.accounts.forEach((account) => {
    if (found) return;
    if (normalizedAccountName(account.name) === want) found = account;
  });
  return found;
}

function wholeWord(blob, phrase) {
  const escaped = String(phrase || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!escaped) return false;
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(blob);
}

export function namedAccountInText(state, text, exceptId) {
  const blob = String(text || '').toLowerCase();
  const hits = [];
  state.accounts.forEach((account) => {
    if (account.id === exceptId) return;
    const name = String(account.name || '').toLowerCase().replace(/^the\s+/, '').trim();
    if (name && wholeWord(blob, name)) hits.push(account);
    else {
      const tail = name.split(/\s+-\s+/).pop();
      if (tail && tail.length >= 6 && wholeWord(blob, tail)) hits.push(account);
    }
  });
  return hits.length === 1 ? hits[0] : null;
}

export function accountOwnsEmail(state, accountId, email) {
  const key = String(email || '').toLowerCase();
  if (!key || !accountId) return false;
  const account = state.accounts.get(accountId);
  if (account && String(account.contactEmail || '').toLowerCase().includes(key)) return true;
  return (state.contacts || []).some((c) => (
    c.accountId === accountId && String(c.email || '').toLowerCase().includes(key)
  ));
}

export function emailIsSharedOrDuplicate(state, email) {
  const key = String(email || '').toLowerCase();
  if (!key) return false;
  const owners = new Set();
  state.accounts.forEach((account) => {
    if (String(account.contactEmail || '').toLowerCase().includes(key)) owners.add(account.id);
    if (likelyDuplicateOf(account) && String(account.contactEmail || '').toLowerCase().includes(key)) {
      owners.add(account.id);
    }
  });
  (state.contacts || []).forEach((contact) => {
    if (String(contact.email || '').toLowerCase().includes(key)) owners.add(contact.accountId);
  });
  if (owners.size > 1) return true;
  return [...owners].some((id) => likelyDuplicateOf(state.accounts.get(id)));
}

export function sharedAddressMayFanOut(state, accountIds) {
  const ids = [...new Set(accountIds || [])].filter((id) => state.accounts.has(id));
  if (ids.length !== 2) return false;
  return !accountsLookDuplicate(state.accounts.get(ids[0]), state.accounts.get(ids[1]));
}
