// Emery's CRM rows may use his legacy numeric id or his current staff id.
// Resolve both from the staff directory, and treat them as one person.
// Live directory rows have no email, so fall back to an exact name match.

export const EMERY_EMAIL = 'emery@dangerouspretzel.com';
export const EMERY_NAME = 'Emery Gray';
export const EMERY_LEGACY_REP_ID = '4569';

function rowEmail(row) {
  return String((row && (row.email || row.contactEmail || row.mail)) || '')
    .trim()
    .toLowerCase();
}

function rowName(row) {
  return String((row && row.name) || '').trim().toLowerCase();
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

export function latestStaffRows(logs) {
  const byCode = new Map();
  staffRows(logs).forEach((row) => {
    if (!row || !row.code) return;
    const code = String(row.code);
    if (row.action === 'delete_staff') {
      byCode.delete(code);
      return;
    }
    if (row.action && row.action !== 'set_staff') return;
    byCode.set(code, row);
  });
  return [...byCode.values()];
}

function findStaffRow(logs, { email = '', name = '' } = {}) {
  const rows = latestStaffRows(logs);
  const wantEmail = String(email || '').trim().toLowerCase();
  if (wantEmail) {
    const byEmail = rows.find((row) => rowEmail(row) === wantEmail);
    if (byEmail) return byEmail;
  }
  const wantName = String(name || '').trim().toLowerCase();
  if (!wantName) return null;
  return rows.find((row) => rowName(row) === wantName) || null;
}

export function resolveRepIds(logs, {
  email = EMERY_EMAIL,
  name = EMERY_NAME,
  fallbackIds = [EMERY_LEGACY_REP_ID],
} = {}) {
  const ids = new Set();
  const row = findStaffRow(logs, { email, name });
  if (row) rowIds(row).forEach((id) => ids.add(id));
  // Legacy CRM rows were written with the old numeric id even after the
  // directory moved that person to an sr_ staff id.
  if (row || String(email || '').trim().toLowerCase() === EMERY_EMAIL) {
    ids.add(EMERY_LEGACY_REP_ID);
  }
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
  const rows = latestStaffRows(logs);
  const wantName = String(name || '').trim().toLowerCase();
  const mine = rows.find((row) => rowIds(row).includes(String(repId)))
    || (wantName ? rows.find((row) => rowName(row) === wantName) : null);
  if (mine) {
    rowIds(mine).forEach((id) => ids.add(id));
    const emery = rowEmail(mine) === EMERY_EMAIL || rowName(mine) === EMERY_NAME.toLowerCase();
    if (emery) resolveRepIds(rows).forEach((id) => ids.add(id));
  }
  if (String(repId) === EMERY_LEGACY_REP_ID || ids.has(EMERY_LEGACY_REP_ID)) {
    resolveRepIds(rows).forEach((id) => ids.add(id));
  }
  return [...ids];
}
