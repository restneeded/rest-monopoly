// Solo "Test 1v1" practice-duel handshake (module flag, same pattern as
// duelAds.ts). The landing button can't just emit "duel:practice" itself: the
// server replies with a one-shot reliable "duel:start", and useDuel (which
// listens for it) lives behind a React.lazy boundary that may not have mounted
// yet — so an immediate emit would race the chunk load and the client would
// MISS the start. Instead the button stashes a request here and flips the
// `practice` flag; useDuel then emits "duel:practice" from INSIDE its own
// subscription effect — i.e. only AFTER it is already listening — so the start
// can never be missed. The request is consumed exactly once (StrictMode-safe).

type PracticeCb = (ok: boolean, error?: string) => void;

let _pending: PracticeCb | null = null;

/** Stash a pending practice request + its result callback (set by App's
 *  onTestDuel right before it flips the `practice` flag). */
export function requestPractice(cb: PracticeCb): void {
  _pending = cb;
}

/** Take and clear the pending request (called once by useDuel after it has
 *  attached its socket listeners). Returns null if nothing is pending. */
export function consumePracticeRequest(): PracticeCb | null {
  const cb = _pending;
  _pending = null;
  return cb;
}
