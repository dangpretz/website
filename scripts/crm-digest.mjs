#!/usr/bin/env node
// Morning and weekly Sales CRM digests. Auth and fetch match the CRM UI.

import {
  DELIVERY_PLANNER_PATH,
  SALES_CRM_PATH,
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

function usage() {
  return `Usage:
  PLANNER_ADMIN_PIN=... node scripts/crm-digest.mjs --emery
  PLANNER_ADMIN_PIN=... node scripts/crm-digest.mjs --weekly
  Add --json for JSON, or --html for HTML. Default is plain text.
`;
}

async function main(argv) {
  const emery = argv.includes('--emery');
  const weekly = argv.includes('--weekly');
  const asJson = argv.includes('--json');
  const asHtml = argv.includes('--html');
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
  const [logs, plannerLogs] = await Promise.all([
    fetchStaffLog(SALES_CRM_PATH, token),
    fetchStaffLog(DELIVERY_PLANNER_PATH, token),
  ]);
  const state = assertSalesCrmLoaded(logs);
  const digest = emery
    ? buildEmeryDigest({ logs, plannerLogs })
    : buildWeeklyDigest({ logs, plannerLogs });
  digest.accountCount = state.accounts.size;
  digest.taskCount = state.tasks.size;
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
