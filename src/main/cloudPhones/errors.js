'use strict';
// Errors of the Cloud phones page. `code` is a stable key the page translates (cloudPhones:errors.<code>); `message` is plain
// English for the log. Neither ever holds a key, a screen address or a proxy password.
class PhoneError extends Error {
  constructor(code, message, { providerCode = null, status = null } = {}) {
    super(message || code);
    this.name = 'PhoneError';
    this.code = `PHONES_${code}`;
    this.providerCode = providerCode;
    this.status = status;
  }
}
module.exports = { PhoneError };
