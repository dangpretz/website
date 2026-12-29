// Sample follow-up tasks and Active-customer care flags.

import {
  addCalendarDays, denverToday, canonicalStage, taskHasSampleIntent,
} from './sales-crm-workbench.js';

export const SAMPLE_FOLLOWUP_DESC = 'How did the samples go?';
export const SAMPLE_FOLLOWUP_TYPE = 'sample_followup';

export function hasOpenSampleFollowup(tasks, accountId) {
  const list = tasks instanceof Map ? [...tasks.values()] : (tasks || []);
  return list.some((t) => (
    t.accountId === accountId
    && String(t.done) !== 'true'
    && (t.type === SAMPLE_FOLLOWUP_TYPE || /how did the samples go/i.test(t.description || ''))
  ));
}

export function sampleFollowupTask({
  accountId, fromDate, repId, nowIso,
}) {
  return {
    action: 'create_task',
    accountId,
    description: SAMPLE_FOLLOWUP_DESC,
    dueDate: addCalendarDays(fromDate || denverToday(), 4),
    priority: 'medium',
    done: 'false',
    type: SAMPLE_FOLLOWUP_TYPE,
    repId,
    timeStamp: nowIso || new Date().toISOString(),
  };
}

export function deliveryNotesSamples(delivery) {
  const note = (delivery && delivery.deliveryNote) || '';
  const extra = (delivery && delivery.note) || '';
  const customer = (delivery && delivery.customer) || '';
  const blob = `${note} ${extra} ${customer}`;
  return /\bsamples?\b/i.test(blob);
}

function median(nums) {
  if (!nums.length) return 0;
  const sorted = nums.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function daysBetween(a, b) {
  return Math.round((new Date(`${b}T12:00:00Z`) - new Date(`${a}T12:00:00Z`)) / 86400000);
}

export function orderCadence(deliveries) {
  const dates = (deliveries || [])
    .filter((d) => d && ['delivered', 'picked_up'].includes(d.status) && d.date)
    .map((d) => d.date)
    .sort();
  const gaps = [];
  for (let i = 1; i < dates.length; i += 1) gaps.push(daysBetween(dates[i - 1], dates[i]));
  return {
    dates,
    lastDate: dates[dates.length - 1] || '',
    medianGap: median(gaps),
    orderCount: dates.length,
  };
}

export function skusFromDeliveries(deliveries) {
  const skus = new Set();
  (deliveries || []).forEach((d) => {
    if (!d || !['delivered', 'picked_up'].includes(d.status)) return;
    let items = [];
    try { items = JSON.parse(d.lineItems || '[]'); } catch (_) { items = []; }
    (Array.isArray(items) ? items : []).forEach((item) => {
      if (item && item.sku) skus.add(item.sku);
    });
  });
  return [...skus];
}

export function activeCareFlags(account, deliveries, today = denverToday()) {
  if (canonicalStage(account.status) !== 'active') return [];
  const flags = [];
  const cadence = orderCadence(deliveries);
  if (cadence.orderCount >= 2 && cadence.medianGap > 0 && cadence.lastDate) {
    const gap = daysBetween(cadence.lastDate, today);
    if (gap > cadence.medianGap * 1.5) {
      flags.push({
        kind: 'reorder',
        label: 'Reorder overdue',
        detail: `${gap} days since last delivery; usual gap ${Math.round(cadence.medianGap)} days`,
      });
    }
  }
  const skus = skusFromDeliveries(deliveries);
  if (skus.length === 1) {
    flags.push({
      kind: 'upsell',
      label: 'Upsell opportunity',
      detail: `Only ordering ${skus[0]}`,
    });
  }
  return flags;
}

export function pendingReplySuggestions(comms, {
  repId, repIds, isAdmin, accounts,
} = {}) {
  const list = comms || [];
  return list.filter((c) => {
    if (!c || !c.intent || String(c.suggestionAccepted) === 'true') return false;
    if (!c.accountId) return false;
    if (isAdmin || (!repId && !(repIds && repIds.length))) return true;
    const acct = accounts instanceof Map ? accounts.get(c.accountId) : null;
    const ids = (repIds && repIds.length) ? repIds.map(String) : [String(repId)];
    return !acct || !acct.repId || ids.includes(String(acct.repId));
  });
}

export { taskHasSampleIntent };
