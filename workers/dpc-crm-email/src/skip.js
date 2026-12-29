import { looksLikeOutOfOffice } from './intent.js';
import { emailDomain, isNoReplyAddress, normalizeEmail } from './parse.js';
import { outsideParties } from './match.js';

function includesAny(haystack, needles) {
  const text = ` ${String(haystack || '').toLowerCase()} `;
  return (needles || []).some((n) => n && text.includes(String(n).toLowerCase()));
}

function isVendorParty(party, config) {
  const domain = emailDomain(party && party.email);
  if (config.vendorDomains.includes(domain)) return true;
  const name = String((party && party.name) || '').toLowerCase();
  return config.vendorNames.some((vendor) => name.includes(vendor));
}

export function skipReason(message, config, matchedAccount) {
  const labels = message.labelIds || [];
  if (labels.includes('DRAFT') || labels.includes('SPAM') || labels.includes('TRASH') || labels.includes('CHAT')) {
    return 'label';
  }

  const from = message.from || { email: '' };
  const recipients = [...(message.to || []), ...(message.cc || [])];
  const parties = [from, ...recipients];
  const outside = outsideParties(parties, config);
  if (!outside.length) return 'internal';

  const headers = message.headers || {};
  if (headers['list-unsubscribe']) return 'newsletter';
  const precedence = String(headers.precedence || '').toLowerCase();
  if (['bulk', 'list', 'junk'].includes(precedence)) return 'newsletter';

  const ooo = looksLikeOutOfOffice(message.subject, message.snippet, '');
  const autoSubmitted = String(headers['auto-submitted'] || '').toLowerCase();
  if (!ooo && autoSubmitted && autoSubmitted !== 'no') return 'auto-reply';
  if (!ooo && (headers['x-autoreply'] || headers['x-auto-response-suppress'])) return 'auto-reply';
  if (!ooo && /^\s*(auto(matic)?\s*(reply|response)|out of office)\b/i.test(message.subject || '')) {
    return 'auto-reply';
  }

  if (parties.some((p) => isNoReplyAddress(p.email))) return 'noreply';

  if (isVendorParty(from, config) || outside.some((p) => isVendorParty(p, config))) {
    return 'vendor';
  }

  if (matchedAccount && matchedAccount.status === 'active') {
    const blob = `${message.subject || ''} ${message.snippet || ''}`;
    if (includesAny(blob, config.orderKeywords)) return 'customer-order';
  }

  return null;
}

export function isInternalEmail(email, config) {
  return emailDomain(normalizeEmail(email)) === config.internalDomain;
}
