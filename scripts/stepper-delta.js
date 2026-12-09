// How many pretzels a stepper save should append to the production log.
//
// Tap buttons record only the change on this device. A typed pretzel count
// is an absolute target. It is rebased onto the fresh server total so a
// stale screen cannot replay work another tablet already logged.

// eslint-disable-next-line import/prefer-default-export
export function pretzelDeltaToAppend({ mode, pendingPretzels, serverPretzels }) {
  const pending = Number(pendingPretzels) || 0;
  const server = Number(serverPretzels) || 0;
  const delta = mode === 'absolute' ? pending - server : pending;
  if (Math.abs(delta) < 0.5) return 0;
  return delta;
}
