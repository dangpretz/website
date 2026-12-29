// Staff-auth, log fetch, and sales-crm replay shared with the digest CLI.
// Auth and fetch match the CRM UI: staff-access.js loginWithStaffCode and
// sheet-logger.js fetchLog.

export const DPC_LOG_ORIGIN = 'https://dpc-log.drew-f39.workers.dev';
export const STAFF_AUTH_PATH = '/dangpretz/staff-auth';
export const STAFF_TOKEN_HEADER = 'X-Staff-Token';
export const SALES_CRM_PATH = '/dangpretz/sales-crm';
export const DELIVERY_PLANNER_PATH = '/dangpretz/delivery-planner';
export const STAFF_DIRECTORY_PATH = '/dangpretz/staff-directory';

export function unwrapLogRows(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  const nested = [payload.rows, payload.logs, payload.data, payload.entries, payload.items];
  const found = nested.find((value) => Array.isArray(value));
  return found || [];
}

function normalizeRow(row) {
  if (typeof row === 'string') {
    try { return normalizeRow(JSON.parse(row)); } catch (_) { return null; }
  }
  if (!row || typeof row !== 'object') return null;
  const action = row.action || row.Action || '';
  const id = row.id == null ? '' : String(row.id);
  return {
    ...row,
    action,
    id: id || row.id,
    repId: row.repId == null || row.repId === '' ? row.repId : String(row.repId),
    accountId: row.accountId == null || row.accountId === '' ? row.accountId : String(row.accountId),
  };
}

export function replaySalesCrm(logs) {
  const accounts = new Map();
  const tasks = new Map();
  const comms = [];
  const samples = [];
  unwrapLogRows(logs).forEach((raw) => {
    const row = normalizeRow(raw);
    if (!row || !row.action) return;
    const { action } = row;
    if (action === 'create_account' && row.id) {
      accounts.set(row.id, { ...row, repId: row.repId || 'admin' });
    } else if (action === 'update_account' && row.id) {
      const existing = accounts.get(row.id) || {};
      accounts.set(row.id, {
        ...existing,
        ...row,
        repId: existing.repId || row.repId || 'admin',
      });
    } else if (action === 'delete_account' && row.id) {
      accounts.delete(row.id);
    } else if (action === 'reassign_account' && row.id) {
      const existing = accounts.get(row.id);
      if (existing) existing.repId = row.repId;
    } else if (action === 'create_task' || action === 'update_task') {
      if (!row.id) return;
      const prev = tasks.get(row.id) || {};
      const merged = { ...prev, ...row };
      if (!merged.originalDueDate) {
        merged.originalDueDate = prev.originalDueDate || prev.dueDate || row.dueDate || '';
      }
      if (action === 'update_task' && row.dueDate && prev.dueDate && row.dueDate !== prev.dueDate) {
        merged.snoozeCount = String((Number(prev.snoozeCount) || 0) + 1);
      }
      if (row.snoozeCount != null) merged.snoozeCount = row.snoozeCount;
      tasks.set(row.id, merged);
    } else if (action === 'log_comm') {
      if (!comms.find((c) => c.id === row.id)) comms.push(row);
    } else if (action === 'log_sample') {
      if (!samples.find((s) => s.id === row.id)) samples.push(row);
    } else if (action === 'accept_suggestion') {
      const comm = comms.find((c) => c.id === row.commId);
      if (comm) comm.suggestionAccepted = 'true';
    }
  });
  return {
    accounts, tasks, comms, samples,
  };
}

export function staffTokenFromAuthBody(body) {
  if (!body || typeof body !== 'object') return '';
  return body.token || body.staffToken || body.sessionToken || '';
}

export async function loginWithStaffPin(pin, fetchImpl = fetch) {
  const code = String(pin || '').trim();
  if (!code) throw new Error('PLANNER_ADMIN_PIN is required.');
  // Same request the CRM hub uses: text/plain body, code not in the URL.
  const response = await fetchImpl(`${DPC_LOG_ORIGIN}${STAFF_AUTH_PATH}`, {
    method: 'POST',
    cache: 'no-store',
    headers: {
      'Content-Type': 'text/plain',
      Origin: 'https://www.dangerouspretzel.com',
    },
    body: JSON.stringify({ code }),
  });
  const body = await response.json().catch(() => ({}));
  const token = staffTokenFromAuthBody(body);
  if (!response.ok || body.ok === false || !token) {
    const detail = body.error || body.reason || `HTTP ${response.status}`;
    throw new Error(`staff-auth failed: ${detail}`);
  }
  return token;
}

export async function fetchStaffLog(logpath, token, fetchImpl = fetch) {
  if (!token) throw new Error(`GET ${logpath} failed: missing staff token`);
  const bust = `_t=${Date.now()}`;
  const sep = logpath.includes('?') ? '&' : '?';
  const response = await fetchImpl(`${DPC_LOG_ORIGIN}${logpath}${sep}${bust}`, {
    headers: { [STAFF_TOKEN_HEADER]: token },
  });
  if (!response.ok) {
    throw new Error(`GET ${logpath} failed: HTTP ${response.status}`);
  }
  const payload = await response.json();
  return unwrapLogRows(payload);
}

export function assertSalesCrmLoaded(logs) {
  const rows = unwrapLogRows(logs);
  const state = replaySalesCrm(rows);
  if (!rows.length) {
    throw new Error('sales-crm fetch returned 0 rows.');
  }
  if (!state.accounts.size) {
    throw new Error(`sales-crm fetch returned ${rows.length} rows but 0 accounts.`);
  }
  return state;
}
