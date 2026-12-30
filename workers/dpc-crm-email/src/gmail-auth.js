const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';

function b64url(bytes) {
  let bin = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  arr.forEach((b) => { bin += String.fromCharCode(b); });
  const b64 = btoa(bin);
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function b64urlJson(obj) {
  return b64url(new TextEncoder().encode(JSON.stringify(obj)));
}

function pemToPkcs8(pem) {
  const body = String(pem).replace(/-----BEGIN [^-]+-----/g, '').replace(/-----END [^-]+-----/g, '').replace(/\s+/g, '');
  const bin = atob(body);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

async function signJwt(serviceAccount, mailbox) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const claim = {
    iss: serviceAccount.client_email,
    sub: mailbox,
    scope: GMAIL_SCOPE,
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600,
  };
  const unsigned = `${b64urlJson(header)}.${b64urlJson(claim)}`;
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToPkcs8(serviceAccount.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(unsigned),
  );
  return `${unsigned}.${b64url(signature)}`;
}

async function tokenFromServiceAccount(serviceAccount, mailbox) {
  const assertion = await signJwt(serviceAccount, mailbox);
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });
  const resp = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await resp.json();
  if (!resp.ok || !data.access_token) {
    throw new Error(`Gmail service-account token failed for ${mailbox}: ${data.error || resp.status}`);
  }
  return data.access_token;
}

async function tokenFromRefreshToken(config, mailbox) {
  const refresh = config.refreshTokens[mailbox];
  if (!refresh) throw new Error(`No refresh token configured for ${mailbox}`);
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refresh,
    client_id: config.googleClientId,
    client_secret: config.googleClientSecret,
  });
  const resp = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await resp.json();
  if (!resp.ok || !data.access_token) {
    throw new Error(`Gmail refresh-token exchange failed for ${mailbox}: ${data.error || resp.status}`);
  }
  return data.access_token;
}

export function parseServiceAccount(jsonText) {
  if (!jsonText) return null;
  const parsed = JSON.parse(jsonText);
  if (!parsed.client_email || !parsed.private_key) {
    throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is missing client_email or private_key');
  }
  return parsed;
}

export async function getGmailAccessToken(config, mailbox) {
  if (config.googleServiceAccountJson) {
    return tokenFromServiceAccount(parseServiceAccount(config.googleServiceAccountJson), mailbox);
  }
  if (config.googleClientId && config.googleClientSecret) {
    return tokenFromRefreshToken(config, mailbox);
  }
  throw new Error('Gmail auth is not configured. Set GOOGLE_SERVICE_ACCOUNT_JSON or per-user refresh tokens.');
}
