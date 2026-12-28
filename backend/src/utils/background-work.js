/**
 * Work nobody waits for (an email after a reply was sent, a background round): noted here, so that
 * a shutdown lets it finish before the process ends.
 */
const pending = new Set();

/** Notes `promise` until it settles, and returns it unchanged (its errors stay the caller's). */
export function inBackground(promise) {
  pending.add(promise);
  const forget = () => pending.delete(promise);
  promise.then(forget, forget);
  return promise;
}

/** Resolves once all noted work has settled, including work it started meanwhile. Never rejects. */
export async function backgroundWorkDone() {
  while (pending.size > 0) await Promise.allSettled([...pending]);
}
