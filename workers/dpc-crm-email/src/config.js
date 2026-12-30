// Defaults for skip lists and runtime flags. wrangler.toml [vars] and
// secrets override these. Keep skip lists configurable without a code change.

export const DEFAULT_FREEMAIL_DOMAINS = [
  'gmail.com', 'googlemail.com', 'yahoo.com', 'ymail.com', 'outlook.com',
  'hotmail.com', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'mac.com',
  'aol.com', 'proton.me', 'protonmail.com',
  // Regional ISP mailboxes: the domain says nothing about the business.
  'xmission.com', 'comcast.net', 'q.com', 'msn.com',
];

export const DEFAULT_SHARED_DOMAINS = [
  'sodexo.com', 'aramark.com', 'compass-usa.com', 'compassgroup.com',
  'levyrestaurants.com', 'levy.com', 'delaware-north.com', 'centerplate.com',
];

export const DEFAULT_VENDOR_DOMAINS = [
  'usfoods.com', 'sysco.com', 'uline.com', 'squareup.com', 'square.com',
  'amazon.com', 'amazonaws.com', 'intuit.com', 'quickbooks.com',
  'paypal.com', 'stripe.com', 'shopify.com',
];

export const DEFAULT_VENDOR_NAMES = [
  'us foods', 'sysco', 'uline', 'square', 'amazon',
];

export const DEFAULT_ORDER_KEYWORDS = [
  'invoice', 'purchase order', 'p.o.', ' po ', 'order confirmation',
  'your order', 'statement', 'receipt', 'packing slip', 'bill of lading',
];

export const SAMPLE_KEYWORDS = [
  'sample', 'samples', 'sampling', 'taste test', 'try a case', 'send a case',
];

function splitList(value, fallback) {
  if (value == null || String(value).trim() === '') return fallback.slice();
  return String(value).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}

function flagOn(value, defaultOn) {
  if (value == null || value === '') return defaultOn;
  const v = String(value).trim().toLowerCase();
  if (['0', 'false', 'off', 'no'].includes(v)) return false;
  if (['1', 'true', 'on', 'yes'].includes(v)) return true;
  return defaultOn;
}

export function loadConfig(env = {}) {
  const mailboxes = splitList(env.MAILBOXES, [
    'emery@dangerouspretzel.com',
    'drew@dangerouspretzel.com',
  ]);
  return {
    logOnly: flagOn(env.LOG_ONLY, true),
    crmWritesEnabled: flagOn(env.CRM_WRITES_ENABLED, false),
    dpcLogUrl: String(env.DPC_LOG_URL || 'https://dpc-log.drew-f39.workers.dev').replace(/\/$/, ''),
    salesCrmPath: env.SALES_CRM_PATH || '/dangpretz/sales-crm',
    mailboxes,
    internalDomain: String(env.INTERNAL_DOMAIN || 'dangerouspretzel.com').toLowerCase(),
    ownerEmail: String(env.OWNER_EMAIL || 'drew@dangerouspretzel.com').toLowerCase(),
    repEmail: String(env.REP_EMAIL || 'emery@dangerouspretzel.com').toLowerCase(),
    repId: String(env.REP_ID || '4569'),
    resyncDays: Number(env.RESYNC_DAYS || 7),
    maxMessagesPerMailbox: Number(env.MAX_MESSAGES_PER_MAILBOX || 40),
    healthStaleMinutes: Number(env.HEALTH_STALE_MINUTES || 30),
    freemailDomains: splitList(env.SKIP_FREEMAIL_DOMAINS, DEFAULT_FREEMAIL_DOMAINS),
    sharedDomains: splitList(env.SKIP_SHARED_DOMAINS, DEFAULT_SHARED_DOMAINS),
    vendorDomains: splitList(env.SKIP_VENDOR_DOMAINS, DEFAULT_VENDOR_DOMAINS),
    vendorNames: splitList(env.SKIP_VENDOR_NAMES, DEFAULT_VENDOR_NAMES),
    orderKeywords: splitList(env.CUSTOMER_ORDER_KEYWORDS, DEFAULT_ORDER_KEYWORDS),
    writeToken: env.DPC_LOG_WRITE_TOKEN || '',
    staffToken: env.DPC_LOG_STAFF_TOKEN || '',
    adminToken: env.ADMIN_TOKEN || '',
    alertWebhookUrl: env.ALERT_WEBHOOK_URL || '',
    googleServiceAccountJson: env.GOOGLE_SERVICE_ACCOUNT_JSON || '',
    googleClientId: env.GOOGLE_CLIENT_ID || '',
    googleClientSecret: env.GOOGLE_CLIENT_SECRET || '',
    refreshTokens: {
      'emery@dangerouspretzel.com': env.GMAIL_REFRESH_TOKEN_EMERY || '',
      'drew@dangerouspretzel.com': env.GMAIL_REFRESH_TOKEN_DREW || '',
    },
  };
}

export function crmWritesAllowed(config) {
  return config.crmWritesEnabled === true && config.logOnly === false;
}
