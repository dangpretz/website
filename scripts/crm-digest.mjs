#!/usr/bin/env node
// Morning and weekly Sales CRM digests. Auth and fetch match the CRM UI.

import {
  DELIVERY_PLANNER_PATH,
  SALES_CRM_PATH,
  STAFF_DIRECTORY_PATH,
  assertSalesCrmLoaded,
  fetchStaffLog,
  loginWithStaffPin,
} from './sales-crm-log.js';
import {
  buildEmeryDigest,
  buildWeeklyDigest,
  renderEmeryHtml,
  renderEmeryText,
  renderWeeklyHtml,
  renderWeeklyText,
} from './sales-crm-digest.js';
import { resolveRepIds } from './sales-crm-rep.js';

function usage() {
  return `Usage:
  PLANNER_ADMIN_PIN=... node scripts/crm-digest.mjs --emery
  PLANNER_ADMIN_PIN=... node scripts/crm-digest.mjs --weekly
  Add --json for JSON, --html for HTML, or --debug for rep-match counts.
`;
}

function repCounts(state, repIds) {
  const ids = repIds.map(String);
  const accounts = [...state.accounts.values()];
  const matched = accounts.filter((a) => ids.includes(String(a.repId || '')));
  const openTasks = [...state.tasks.values()].filter((t) => (
    String(t.done) !== 'true' && (!t.repId || ids.includes(String(t.repId)))
  ));
  return {
    accountsTotal: accounts.length,
    accountsMatched: matched.length,
    openTasksForRep: openTasks.length,
    repIds: ids,
  };
}

async function main(argv) {
  const emery = argv.includes('--emery');
  const weekly = argv.includes('--weekly');
  const asJson = argv.includes('--json');
  const asHtml = argv.includes('--html');
  const debug = argv.includes('--debug');
  if (emery === weekly) {
    process.stderr.write(usage());
    process.exitCode = 1;
    return;
  }
  const pin = process.env.PLANNER_ADMIN_PIN;
  if (!pin) {
    process.stderr.write('PLANNER_ADMIN_PIN is required.\n');
    process.exitCode = 1;
    return;
  }
  const token = await loginWithStaffPin(pin);
  const [logs, plannerLogs, staffLogs] = await Promise.all([
    fetchStaffLog(SALES_CRM_PATH, token),
    fetchStaffLog(DELIVERY_PLANNER_PATH, token),
    fetchStaffLog(STAFF_DIRECTORY_PATH, token),
  ]);
  const state = assertSalesCrmLoaded(logs);
  const repIds = resolveRepIds(staffLogs);
  if (repIds.length < 2) {
    throw new Error('staff directory did not resolve Emery staff ids for emery@dangerouspretzel.com.');
  }
  const counts = repCounts(state, repIds);
  if (debug) {
    process.stderr.write(`${JSON.stringify(counts)}\n`);
  }
  if (!counts.accountsMatched) {
    throw new Error(`0 accounts match Emery rep ids: ${repIds.join(', ')}`);
  }
  const digest = emery
    ? buildEmeryDigest({ logs, plannerLogs, repIds })
    : buildWeeklyDigest({ logs, plannerLogs, repIds });
  digest.accountCount = state.accounts.size;
  digest.taskCount = state.tasks.size;
  digest.repIds = repIds;
  if (asJson) {
    process.stdout.write(`${JSON.stringify(digest, null, 2)}\n`);
    return;
  }
  if (asHtml) {
    process.stdout.write(emery ? renderEmeryHtml(digest) : renderWeeklyHtml(digest));
    return;
  }
  process.stdout.write(emery ? renderEmeryText(digest) : renderWeeklyText(digest));
}

main(process.argv.slice(2)).catch((err) => {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = 1;
});
