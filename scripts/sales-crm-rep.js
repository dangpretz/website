// Emery's CRM rows may use her legacy numeric id or her current staff id.
// Resolve both from the staff directory by email, and treat them as one person.

export const EMERY_EMAIL = 'emery@dangerouspretzel.com';
export const EMERY_LEGACY_REP_ID = '4569';

function rowEmail(row) {
  return String((row && (row.email || row.contactEmail || row.mail)) || '')
    .trim()
    .toLowerCase();
}

function rowIds(row) {
  return [
    row.code,
    row.staffRef,
    row.id,
    row.repId,
    row.legacyId,
    row.legacyCode,
    row.legacyRepId,
  ].map((value) => (value == null ? '' : String(value).trim())).filter(Boolean);
}

export function staffRows(logs) {
  if (Array.isArray(logs)) return logs;
  if (!logs || typeof logs !== 'object') return [];
  const nested = [logs.rows, logs.logs, logs.data, logs.staff, logs.entries];
  return nested.find((value) => Array.isArray(value)) || [];
}

export function resolveRepIds(logs, {
  email = EMERY_EMAIL,
  fallbackIds = [EMERY_LEGACY_REP_ID],
} = {}) {
  const want = String(email || '').trim().toLowerCase();
  const ids = new Set();
  staffRows(logs).forEach((row) => {
    if (!row || row.action === 'delete_staff') return;
    if (rowEmail(row) !== want) return;
    rowIds(row).forEach((id) => ids.add(id));
  });
  // Legacy CRM rows were written with the old numeric id even after the
  // directory moved that person to an sr_ staff id.
  if (want === EMERY_EMAIL) ids.add(EMERY_LEGACY_REP_ID);
  (fallbackIds || []).forEach((id) => {
    if (id) ids.add(String(id));
  });
  return [...ids];
}

export function repIdMatches(repId, repIds) {
  if (repId == null || repId === '') return false;
  const ids = Array.isArray(repIds) ? repIds : [repIds];
  return ids.filter(Boolean).map(String).includes(String(repId));
}

export function aliasIdsFor(repId, logs, { name = '' } = {}) {
  const ids = new Set([String(repId || '')].filter(Boolean));
  const rows = staffRows(logs);
  const wantName = String(name || '').trim().toLowerCase();
  const mine = rows.find((row) => row && (
    rowIds(row).includes(String(repId))
    || (wantName && String(row.name || '').trim().toLowerCase() === wantName)
  ));
  if (mine) {
    rowIds(mine).forEach((id) => ids.add(id));
    if (rowEmail(mine) === EMERY_EMAIL) {
      resolveRepIds(rows).forEach((id) => ids.add(id));
    }
  }
  if (String(repId) === EMERY_LEGACY_REP_ID || ids.has(EMERY_LEGACY_REP_ID)) {
    resolveRepIds(rows).forEach((id) => ids.add(id));
  }
  return [...ids];
}
