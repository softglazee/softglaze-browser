'use strict';
// Cloud phones talk to the page through one request channel: { op, args }. `state` answers everybody (it says whether the page is
// on); every other op is refused while the feature is off (flag.js).
const { phonesEnabled } = require('./flag');
const { PhoneError } = require('./errors');
const { createCloudPhones } = require('./service');

const CLOUD_PHONES_CALL = 'cloud-phones:call';
const OPS = Object.freeze(['connect', 'disconnect', 'list', 'start', 'stop', 'stopAll', 'open', 'setProxy', 'link']);

function createCloudPhonesHandlers({ isCertifiedOwner, ...deps }) {
  const service = createCloudPhones(deps);
  return {
    service,
    async call(payload) {
      const op = String((payload && payload.op) || '');
      const on = phonesEnabled(await isCertifiedOwner());
      // The app asks `state` once when it opens: a share a crash left on is switched off then, whoever is signed in.
      if (op === 'state') service.cleanup().catch(() => {});
      if (op === 'state') return on ? { enabled: true, ...(await service.state()) } : { enabled: false };
      if (!on) throw new PhoneError('OFF', 'Cloud phones are not available in this version.');
      if (!OPS.includes(op)) throw new PhoneError('UNKNOWN', 'Unknown request.');
      return service[op](payload.args && typeof payload.args === 'object' ? payload.args : {});
    }
  };
}

module.exports = { CLOUD_PHONES_CALL, OPS, createCloudPhonesHandlers };
