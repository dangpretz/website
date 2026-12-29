import { emailDomain, normalizeEmail } from './parse.js';

export function skipDomainMatch(domain, config) {
  const d = String(domain || '').toLowerCase();
  if (!d) return true;
  if (d === config.internalDomain) return true;
  if (config.freemailDomains.includes(d)) return true;
  if (config.sharedDomains.includes(d)) return true;
  if (config.vendorDomains.includes(d)) return true;
  return false;
}

export function buildMatchIndex(state, config) {
  const byEmail = new Map();
  const byDomain = new Map();

  const addEmail = (email, accountId) => {
    const key = normalizeEmail(email);
    if (!key || !accountId || !state.accounts.has(accountId)) return;
    if (!byEmail.has(key)) byEmail.set(key, accountId);
  };

  state.accounts.forEach((account) => {
    addEmail(account.contactEmail, account.id);
    const domain = emailDomain(account.contactEmail);
    if (domain && !skipDomainMatch(domain, config)) {
      if (!byDomain.has(domain)) byDomain.set(domain, account.id);
    }
  });

  state.contacts.forEach((contact) => {
    addEmail(contact.email, contact.accountId);
    const domain = emailDomain(contact.email);
    if (domain && !skipDomainMatch(domain, config) && state.accounts.has(contact.accountId)) {
      if (!byDomain.has(domain)) byDomain.set(domain, contact.accountId);
    }
  });

  return { byEmail, byDomain };
}

export function matchAccount(email, index, config) {
  const key = normalizeEmail(email);
  if (!key) return null;
  if (index.byEmail.has(key)) {
    return { accountId: index.byEmail.get(key), via: 'email' };
  }
  const domain = emailDomain(key);
  if (!skipDomainMatch(domain, config) && index.byDomain.has(domain)) {
    return { accountId: index.byDomain.get(domain), via: 'domain' };
  }
  return null;
}

export function outsideParties(addresses, config) {
  return (addresses || []).filter((addr) => {
    const domain = emailDomain(addr.email);
    return domain && domain !== config.internalDomain;
  });
}

export function accountNameFromParty(party) {
  if (party && party.name) return party.name;
  const domain = emailDomain(party && party.email);
  if (!domain) return (party && party.email) || 'Unknown prospect';
  const base = domain.split('.')[0] || domain;
  return base.charAt(0).toUpperCase() + base.slice(1);
}
