const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

export function normalizeEmail(value) {
  const text = String(value || '').trim().toLowerCase();
  // CRM rows sometimes store a stray bracket or a display name with the
  // address (e.g. "t.gerome@solitudemountain.com>"). Keep just the address.
  const m = text.match(/[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}/i);
  return m ? m[0] : text;
}

export function emailDomain(email) {
  const normalized = normalizeEmail(email);
  const at = normalized.lastIndexOf('@');
  return at === -1 ? '' : normalized.slice(at + 1);
}

export function parseAddress(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const angle = text.match(/^(.*)<([^>]+)>\s*$/);
  if (angle) {
    const email = normalizeEmail(angle[2]);
    const name = angle[1].replace(/^["'\s]+|["'\s]+$/g, '').trim();
    return email.includes('@') ? { name, email } : null;
  }
  const emailMatch = text.match(EMAIL_RE);
  if (!emailMatch) return null;
  return { name: '', email: normalizeEmail(emailMatch[0]) };
}

export function parseAddressList(header) {
  const text = String(header || '');
  if (!text.trim()) return [];
  const parts = [];
  let current = '';
  let inQuotes = false;
  for (const ch of text) {
    if (ch === '"') inQuotes = !inQuotes;
    if (ch === ',' && !inQuotes) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current);
  return parts.map(parseAddress).filter(Boolean);
}

export function headerMap(headers) {
  const out = {};
  (Array.isArray(headers) ? headers : []).forEach((h) => {
    if (!h || !h.name) return;
    out[String(h.name).toLowerCase()] = h.value || '';
  });
  return out;
}

export function snippet200(text) {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  return cleaned.length <= 200 ? cleaned : cleaned.slice(0, 200);
}

export function decodeB64Url(data) {
  const padded = String(data || '').replace(/-/g, '+').replace(/_/g, '/');
  try {
    if (typeof atob === 'function') {
      const bin = atob(padded);
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    }
  } catch (_) { /* fall through */ }
  return Buffer.from(padded, 'base64').toString('utf8');
}

export function extractPlainText(payload) {
  if (!payload) return '';
  const mime = String(payload.mimeType || '').toLowerCase();
  if (mime === 'text/plain' && payload.body && payload.body.data) {
    return decodeB64Url(payload.body.data);
  }
  const parts = Array.isArray(payload.parts) ? payload.parts : [];
  for (let i = 0; i < parts.length; i += 1) {
    const text = extractPlainText(parts[i]);
    if (text) return text;
  }
  if (payload.body && payload.body.data && mime.startsWith('text/')) {
    return decodeB64Url(payload.body.data);
  }
  return '';
}

export function looksLikeForward(subject, fromEmail, toEmails, ownerEmail, repEmail) {
  const sub = String(subject || '');
  if (/^\s*(fwd?|fw)\s*:/i.test(sub)) return true;
  const from = normalizeEmail(fromEmail);
  const tos = (toEmails || []).map(normalizeEmail);
  return from === normalizeEmail(ownerEmail) && tos.includes(normalizeEmail(repEmail));
}

export function parseForwardedOriginal(body) {
  const text = String(body || '');
  const markers = [
    /[-]{2,}\s*Forwarded message\s*[-]{2,}/i,
    /Begin forwarded message:/i,
    /Original Message/i,
  ];
  let slice = text;
  for (const marker of markers) {
    const m = text.match(marker);
    if (m && m.index != null) {
      slice = text.slice(m.index);
      break;
    }
  }
  const fromLine = slice.match(/^From:\s*(.+)$/im);
  if (!fromLine) return null;
  return parseAddress(fromLine[1]);
}

// The sender's new text only: drop quoted history and the signature block.
export function decodeEntities(text) {
  return String(text || '')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

export function ownMessageText(text) {
  let raw = decodeEntities(text).replace(/\r\n/g, '\n');
  if (/<[a-z][\s\S]*>/i.test(raw)) {
    raw = raw.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ');
  }
  // Only a quote header that starts its own line ends the sender's text.
  // A plain "\bOn" also matches the word "on" mid-sentence ("still open on
  // our side"), which cut off invoice emails before "already paid".
  [raw] = raw.split(/(?:^|\n)[ \t]*On [\s\S]{8,240}?wrote:/i);
  [raw] = raw.split(/\bSent from my iPhone\b/i);
  const lines = raw.split('\n');
  const kept = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*>/.test(line)) break;
    if (/^\s*On .+ wrote:\s*$/i.test(line)) break;
    if (/^\s*-{2,}\s*Original Message\s*-{2,}/i.test(line)) break;
    if (/^\s*From:\s.+/i.test(line) && i > 0) break;
    if (/^\s*--\s*$/.test(line)) break;
    if (/^\s*(thanks|thank you|best|regards|cheers)[,!]?\s*$/i.test(line) && kept.length) break;
    kept.push(line);
  }
  return kept.join('\n').trim();
}

export function isNoReplyAddress(email) {
  const local = normalizeEmail(email).split('@')[0] || '';
  return /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|donotreply|mailer-daemon|bounce|notifications?)$/i.test(local);
}

export function genId() {
  return Math.random().toString(36).slice(2, 10);
}
