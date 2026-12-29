// Display helpers for sales-crm log_comm rows. Old rows only have type,
// date, and summary. Auto-logged email adds direction, subject, snippet,
// mailbox, and Gmail ids. The CRM stays readable either way.

export function isAutoComm(comm) {
  return Boolean(comm && (comm.auto === true || comm.auto === 'true'));
}

export function commDirectionLabel(comm) {
  if (!comm) return '';
  if (comm.direction === 'in') return 'Inbound';
  if (comm.direction === 'out') return 'Outbound';
  return '';
}

export function commHeadline(comm) {
  if (!comm) return '';
  if (comm.subject) return comm.subject;
  return comm.summary || '';
}

export function commDetail(comm) {
  if (!comm) return '';
  if (comm.snippet) return comm.snippet;
  if (comm.subject && comm.summary && comm.summary !== comm.subject) return comm.summary;
  return comm.summary || '';
}

export function gmailThreadUrl(comm) {
  if (!comm || !comm.gmailThreadId) return '';
  const thread = encodeURIComponent(comm.gmailThreadId);
  if (comm.mailbox) {
    return `https://mail.google.com/mail/?authuser=${encodeURIComponent(comm.mailbox)}#all/${thread}`;
  }
  return `https://mail.google.com/mail/u/0/#all/${thread}`;
}
