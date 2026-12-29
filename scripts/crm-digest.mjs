#!/usr/bin/env node
// Morning and weekly Sales CRM digests. Reads dpc-log with a staff token.

import {
  DPC_LOG_ORIGIN,
  STAFF_AUTH_ORIGIN,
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

async function staffToken(pin) {
  const response = await fetch(`${DPC_LOG_ORIGIN}/dangpretz/staff-auth`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: STAFF_AUTH_ORIGIN,
    },
    body: JSON.stringify({ code: pin }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.token) {
    throw new Error(`staff-auth failed: HTTP ${response.status}`);
  }
  return body.token;
}

async function fetchLog(path, token) {
  const response = await fetch(`${DPC_LOG_ORIGIN}${path}?_t=${Date.now()}`, {
    headers: { 'X-Staff-Token': token },
  });
  if (!response.ok) {
    throw new Error(`GET ${path} failed: HTTP ${response.status}`);
  }
  return response.json();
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
  const token = await staffToken(pin);
  const [logs, plannerLogs] = await Promise.all([
    fetchLog('/dangpretz/sales-crm', token),
    fetchLog('/dangpretz/delivery-planner', token),
  ]);
  const digest = emery
    ? buildEmeryDigest({ logs, plannerLogs })
    : buildWeeklyDigest({ logs, plannerLogs });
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
