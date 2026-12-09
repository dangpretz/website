// Previous host: https://sheet-logger.david8603.workers.dev
// Never put a write token or a staff code in this public file. Browser
// callers authenticate the person with the session token from staff-auth,
// sent as X-Staff-Token. There is no client-side code list to fall back on.
// Same versioned URL the pages use, so a browser cannot pair this logger
// with a stale cached copy of staff-access.js (max-age=7200).
/* eslint-disable import/no-unresolved */
import {
  clearSessionUnlock,
  getSessionUnlock,
  isStaffHubPage,
  redirectToHub,
  STAFF_TOKEN_HEADER,
} from './staff-access.js?v=2026-12-09-pin-length';
/* eslint-enable import/no-unresolved */

const SHEET_LOGGER = 'https://dpc-log.drew-f39.workers.dev';

function loggerHeaders(explicitToken) {
  const headers = {};
  if (explicitToken) headers.Authorization = `Bearer ${explicitToken}`;
  const session = getSessionUnlock();
  if (session && session.token) headers[STAFF_TOKEN_HEADER] = session.token;
  return headers;
}

function logPayload(message) {
  const safe = { ...message };
  if (typeof safe.code === 'string' && /^[0-9]{4,8}$/.test(safe.code)) {
    safe.code = '[redacted]';
  }
  return safe;
}

async function readErrorBody(response) {
  let detail = '';
  try { detail = await response.text(); } catch (err) { return { detail: '', body: null }; }
  let body = null;
  try { body = JSON.parse(detail); } catch (err) { body = null; }
  return { detail: detail.slice(0, 200), body };
}

function authFailure(response, body, sentStaffToken) {
  const error = body && (body.error || body.reason);
  // A Staff Hub page should return to the keypad on 401 even when this
  // request did not carry a token. Public pages keep a generic error.
  if (response.status === 401 && (sentStaffToken || isStaffHubPage())) {
    clearSessionUnlock();
    redirectToHub();
    return new Error('Sign in again.');
  }
  if (!sentStaffToken) return null;
  if (response.status === 403) {
    return new Error('A manager has to do that.');
  }
  if (response.status === 400 && (error === 'unknown_staff_ref' || (body && body.reason === 'unknown_staff_ref'))) {
    return new Error('That staff record is no longer valid. Ask a manager to update it.');
  }
  return null;
}

async function rejectIfNotOk(response, logpath, verb, sentStaffToken) {
  if (response.ok) return;
  const { detail, body } = await readErrorBody(response);
  const authErr = authFailure(response, body, sentStaffToken);
  if (authErr) throw authErr;
  throw new Error(`${verb} ${logpath} failed: HTTP ${response.status}${detail ? ` — ${detail}` : ''}`);
}

// Cache-bust every GET. dpc-log sends Cache-Control: no-store and ignores
// filter params (limit, since, fields), so each GET is the full log. The
// unique query param also avoids a stale heuristic cache after a save.
export async function fetchLog(logpath, { token, signal } = {}) {
  const headers = loggerHeaders(token);
  const sentStaffToken = Boolean(headers[STAFF_TOKEN_HEADER]);
  const bust = `_t=${Date.now()}`;
  const sep = logpath.includes('?') ? '&' : '?';
  const response = await fetch(`${SHEET_LOGGER}${logpath}${sep}${bust}`, {
    headers,
    signal,
  });
  await rejectIfNotOk(response, logpath, 'fetchLog', sentStaffToken);
  return response.json();
}

// Throws on non-2xx so callers' try/catch can react. The prior silent-
// success-only behavior meant network blips were invisible — saveStock
// would log "Saved!" toast even when the row never landed in the sheet.
export async function appendLog(logpath, message, { signal, token } = {}) {
  const headers = loggerHeaders(token);
  const sentStaffToken = Boolean(headers[STAFF_TOKEN_HEADER]);
  const params = new URLSearchParams();
  Object.keys(message).forEach((key) => {
    params.append(key, message[key]);
  });

  let resp;
  try {
    resp = await fetch(`${SHEET_LOGGER}${logpath}?${params.toString()}`, {
      method: 'POST',
      signal, // AbortSignal for per-attempt timeouts; undefined when not passed → no change
      headers,
    });
  } catch (networkErr) {
    throw new Error(`appendLog ${logpath} network error: ${networkErr.message}`);
  }

  await rejectIfNotOk(resp, logpath, 'appendLog', sentStaffToken);

  // eslint-disable-next-line no-console
  console.log(`Logged to ${logpath}`, logPayload(message));
}

export function transposeByKey(logData, key) {
  const status = {};
  logData.forEach((item) => {
    status[item[key]] = item;
  });
  return status;
}
