// Previous host: https://sheet-logger.david8603.workers.dev
// Never put READ_TOKEN or WRITE_TOKEN in this public file. It is served
// to every visitor; browser callers authenticate by Origin and pass no token.
// Staff sessions send X-Staff-Token from the hub login. The code itself is
// never stored here and is not placed on the staff-auth URL.
import { LOGGER_ORIGIN, getSessionUnlock, promptForStaffCode } from './staff-access.js';
import { purgeLegacyLogCache } from './log-cache.js';

const SHEET_LOGGER = LOGGER_ORIGIN;
const WRITE_REAUTH_REASONS = new Set(['expired', 'revoked', 'no_token', 'bad_token']);

let staffReauthHandler = null;
let reauthFlight = null;
let legacyPurged = false;

export function setStaffReauthHandler(fn) {
  staffReauthHandler = typeof fn === 'function' ? fn : null;
}

function purgeLegacyOnce() {
  if (legacyPurged) return;
  legacyPurged = true;
  purgeLegacyLogCache();
}

function loggerHeaders(bearerToken) {
  purgeLegacyOnce();
  const headers = {};
  if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
  const session = getSessionUnlock();
  if (session && session.token) headers['X-Staff-Token'] = session.token;
  return headers;
}

function loggedMessage(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return message;
  if (!Object.prototype.hasOwnProperty.call(message, 'code')) return message;
  return { ...message, code: '[redacted]' };
}

async function readBody(resp) {
  let detail = '';
  try { detail = await resp.text(); } catch (err) { detail = ''; }
  let parsed = null;
  if (detail) {
    try { parsed = JSON.parse(detail); } catch (err) { parsed = null; }
  }
  return { detail: detail.slice(0, 200), parsed };
}

function reauthenticateOnce() {
  if (!reauthFlight) {
    const run = staffReauthHandler || promptForStaffCode;
    reauthFlight = Promise.resolve().then(() => run()).finally(() => {
      reauthFlight = null;
    });
  }
  return reauthFlight;
}

export function writeNeedsReauth(status, body) {
  if (status !== 401 || !body || typeof body !== 'object') return false;
  const reason = body.reason || body.error;
  return WRITE_REAUTH_REASONS.has(reason);
}

// Cache-bust every GET. dpc-log sends Cache-Control: no-store and ignores
// filter params (limit, since, fields), so each GET is the full log. The
// unique query param also avoids a stale heuristic cache after a save.
export async function fetchLog(logpath, { token, signal } = {}) {
  const bust = `_t=${Date.now()}`;
  const sep = logpath.includes('?') ? '&' : '?';
  const response = await fetch(`${SHEET_LOGGER}${logpath}${sep}${bust}`, {
    headers: loggerHeaders(token),
    signal,
  });
  if (!response.ok) {
    throw new Error(`fetchLog ${logpath} failed: HTTP ${response.status}`);
  }
  return response.json();
}

// Throws on non-2xx so callers' try/catch can react. A 401 for an expired,
// revoked, or missing staff session prompts for the code once and retries
// the same write. The row is not dropped on a mid-shift expiry.
async function appendLogAttempt(logpath, message, options, retried) {
  const { signal, token } = options;
  const params = new URLSearchParams();
  Object.keys(message).forEach((key) => {
    params.append(key, message[key]);
  });

  let resp;
  try {
    resp = await fetch(`${SHEET_LOGGER}${logpath}?${params.toString()}`, {
      method: 'POST',
      signal,
      headers: loggerHeaders(token),
    });
  } catch (networkErr) {
    throw new Error(`appendLog ${logpath} network error: ${networkErr.message}`);
  }

  if (!resp.ok) {
    const { detail, parsed } = await readBody(resp);
    if (!retried && writeNeedsReauth(resp.status, parsed)) {
      const ok = await reauthenticateOnce();
      if (ok) return appendLogAttempt(logpath, message, options, true);
    }
    throw new Error(`appendLog ${logpath} HTTP ${resp.status}${detail ? ` — ${detail}` : ''}`);
  }

  // eslint-disable-next-line no-console
  console.log(`Logged to ${logpath}`, loggedMessage(message));
  return undefined;
}

export async function appendLog(logpath, message, options = {}) {
  return appendLogAttempt(logpath, message, options, false);
}

export function transposeByKey(logData, key) {
  const status = {};
  logData.forEach((item) => {
    status[item[key]] = item;
  });
  return status;
}
