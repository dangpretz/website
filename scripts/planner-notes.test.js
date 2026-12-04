/* eslint-env node */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  isMakeFirst,
  mergePlannerNotes,
  parseDeliveryNote,
  renderPlannerNoteChips,
  sortMakeFirst,
} from './planner-notes.js';

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const EN = { note: 'Note', makeFirst: 'Make first' };
const ES = { note: 'Nota', makeFirst: 'Hacer primero' };

describe('planner note chips', () => {
  it('renders an ordinary note as a labeled chip', () => {
    assert.equal(parseDeliveryNote('  leave at the side door  ').makeFirst, false);
    const html = renderPlannerNoteChips(['leave at the side door'], EN, escapeHtml);
    assert.match(html, /class="note-chip"/);
    assert.match(html, /note-chip-label">Note</);
    assert.match(html, /leave at the side door/);
    assert.equal(html.includes('make-first-badge'), false);
  });

  it('turns a leading bang into a make-first badge and keeps the rest of the note', () => {
    const parsed = parseDeliveryNote('! salt the tops');
    assert.deepEqual(parsed, { makeFirst: true, body: 'salt the tops' });
    const html = renderPlannerNoteChips([parsed], EN, escapeHtml);
    assert.match(html, /class="make-first-badge">Make first</);
    assert.match(html, /class="note-chip note-chip-first"/);
    assert.match(html, /salt the tops/);
    assert.equal(html.includes('!'), false);
  });

  it('uses the Spanish labels', () => {
    const html = renderPlannerNoteChips(['! sal extra'], ES, escapeHtml);
    assert.match(html, /Hacer primero/);
    assert.match(html, /note-chip-label">Nota</);
    assert.match(html, /sal extra/);
  });

  it('escapes the note text and drops a blank note', () => {
    const html = renderPlannerNoteChips(['<dock> & ramp'], EN, escapeHtml);
    assert.match(html, /&lt;dock&gt; &amp; ramp/);
    assert.equal(renderPlannerNoteChips(['   ', null], EN, escapeHtml), '');
    assert.equal(parseDeliveryNote(''), null);
  });

  it('keeps two different notes and one copy of a repeat', () => {
    const notes = mergePlannerNotes(
      ['leave at the side door'],
      [{ makeFirst: true, body: 'salt the tops' }, 'leave at the side door'],
    );
    assert.equal(notes.length, 2);
    assert.equal(notes[1].makeFirst, true);
  });
});

describe('make-first sort', () => {
  it('moves make-first work to the top and leaves finished cards in place', () => {
    const items = [
      { sku: '7oz plain', bucket: 'pending' },
      {
        sku: '7oz bbk',
        bucket: 'pending',
        makeFirst: true,
        notes: [{ makeFirst: true, body: 'salt the tops' }],
      },
      { sku: '7oz spicy bee', bucket: 'done', makeFirst: true },
      { sku: '10oz plain', bucket: 'progress' },
    ];
    const sorted = sortMakeFirst(items);
    assert.deepEqual(sorted.map((item) => item.sku), [
      '7oz bbk',
      '7oz plain',
      '7oz spicy bee',
      '10oz plain',
    ]);
    assert.equal(isMakeFirst(sorted[0]), true);
    assert.equal(isMakeFirst({ notes: [{ makeFirst: false, body: 'dock' }] }), false);
  });

  it('is wired into the production cards', () => {
    const html = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');
    assert.match(html, /renderPlannerNoteChips/);
    assert.match(html, /sortMakeFirst/);
    assert.match(html, /note_label:\s*'Note'/);
    assert.match(html, /make_first:\s*'Make first'/);
    assert.match(html, /note_label:\s*'Nota'/);
    assert.match(html, /make_first:\s*'Hacer primero'/);
  });
});
