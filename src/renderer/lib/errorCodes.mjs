// Electron's contextBridge keeps only the message of an Error that crosses from the preload to the page: `code` is lost.
// So the preload rejects with a plain { message, code } object, which does cross, and this turns it back into an Error with
// its code (TRIAL_USED, SEAT_LIMIT, PHONES_CREDIT, ...). Every group of softglazeApi goes through it.
export function reviveError(e) {
  if (!e || typeof e !== 'object' || e instanceof Error) return e;
  const err = new Error(typeof e.message === 'string' && e.message ? e.message : 'IPC request failed.');
  if (typeof e.code === 'string') err.code = e.code;
  if (typeof e.platform === 'string') err.platform = e.platform;
  return err;
}

export function withCodes(group) {
  return Object.fromEntries(Object.entries(group).map(([name, v]) => {
    if (v && typeof v === 'object') return [name, withCodes(v)];
    if (typeof v !== 'function') return [name, v];
    return [name, (...args) => {
      const r = v(...args);
      return r && typeof r.then === 'function' ? r.then((x) => x, (e) => { throw reviveError(e); }) : r;
    }];
  }));
}
