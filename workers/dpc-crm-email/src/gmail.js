import { getGmailAccessToken } from './gmail-auth.js';

const GMAIL = 'https://gmail.googleapis.com/gmail/v1';

async function gmailFetch(token, path) {
  const resp = await fetch(`${GMAIL}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const text = await resp.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) { data = { raw: text }; }
  if (!resp.ok) {
    const err = new Error(`Gmail ${path} failed: HTTP ${resp.status}`);
    err.status = resp.status;
    err.body = data;
    throw err;
  }
  return data;
}

export function createGmailClient(config) {
  const tokens = new Map();

  async function tokenFor(mailbox) {
    if (!tokens.has(mailbox)) tokens.set(mailbox, await getGmailAccessToken(config, mailbox));
    return tokens.get(mailbox);
  }

  return {
    async getProfile(mailbox) {
      const token = await tokenFor(mailbox);
      return gmailFetch(token, `/users/${encodeURIComponent(mailbox)}/profile`);
    },

    async listHistory(mailbox, startHistoryId, pageToken) {
      const token = await tokenFor(mailbox);
      const params = new URLSearchParams({
        startHistoryId: String(startHistoryId),
        historyTypes: 'messageAdded',
      });
      if (pageToken) params.set('pageToken', pageToken);
      return gmailFetch(token, `/users/${encodeURIComponent(mailbox)}/history?${params}`);
    },

    async listMessages(mailbox, query, pageToken) {
      const token = await tokenFor(mailbox);
      const params = new URLSearchParams({ q: query, maxResults: '100' });
      if (pageToken) params.set('pageToken', pageToken);
      return gmailFetch(token, `/users/${encodeURIComponent(mailbox)}/messages?${params}`);
    },

    async getMessage(mailbox, id, { full = false } = {}) {
      const token = await tokenFor(mailbox);
      const format = full ? 'full' : 'metadata';
      const params = new URLSearchParams({ format });
      if (!full) {
        ['From', 'To', 'Cc', 'Subject', 'Date', 'Message-ID', 'List-Unsubscribe',
          'Precedence', 'Auto-Submitted', 'X-Autoreply', 'X-Auto-Response-Suppress']
          .forEach((h) => params.append('metadataHeaders', h));
      }
      return gmailFetch(token, `/users/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(id)}?${params}`);
    },
  };
}

export function historyExpired(err) {
  if (!err) return false;
  if (err.status === 404) return true;
  const msg = JSON.stringify(err.body || err.message || '');
  return /historyId|startHistoryId|notFound/i.test(msg) && (err.status === 400 || err.status === 404);
}
