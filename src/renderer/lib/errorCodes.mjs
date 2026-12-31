// Electron's contextBridge keeps only the message of an Error that crosses from the preload to the page: `code` is lost.
// For the groups below the preload rejects with a plain { message, code } object, which does cross, and this turns it back
// into an Error with its code (TRIAL_USED, TRIAL_VERIFY_EMAIL, SIGNIN_CANCELLED, ...).
export function reviveError(e) {
  if (!e || typeof e !== 'object' || e instanceof Error) return e;
  const err = new Error(typeof e.message === 'string' && e.message ? e.message : 'IPC request failed.');
  if (typeof e.code === 'string') err.code = e.code;
  return err;
}

export function withCodes(group) {
  return Object.fromEntries(Object.entries(group).map(([name, fn]) => [name, (...args) => {
    const r = fn(...args);
    return r && typeof r.then === 'function' ? r.then((v) => v, (e) => { throw reviveError(e); }) : r;
  }]));
}
