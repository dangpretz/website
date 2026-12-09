import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pretzelDeltaToAppend } from './stepper-delta.js';

describe('pretzelDeltaToAppend', () => {
  it('appends only the taps, even when the server has moved on', () => {
    assert.equal(pretzelDeltaToAppend({
      mode: 'delta',
      pendingPretzels: 48,
      serverPretzels: 240,
    }), 48);
  });

  it('does not resend a typed total another device already logged', () => {
    assert.equal(pretzelDeltaToAppend({
      mode: 'absolute',
      pendingPretzels: 240,
      serverPretzels: 240,
    }), 0);
  });

  it('rebases a typed count onto the fresh server total', () => {
    assert.equal(pretzelDeltaToAppend({
      mode: 'absolute',
      pendingPretzels: 100,
      serverPretzels: 80,
    }), 20);
    assert.equal(pretzelDeltaToAppend({
      mode: 'absolute',
      pendingPretzels: 50,
      serverPretzels: 80,
    }), -30);
  });

  it('treats a tiny float drift as no change', () => {
    assert.equal(pretzelDeltaToAppend({
      mode: 'delta',
      pendingPretzels: 0.2,
      serverPretzels: 48,
    }), 0);
  });
});
