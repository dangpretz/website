// Planner deliveryNote → production card chip and make-first ordering.
// A note that starts with "!" is an instruction to make that item first.
// The "!" is not shown; the card gets a badge and sorts to the top.

export function parseDeliveryNote(raw) {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const makeFirst = text.startsWith('!');
  const body = makeFirst ? text.slice(1).trim() : text;
  return { makeFirst, body };
}

export function mergePlannerNotes(...groups) {
  const out = [];
  const seen = new Set();
  groups.forEach((group) => {
    const list = Array.isArray(group) ? group : [group];
    list.forEach((value) => {
      const note = value && typeof value === 'object' && ('body' in value || value.makeFirst)
        ? { makeFirst: !!value.makeFirst, body: String(value.body || '').trim() }
        : parseDeliveryNote(value);
      if (!note) return;
      if (!note.body && !note.makeFirst) return;
      const key = `${note.makeFirst ? '1' : '0'}\u0000${note.body}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(note);
    });
  });
  return out;
}

export function isMakeFirst(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.makeFirst) return true;
  return Array.isArray(item.notes) && item.notes.some((note) => note && note.makeFirst);
}

// Not-done make-first rows move to the front. Finished rows stay where they
// are so a completed card does not jump back above today's work. Relative
// order inside each group is unchanged.
export function sortMakeFirst(items) {
  const first = [];
  const rest = [];
  (Array.isArray(items) ? items : []).forEach((item) => {
    const done = item && item.bucket === 'done';
    if (isMakeFirst(item) && !done) first.push(item);
    else rest.push(item);
  });
  return first.concat(rest);
}

function escapeNote(text, escapeHtml) {
  const value = String(text ?? '');
  return typeof escapeHtml === 'function' ? escapeHtml(value) : value;
}

// Visible chip for one note, plus a make-first badge when any note asks for it.
// `labels.note` and `labels.makeFirst` are the page's i18n strings.
export function renderPlannerNoteChips(notes, labels, escapeHtml) {
  const parsed = mergePlannerNotes(notes);
  if (!parsed.length) return '';
  const copy = labels || {};
  const noteLabel = copy.note || 'Note';
  const makeFirstLabel = copy.makeFirst || 'Make first';
  const makeFirst = parsed.some((note) => note.makeFirst);
  const badge = makeFirst
    ? `<span class="make-first-badge">${escapeNote(makeFirstLabel, escapeHtml)}</span>`
    : '';
  const chips = parsed.map((note) => {
    const cls = note.makeFirst ? 'note-chip note-chip-first' : 'note-chip';
    const body = note.body ? ` ${escapeNote(note.body, escapeHtml)}` : '';
    return `<span class="${cls}"><span class="note-chip-label">${escapeNote(noteLabel, escapeHtml)}</span>${body}</span>`;
  }).join('');
  return `${badge}${chips}`;
}
