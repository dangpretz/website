#!/usr/bin/env node
// Optional one-off backfill. The live worker does NOT import historical mail.
// Usage:
//   LOG_ONLY=true node scripts/backfill.mjs --since 2026-12-01 --mailbox emery@dangerouspretzel.com
// Requires the same Gmail + dpc-log secrets as the worker. Defaults to dry-run.

import { loadConfig, crmWritesAllowed } from '../src/config.js';
import { createGmailClient } from '../src/gmail.js';
import { fetchSalesCrm, appendSalesCrm } from '../src/crm-log.js';
import { replayCrm, applyProposed } from '../src/crm-state.js';
import { processMessage } from '../src/process.js';
import { gmailAfterQuery } from '../src/dates.js';

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  if (i === -1) return fallback;
  return process.argv[i + 1] || fallback;
}

const since = arg('--since');
const mailboxArg = arg('--mailbox');
const limit = Number(arg('--limit', '200'));
if (!since) {
  console.error('Required: --since YYYY-MM-DD');
  process.exit(1);
}

const config = loadConfig(process.env);
const mailboxes = mailboxArg ? [mailboxArg] : config.mailboxes;
const gmail = createGmailClient(config);
const state = replayCrm(await fetchSalesCrm(config));
const seen = new Set();
let processed = 0;

for (const mailbox of mailboxes) {
  let pageToken;
  const query = gmailAfterQuery(new Date(`${since}T12:00:00Z`));
  do {
    const page = await gmail.listMessages(mailbox, query, pageToken);
    for (const item of page.messages || []) {
      if (processed >= limit) break;
      const raw = await gmail.getMessage(mailbox, item.id, { full: true });
      const result = processMessage({
        raw,
        mailbox,
        state,
        config,
        alreadySeen: (key) => seen.has(key),
      });
      result.keys.forEach((k) => seen.add(k));
      if (result.skipped) {
        console.log(JSON.stringify({ mailbox, id: item.id, skipped: result.skipped }));
        continue;
      }
      console.log(JSON.stringify({
        mailbox,
        id: item.id,
        dryRun: !crmWritesAllowed(config),
        actions: result.actions.map((a) => a.action),
      }));
      if (crmWritesAllowed(config)) {
        for (const action of result.actions) await appendSalesCrm(config, action);
      }
      applyProposed(state, result.actions);
      processed += 1;
    }
    pageToken = page.nextPageToken;
  } while (pageToken && processed < limit);
}

console.log(JSON.stringify({ done: true, processed, dryRun: !crmWritesAllowed(config) }));
