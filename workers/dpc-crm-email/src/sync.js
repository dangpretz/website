import { crmWritesAllowed } from './config.js';
import { appendSalesCrm, fetchSalesCrm } from './crm-log.js';
import { applyProposed, replayCrm } from './crm-state.js';
import { gmailAfterQuery } from './dates.js';
import { historyExpired } from './gmail.js';
import {
  looksLikeForward, parseAddress, parseAddressList, headerMap,
} from './parse.js';
import { processMessage } from './process.js';
import { nudgeActions } from './tasks.js';

function log(event, extra = {}) {
  console.log(JSON.stringify({ event, ...extra }));
}

async function loadMessage(gmail, mailbox, id, config) {
  const meta = await gmail.getMessage(mailbox, id, { full: false });
  const headers = headerMap(meta.payload && meta.payload.headers);
  const from = parseAddress(headers.from);
  const to = parseAddressList(headers.to);
  const cc = parseAddressList(headers.cc);
  const recipients = [...to, ...cc].map((r) => r.email);
  if (looksLikeForward(
    headers.subject,
    from && from.email,
    recipients,
    config.ownerEmail,
    config.repEmail,
  )) {
    return gmail.getMessage(mailbox, id, { full: true });
  }
  return meta;
}

async function collectHistoryIds(gmail, mailbox, startHistoryId) {
  const ids = [];
  let pageToken;
  let latestHistoryId = startHistoryId;
  do {
    const page = await gmail.listHistory(mailbox, startHistoryId, pageToken);
    latestHistoryId = page.historyId || latestHistoryId;
    (page.history || []).forEach((entry) => {
      (entry.messagesAdded || []).forEach((added) => {
        if (added.message && added.message.id) ids.push(added.message.id);
      });
    });
    pageToken = page.nextPageToken;
  } while (pageToken);
  return { ids: [...new Set(ids)], latestHistoryId };
}

async function collectResyncIds(gmail, mailbox, sinceDate) {
  const ids = [];
  let pageToken;
  const query = gmailAfterQuery(sinceDate);
  do {
    const page = await gmail.listMessages(mailbox, query, pageToken);
    (page.messages || []).forEach((m) => { if (m.id) ids.push(m.id); });
    pageToken = page.nextPageToken;
  } while (pageToken);
  return [...new Set(ids)];
}

async function commitActions(config, store, actions, meta) {
  if (!actions.length) return;
  if (!crmWritesAllowed(config)) {
    await store.appendReview({
      at: new Date().toISOString(),
      mode: 'log_only',
      ...meta,
      actions,
    });
    log('review', { mailbox: meta.mailbox, actions: actions.length, skipped: meta.skipped || null });
    return;
  }
  for (const action of actions) {
    await appendSalesCrm(config, action);
  }
}

async function syncMailbox({
  mailbox, gmail, store, config, state, now,
}) {
  const cursor = await store.getCursor(mailbox);
  if (!cursor || !cursor.historyId) {
    const profile = await gmail.getProfile(mailbox);
    await store.setCursor(mailbox, {
      historyId: String(profile.historyId),
      initializedAt: now.toISOString(),
      lastSuccessAt: now.toISOString(),
      mode: 'live',
    });
    log('cursor_initialized', { mailbox, historyId: profile.historyId });
    return {
      mailbox, initialized: true, processed: 0, skipped: 0, actions: 0,
    };
  }

  let ids = [];
  let latestHistoryId = cursor.historyId;
  let recovered = false;
  try {
    const collected = await collectHistoryIds(gmail, mailbox, cursor.historyId);
    ids = collected.ids;
    latestHistoryId = collected.latestHistoryId;
  } catch (err) {
    if (!historyExpired(err)) throw err;
    recovered = true;
    const last = cursor.lastSuccessAt ? new Date(cursor.lastSuccessAt) : now;
    const bound = new Date(now.getTime() - config.resyncDays * 86400000);
    const since = last < bound ? bound : new Date(last.getTime() - 86400000);
    ids = await collectResyncIds(gmail, mailbox, since);
    const profile = await gmail.getProfile(mailbox);
    latestHistoryId = String(profile.historyId);
    log('history_resync', { mailbox, since: since.toISOString(), count: ids.length });
  }

  const cap = config.maxMessagesPerMailbox;
  const batch = ids.slice(0, cap);
  let processed = 0;
  let skipped = 0;
  let actionCount = 0;

  for (const id of batch) {
    let raw;
    try {
      raw = await loadMessage(gmail, mailbox, id, config);
    } catch (err) {
      // A message deleted or moved after it showed up in history returns 404.
      // Skip it instead of failing the whole mailbox sync on every run.
      if (err && err.status === 404) {
        await store.markSeen([`gmail:${mailbox}:${id}`]);
        skipped += 1;
        log('message_gone', { mailbox, gmailMessageId: id });
        continue;
      }
      throw err;
    }
    if (await store.hasSeen(`gmail:${mailbox}:${id}`)) {
      skipped += 1;
      continue;
    }
    const result = processMessage({
      raw,
      mailbox,
      state,
      config,
      now,
      alreadySeen: () => false,
    });
    const rfcKey = result.keys.find((k) => k.startsWith('rfc:'));
    if (rfcKey && await store.hasSeen(rfcKey)) {
      await store.markSeen(result.keys);
      skipped += 1;
      continue;
    }
    if (result.skipped) {
      await store.markSeen(result.keys);
      skipped += 1;
      if (!crmWritesAllowed(config) && result.skipped !== 'duplicate') {
        await store.appendReview({
          at: now.toISOString(),
          mode: 'log_only',
          mailbox,
          skipped: result.skipped,
          gmailMessageId: id,
          subject: result.message && result.message.subject,
        });
      }
      continue;
    }
    await commitActions(config, store, result.actions, {
      mailbox,
      gmailMessageId: id,
      subject: result.message.subject,
    });
    applyProposed(state, result.actions);
    await store.markSeen(result.keys);
    processed += 1;
    actionCount += result.actions.length;
  }

  const remaining = ids.length - batch.length;
  if (remaining > 0) {
    log('batch_capped', { mailbox, remaining });
    // Keep the old history cursor so the next cron continues from the same
    // startHistoryId; already-seen ids are skipped.
  } else {
    await store.setCursor(mailbox, {
      ...cursor,
      historyId: String(latestHistoryId),
      lastSuccessAt: now.toISOString(),
      lastRecoveredAt: recovered ? now.toISOString() : cursor.lastRecoveredAt,
      mode: recovered ? 'resync' : 'live',
    });
  }

  return {
    mailbox, processed, skipped, actions: actionCount, recovered, remaining,
  };
}

export async function runSync({
  config, store, gmail, now = new Date(), fetchCrm = fetchSalesCrm,
}) {
  const started = now.toISOString();
  const health = {
    startedAt: started,
    ok: false,
    mailboxes: {},
    error: null,
  };
  try {
    const logs = await fetchCrm(config);
    const state = replayCrm(logs);
    const results = [];
    for (const mailbox of config.mailboxes) {
      const result = await syncMailbox({
        mailbox, gmail, store, config, state, now,
      });
      results.push(result);
      health.mailboxes[mailbox] = result;
    }

    const nudges = nudgeActions({ state, config, now });
    if (nudges.length) {
      await commitActions(config, store, nudges, { mailbox: 'nudge-scan', subject: 'Nudge scan' });
      applyProposed(state, nudges);
    }

    health.ok = true;
    health.finishedAt = new Date().toISOString();
    health.lastSuccessAt = health.finishedAt;
    health.nudges = nudges.length;
    health.logOnly = !crmWritesAllowed(config);
    await store.setHealth(health);
    log('sync_ok', { mailboxes: health.mailboxes, nudges: nudges.length, logOnly: health.logOnly });
    return health;
  } catch (err) {
    health.error = err.message || String(err);
    health.finishedAt = new Date().toISOString();
    const prev = await store.getHealth();
    health.lastSuccessAt = prev && prev.lastSuccessAt;
    await store.setHealth(health);
    log('sync_error', { error: health.error });
    throw err;
  }
}

export function healthStatus(health, config, now = new Date()) {
  if (!health || !health.lastSuccessAt) {
    return {
      ok: false, stale: true, reason: 'never_synced', health,
    };
  }
  const ageMs = now.getTime() - Date.parse(health.lastSuccessAt);
  const stale = ageMs > config.healthStaleMinutes * 60000;
  return {
    ok: Boolean(health.ok) && !stale,
    stale,
    ageMinutes: Math.round(ageMs / 60000),
    health,
  };
}

export async function maybeAlert(config, status) {
  if (status.ok) return;
  log('health_alert', { stale: status.stale, reason: status.reason || (status.health && status.health.error) });
  if (!config.alertWebhookUrl) return;
  try {
    await fetch(config.alertWebhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'dpc-crm-email',
        ok: false,
        stale: status.stale,
        health: status.health,
      }),
    });
  } catch (err) {
    log('health_alert_failed', { error: err.message });
  }
}
