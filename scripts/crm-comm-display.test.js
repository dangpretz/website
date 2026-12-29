/* eslint-env node */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  commDetail,
  commDirectionLabel,
  commHeadline,
  gmailThreadUrl,
  isAutoComm,
} from './crm-comm-display.js';

describe('crm comm display', () => {
  it('keeps old comms readable', () => {
    const old = { type: 'call', date: '2026-07-06', summary: 'Spoke with John' };
    assert.equal(isAutoComm(old), false);
    assert.equal(commHeadline(old), 'Spoke with John');
    assert.equal(commDetail(old), 'Spoke with John');
    assert.equal(commDirectionLabel(old), '');
    assert.equal(gmailThreadUrl(old), '');
  });

  it('shows auto email fields and a Gmail thread link', () => {
    const row = {
      auto: 'true',
      direction: 'in',
      subject: 'Pretzel pricing',
      snippet: 'Can you send pricing?',
      summary: 'Pretzel pricing',
      mailbox: 'emery@dangerouspretzel.com',
      gmailThreadId: 'abc123',
    };
    assert.equal(isAutoComm(row), true);
    assert.equal(commDirectionLabel(row), 'Inbound');
    assert.equal(commHeadline(row), 'Pretzel pricing');
    assert.equal(commDetail(row), 'Can you send pricing?');
    assert.equal(
      gmailThreadUrl(row),
      'https://mail.google.com/mail/?authuser=emery%40dangerouspretzel.com#all/abc123',
    );
  });
});
