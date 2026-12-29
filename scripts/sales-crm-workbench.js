// Sales CRM phase-1 helpers. Pure functions over the append-only sales-crm
// log plus delivery-planner rows. The CRM page owns rendering and writes.

export const SALES_STAGES = [
  { id: 'prospect', label: 'Prospect' },
  { id: 'contacted', label: 'Contacted' },
  { id: 'engaged', label: 'Engaged' },
  { id: 'samples', label: 'Samples' },
  { id: 'negotiating', label: 'Negotiating' },
  { id: 'active', label: 'Active' },
  { id: 'lost', label: 'Lost / Not now' },
];

export const QUICK_LOG_TYPES = [
  { id: 'call', label: 'Call' },
  { id: 'text', label: 'Text' },
  { id: 'in-person', label: 'Visit' },
  { id: 'voicemail', label: 'Voicemail' },
  { id: 'sample-drop', label: 'Sample drop' },
];

const SAMPLE_RE = /\b(samples?|sample[\s-]?drops?)\b/i;

export function denverToday(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Denver',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const value = (type) => {
    const part = parts.find((p) => p.type === type);
    return part ? part.value : '';
  };
  return `${value('year')}-${value('month').padStart(2, '0')}-${value('day').padStart(2, '0')}`;
}

export function addCalendarDays(ymd, days) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

export function canonicalStage(status) {
  const raw = String(status || 'prospect').trim().toLowerCase();
  if (raw === 'inactive' || raw === 'not-now' || raw === 'not_now') return 'lost';
  if (SALES_STAGES.some((s) => s.id === raw)) return raw;
  return 'prospect';
}

export function stageLabel(status) {
  const id = canonicalStage(status);
  const found = SALES_STAGES.find((s) => s.id === id);
  return found ? found.label : id;
}

export function missingContactFields(account) {
  const missing = [];
  if (!String((account && account.contactEmail) || '').trim()) missing.push('email');
  if (!String((account && account.contactName) || '').trim()) missing.push('name');
  if (!String((account && account.contactPhone) || '').trim()) missing.push('phone');
  return missing;
}

export function normalizeName(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function emailDomain(email) {
  const value = String(email || '').trim().toLowerCase();
  const at = value.lastIndexOf('@');
  return at === -1 ? '' : value.slice(at + 1);
}

export function findDuplicateAccounts(accounts, candidate, excludeId) {
  const name = normalizeName(candidate && candidate.name);
  const email = String((candidate && candidate.contactEmail) || '').trim().toLowerCase();
  const domain = emailDomain(email);
  const freemail = new Set(['gmail.com', 'yahoo.com', 'outlook.com', 'icloud.com', 'hotmail.com']);
  return (accounts || []).filter((account) => {
    if (!account || account.id === excludeId) return false;
    if (name && normalizeName(account.name) === name) return true;
    const otherEmail = String(account.contactEmail || '').trim().toLowerCase();
    if (email && otherEmail && email === otherEmail) return true;
    if (domain && !freemail.has(domain) && emailDomain(otherEmail) === domain) return true;
    return false;
  });
}

export function taskHasSampleIntent(task) {
  if (!task) return false;
  const tagged = String(task.type || '').toLowerCase();
  if (tagged === 'samples' || tagged === 'sample') return true;
  return SAMPLE_RE.test(task.description || '');
}

export function originalDueDate(task) {
  return (task && (task.originalDueDate || task.dueDate)) || '';
}

export function snoozeCount(task) {
  const n = Number(task && task.snoozeCount);
  return Number.isFinite(n) ? n : 0;
}

export function snoozeDueDate(today, preset, picked) {
  if (preset === '1d') return addCalendarDays(today, 1);
  if (preset === '3d') return addCalendarDays(today, 3);
  if (preset === '1w') return addCalendarDays(today, 7);
  return picked || today;
}

function lastCommDate(comms, accountId) {
  let last = '';
  (comms || []).forEach((c) => {
    if (c.accountId === accountId && c.date && c.date > last) last = c.date;
  });
  return last;
}

function daysBetween(fromYmd, toYmd) {
  if (!fromYmd || !toYmd) return Infinity;
  const a = new Date(`${fromYmd}T12:00:00Z`);
  const b = new Date(`${toYmd}T12:00:00Z`);
  return Math.floor((b - a) / 86400000);
}

export function visibleAccounts(accounts, {
  repId, repIds, isAdmin, mineOnly,
}) {
  const list = accounts instanceof Map ? [...accounts.values()] : (accounts || []);
  if (isAdmin || !mineOnly) return list;
  const ids = (repIds && repIds.length) ? repIds.map(String) : [String(repId || '')];
  return list.filter((a) => ids.includes(String(a.repId || '')));
}

export function todayQueue({
  accounts, tasks, comms, today, repId, repIds, isAdmin,
}) {
  const mine = visibleAccounts(accounts, {
    repId, repIds, isAdmin, mineOnly: !isAdmin,
  });
  const mineIds = new Set(mine.map((a) => a.id));
  const openTasks = [...(tasks instanceof Map ? tasks.values() : tasks || [])]
    .filter((t) => String(t.done) !== 'true' && (!t.accountId || mineIds.has(t.accountId) || isAdmin));
  const overdue = openTasks.filter((t) => t.dueDate && t.dueDate < today)
    .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
  const dueToday = openTasks.filter((t) => t.dueDate === today);
  const openByAccount = new Map();
  openTasks.forEach((t) => {
    if (!t.accountId) return;
    if (!openByAccount.has(t.accountId)) openByAccount.set(t.accountId, []);
    openByAccount.get(t.accountId).push(t);
  });
  const stale = mine.filter((account) => {
    const stage = canonicalStage(account.status);
    const openStage = ['prospect', 'contacted', 'engaged', 'samples', 'negotiating'];
    if (!openStage.includes(stage)) return false;
    const last = lastCommDate(comms, account.id);
    const noRecent = !last || daysBetween(last, today) >= 14;
    const noOpen = !(openByAccount.get(account.id) || []).length;
    return noRecent || noOpen;
  }).sort((a, b) => a.name.localeCompare(b.name));

  return {
    overdue,
    dueToday,
    stale,
    counts: {
      overdue: overdue.length,
      dueToday: dueToday.length,
      stale: stale.length,
    },
  };
}

export function confirmedDeliveryCustomers(deliveries, normalize = (x) => x) {
  const names = new Set();
  (deliveries || []).forEach((d) => {
    if (!d || d._deleted) return; // eslint-disable-line no-underscore-dangle
    if (!['delivered', 'picked_up'].includes(d.status)) return;
    const key = normalize(d.customer || '');
    if (key) names.add(String(key).trim().toLowerCase());
  });
  return names;
}

export function accountsSuggestedActive(accounts, deliveries, normalize = (x) => x) {
  const delivered = confirmedDeliveryCustomers(deliveries, normalize);
  const list = accounts instanceof Map ? [...accounts.values()] : (accounts || []);
  return list.filter((account) => {
    if (canonicalStage(account.status) === 'active') return false;
    if (canonicalStage(account.status) === 'lost') return false;
    const key = normalize(account.name || '');
    if (!key) return false;
    return delivered.has(String(key).trim().toLowerCase())
      || delivered.has(String(account.name || '').trim().toLowerCase());
  });
}

export function sampleBoard({
  accounts, tasks, samples, comms,
}) {
  const accountName = (id) => {
    const list = accounts instanceof Map ? null : (accounts || []);
    const acct = accounts instanceof Map
      ? accounts.get(id)
      : list.find((a) => a.id === id);
    return acct ? acct.name : 'Unknown';
  };
  const requested = [...(tasks instanceof Map ? tasks.values() : tasks || [])]
    .filter((t) => String(t.done) !== 'true' && taskHasSampleIntent(t))
    .map((t) => ({
      id: t.id,
      accountId: t.accountId,
      accountName: accountName(t.accountId),
      label: t.description,
      date: t.dueDate || '',
      source: 'task',
    }));
  const drops = (comms || [])
    .filter((c) => c.type === 'sample-drop')
    .map((c) => ({
      id: c.id,
      accountId: c.accountId,
      accountName: accountName(c.accountId),
      label: c.summary || 'Sample drop',
      date: c.date || '',
      source: 'drop',
    }));
  const sent = [];
  const delivered = [];
  const feedback = [];
  (samples || []).forEach((s) => {
    const row = {
      id: s.id,
      accountId: s.accountId,
      accountName: accountName(s.accountId),
      label: `${s.product || 'Samples'}${s.quantity ? ` × ${s.quantity}` : ''}`,
      date: s.dateSent || '',
      source: 'sample',
      outcome: s.outcome || 'pending',
    };
    if (['liked', 'disliked', 'converted'].includes(s.outcome)) feedback.push(row);
    else if (s.outcome === 'delivered') delivered.push(row);
    else sent.push(row);
  });
  drops.forEach((row) => sent.push(row));
  return {
    requested, sent, delivered, feedback,
  };
}

export function preserveAccountNotes(existing, incomingNotes) {
  if (incomingNotes !== undefined && incomingNotes !== null) return incomingNotes;
  return (existing && existing.notes) || '';
}
