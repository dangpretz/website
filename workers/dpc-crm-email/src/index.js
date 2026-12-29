import { crmWritesAllowed, loadConfig } from './config.js';
import { createGmailClient } from './gmail.js';
import { fetchSalesCrm } from './crm-log.js';
import { createKvStore } from './store.js';
import { healthStatus, maybeAlert, runSync } from './sync.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function authorized(request, config) {
  if (!config.adminToken) return false;
  const url = new URL(request.url);
  const header = request.headers.get('Authorization') || '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
  const token = bearer || url.searchParams.get('token') || '';
  return token === config.adminToken;
}

async function runAndReport(env) {
  const config = loadConfig(env);
  const store = createKvStore(env.CRM_EMAIL_STATE);
  const gmail = createGmailClient(config);
  try {
    const health = await runSync({ config, store, gmail });
    const status = healthStatus(health, config);
    if (!status.ok) await maybeAlert(config, status);
    return health;
  } catch (err) {
    const health = await store.getHealth();
    await maybeAlert(config, healthStatus(health, config));
    throw err;
  }
}

export default {
  async fetch(request, env) {
    const config = loadConfig(env);
    const store = createKvStore(env.CRM_EMAIL_STATE);
    const url = new URL(request.url);

    if (url.pathname === '/health') {
      const health = await store.getHealth();
      const status = healthStatus(health, config);
      return json({
        ok: status.ok,
        stale: status.stale,
        ageMinutes: status.ageMinutes,
        logOnly: !crmWritesAllowed(config),
        lastSuccessAt: health && health.lastSuccessAt,
        error: health && health.error,
      }, status.ok ? 200 : 503);
    }

    if (url.pathname === '/review') {
      if (!authorized(request, config)) return json({ error: 'unauthorized' }, 401);
      const rows = await store.listReview(200);
      return json({ logOnly: !crmWritesAllowed(config), rows });
    }

    if (url.pathname === '/sync' && request.method === 'POST') {
      if (!authorized(request, config)) return json({ error: 'unauthorized' }, 401);
      const health = await runAndReport(env);
      return json(health);
    }

    // Read-only export for offline dry runs. Admin token required. Never
    // writes the CRM, never touches cursors, seen keys, or the review log.
    if (url.pathname === '/dryrun/messages') {
      if (!authorized(request, config)) return json({ error: 'unauthorized' }, 401);
      const mailbox = String(url.searchParams.get('mailbox') || '').toLowerCase();
      if (!config.mailboxes.includes(mailbox)) return json({ error: 'unknown mailbox' }, 400);
      const gmail = createGmailClient(config);
      const idsParam = url.searchParams.get('ids');
      if (idsParam) {
        const ids = idsParam.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 20);
        const full = url.searchParams.get('full') === '1';
        const messages = [];
        for (const id of ids) {
          try {
            messages.push(await gmail.getMessage(mailbox, id, { full }));
          } catch (err) {
            messages.push({ id, error: err.message || String(err) });
          }
        }
        return json({ mailbox, messages });
      }
      const q = url.searchParams.get('q') || '';
      const page = await gmail.listMessages(mailbox, q, url.searchParams.get('pageToken') || undefined);
      return json({
        mailbox, q, messages: page.messages || [], nextPageToken: page.nextPageToken || null,
      });
    }

    if (url.pathname === '/dryrun/crm') {
      if (!authorized(request, config)) return json({ error: 'unauthorized' }, 401);
      const logs = await fetchSalesCrm(config);
      return json({ rows: Array.isArray(logs) ? logs.length : null });
    }

    return json({ error: 'not found' }, 404);
  },

  async scheduled(_event, env, ctx) {
    ctx.waitUntil((async () => {
      const config = loadConfig(env);
      const store = createKvStore(env.CRM_EMAIL_STATE);
      const before = healthStatus(await store.getHealth(), config);
      if (before.stale) await maybeAlert(config, before);
      await runAndReport(env);
    })());
  },
};
