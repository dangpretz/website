import { loadConfig } from '../src/config.js';
import { replayCrm } from '../src/crm-state.js';

export function testConfig(overrides = {}) {
  return loadConfig({
    LOG_ONLY: 'true',
    CRM_WRITES_ENABLED: 'false',
    ...overrides,
  });
}

export function sampleState() {
  return replayCrm([
    {
      action: 'create_account',
      id: 'acct-venue',
      name: 'Hopkins Brewing',
      status: 'prospect',
      contactEmail: 'cole@hopkinsbrewing.com',
      repId: '4569',
    },
    {
      action: 'create_account',
      id: 'acct-gmail',
      name: 'Paxton Pub',
      status: 'active',
      contactEmail: 'paxtonpub@gmail.com',
      repId: '4569',
    },
    {
      action: 'create_account',
      id: 'acct-delta',
      name: 'Delta Center',
      status: 'active',
      contactEmail: 'dbalzly@levyrestaurants.com',
      repId: '4569',
    },
    {
      action: 'create_contact',
      id: 'c1',
      accountId: 'acct-venue',
      name: 'Cole',
      email: 'cole@hopkinsbrewing.com',
    },
  ]);
}

export function gmailRaw({
  id = 'm1',
  threadId = 't1',
  from = 'Cole <cole@hopkinsbrewing.com>',
  to = 'emery@dangerouspretzel.com',
  cc = '',
  subject = 'Pretzel pricing',
  snippet = 'Can you send pricing?',
  labels = ['INBOX'],
  extraHeaders = [],
  body = '',
  internalDate = Date.parse('2026-12-29T18:00:00Z'),
} = {}) {
  const headers = [
    { name: 'From', value: from },
    { name: 'To', value: to },
    { name: 'Subject', value: subject },
    { name: 'Message-ID', value: `<${id}@mail.example>` },
    ...extraHeaders,
  ];
  if (cc) headers.push({ name: 'Cc', value: cc });
  const payload = { headers, mimeType: 'text/plain' };
  if (body) {
    payload.body = { data: Buffer.from(body, 'utf8').toString('base64url') };
  }
  return {
    id,
    threadId,
    labelIds: labels,
    snippet,
    internalDate: String(internalDate),
    payload,
  };
}
