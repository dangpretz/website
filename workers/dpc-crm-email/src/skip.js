import { looksLikeOutOfOffice } from './intent.js';
import {
  emailDomain, isNoReplyAddress, normalizeEmail, ownMessageText,
} from './parse.js';
import { outsideParties } from './match.js';

function includesAny(haystack, needles) {
  const text = ` ${String(haystack || '').toLowerCase()} `;
  return (needles || []).some((n) => n && text.includes(String(n).toLowerCase()));
}

function domainMatches(domain, list) {
  const d = String(domain || '').toLowerCase();
  return (list || []).some((entry) => d === entry || d.endsWith(`.${entry}`));
}

export function isVendorParty(party, config) {
  const domain = emailDomain(party && party.email);
  if (domainMatches(domain, config.vendorDomains)) return true;
  const name = String((party && party.name) || '').toLowerCase();
  return config.vendorNames.some((vendor) => name.includes(vendor));
}

// Automated / transactional senders: banks, receipts, job boards, billing,
// government notices, software notifications. Never sales correspondence.
export const AUTOMATED_DOMAIN_SUFFIXES = [
  'mercury.com', 'instacart.com', 'indeed.com', 'indeedemail.com',
  'webstaurantstore.com', 'uhaul.com', 'meliopayments.com', 'selective.com',
  'travelers.com', 'enbridgegas.com', 'anthropic.com', 'cloudflare.com',
  'irs.gov', 'github.com',
  'resend.com', 'remotion.dev', 'airgarage.com', 'virtru.com',
  'statefoodsafety.com', 'grubhub.com', 'doordash.com', 'yelp.com',
  'salesforce.com', 'klaviyo.com', 'birchstreet.net', 'arcusplatform.com',
  'maetadata.com', 'ccbss.com', 'amazon.com', 'squareup.com', 'intuit.com',
  'americafirst.com', 'autochlor.com', 'tcilogistics.com', 'trustedtrucking.com',
  'statefarm.com', 'offsetbier.com', 'blaser-ventures.com', 'fluxaloft.com',
  'boxnovo.com', 'theeasternpackaging.com', 'hilfinancial.com', 'pauljfoley.com',
  'adobe.com', 'google.com',
];

const AUTOMATED_LOCAL = /(^|[._+-])(no[-_.]?reply|do[-_.]?not[-_.]?reply|donotreply|notifications?|alerts?|billing|billingalerts?|receipts?|orders?|invoice|invoices|statements?|verify|verification|security|mailer|news|updates?|support|ebill|payments?)([._+-]|$)/i;

const AUTOMATED_SUBJECT = /\b(verification code|security code|2-step code|one[- ]time (code|password)|password|receipt|your order|order confirmation|has been charged|charged your|payment (confirmation|received|scheduled)|bill is ready|invoice is available|statement is ready|unsubscribe)\b/i;

export function isAutomatedParty(party) {
  const email = normalizeEmail(party && party.email);
  const domain = emailDomain(email);
  if (domainMatches(domain, AUTOMATED_DOMAIN_SUFFIXES)) return true;
  const local = email.split('@')[0] || '';
  if (AUTOMATED_LOCAL.test(local)) return true;
  return false;
}

const BULK_CATEGORIES = ['CATEGORY_UPDATES', 'CATEGORY_PROMOTIONS', 'CATEGORY_FORUMS', 'CATEGORY_SOCIAL'];

const BILLING_OWN = /\b(invoice|invoices|payment receipt|payment notice|payment confirmation|payment received|credit[\s-]?card|statement|amount due|paid in full|thank you for (your )?payment)\b/i;
const SALES_OWN = /\b(orders?|ordering|delivery|deliver|pickup|pick[\s-]?up|sysco|products?|cases?|boxes?|bags?|plain|garlic|parm|pretzels?|samples?|pricing)\b/i;
const BILLING_SENDER = /(^|\.)(quickbooks\.com|intuit\.com|squareup\.com|square\.com|paypal\.com|stripe\.com)$/i;

export function isBillingMail(message) {
  const from = normalizeEmail(message && message.from && message.from.email);
  const domain = from.split('@')[1] || '';
  if (BILLING_SENDER.test(domain)) return true;
  const own = ownMessageText(
    (message && message.bodyText) || (message && message.snippet) || '',
  );
  // A human reply in an invoice thread is sales when its own new text is
  // about an order, delivery, product, Sysco, or pickup.
  if (SALES_OWN.test(own)) return false;
  if (BILLING_OWN.test(own)) return true;
  const subject = String((message && message.subject) || '');
  const reply = /^\s*(re|fw|fwd)\s*:/i.test(subject);
  if (!own && !reply && BILLING_OWN.test(subject)) return true;
  return false;
}

export function skipReason(message, config, matchedAccount, context = {}) {
  const labels = message.labelIds || [];
  if (labels.includes('DRAFT') || labels.includes('SPAM') || labels.includes('TRASH') || labels.includes('CHAT')) {
    return 'label';
  }

  const from = message.from || { email: '' };
  const recipients = [...(message.to || []), ...(message.cc || [])];
  const parties = [from, ...recipients];
  const outside = outsideParties(parties, config);
  if (!outside.length) return 'internal';

  const fromInternal = emailDomain(from.email) === config.internalDomain;
  const outsideRecipients = outsideParties(recipients, config);

  const ooo = looksLikeOutOfOffice(
    message.subject,
    message.snippet,
    message.bodyText,
    message.headers || {},
  );

  const headers = message.headers || {};
  // Mail sent to info@ arrives through a Google Group, which stamps every
  // relayed message with a groups.google.com List-Unsubscribe and
  // Precedence: list. That is the group relay, not a newsletter.
  const listUnsub = String(headers['list-unsubscribe'] || '');
  const viaGoogleGroup = /groups\.google\.com|googlegroups/i.test(listUnsub)
    || /googlegroups\.com/i.test(String(headers['list-id'] || '') + String(headers.sender || ''));
  if (!ooo && listUnsub && !viaGoogleGroup) return 'newsletter';
  const precedence = String(headers.precedence || '').toLowerCase();
  if (!ooo && ['bulk', 'junk'].includes(precedence)) return 'newsletter';
  if (!ooo && precedence === 'list' && !viaGoogleGroup) return 'newsletter';
  if (viaGoogleGroup && /formsubmit/i.test(String(from.email || ''))) return 'notification';

  const autoSubmitted = String(headers['auto-submitted'] || '').toLowerCase();
  if (!ooo && autoSubmitted && autoSubmitted !== 'no') return 'auto-reply';
  if (!ooo && (headers['x-autoreply'] || headers['x-auto-response-suppress'])) return 'auto-reply';
  if (!ooo && /^\s*(auto(matic)?\s*(reply|response)|out of office)\b/i.test(message.subject || '')) {
    return 'auto-reply';
  }

  if (parties.some((p) => isNoReplyAddress(p.email))) return 'noreply';

  // Vendor mail is skipped only when the other side of the conversation is
  // the vendor. A distributor merely cc'd on a prospect thread does not make
  // the prospect's reply vendor mail.
  const counterparty = context.party || (fromInternal ? outsideRecipients[0] : from);
  if (counterparty && isVendorParty(counterparty, config)) return 'vendor';
  const recipientsAreVendors = outsideRecipients.every((p) => isVendorParty(p, config));
  if (fromInternal && outsideRecipients.length && recipientsAreVendors) {
    return 'vendor';
  }
  if (!fromInternal && isVendorParty(from, config)) return 'vendor';

  if (!fromInternal && counterparty && isAutomatedParty(counterparty)) return 'notification';
  const recipientsAreAutomated = outsideRecipients.every((p) => isAutomatedParty(p));
  if (fromInternal && outsideRecipients.length && recipientsAreAutomated) {
    return 'notification';
  }
  if (!fromInternal && labels.some((l) => BULK_CATEGORIES.includes(l)) && !matchedAccount) {
    return 'notification';
  }
  if (!fromInternal && !matchedAccount && AUTOMATED_SUBJECT.test(message.subject || '')) {
    return 'notification';
  }

  if (/\b(resume|job application|applicant|now hiring)\b/i.test(`${message.subject || ''} ${message.snippet || ''}`)) {
    return 'applicant';
  }

  // Permits, tax-exempt certificates and settlement paperwork are admin, not sales.
  if (/\b(permits?|tax[- ]exempt|settlement|inspection results)\b/i.test(message.subject || '')) {
    return 'admin';
  }

  if (matchedAccount && matchedAccount.status === 'active') {
    // Pure invoice notices stay skipped. A human order, delivery, or pickup
    // reply still logs, even when the thread subject mentions an invoice.
    const own = ownMessageText(message.bodyText || message.snippet || '');
    const subject = String(message.subject || '');
    if (!SALES_OWN.test(own) && includesAny(` ${subject} `, ['invoice', 'statement', 'receipt', 'payment'])) {
      return 'customer-order';
    }
  }

  return null;
}

export function isInternalEmail(email, config) {
  return emailDomain(normalizeEmail(email)) === config.internalDomain;
}
