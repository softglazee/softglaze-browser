'use strict';
// VMOS Cloud OpenAPI (cloud.vmoscloud.com/vmoscloud/doc/en, read 31 Dec 2026; facts in docs/CLOUD-PHONES.md).
// Signature V2: X-Sign = sha256 hex of SK + X-Timestamp (unix seconds) + path + body.
// Phones rented by the day or month are always on; only "timed" phones can be powered on and off (timingPadOn / timingPadOff).
// VMOS support (email, 31 Dec 2026): supplierType "6" in userPadList is a phone paid by the minute or hour. When the field is
// missing, Start and Stop are offered and the provider's refusal is explained.
// There is no screen address: the screen needs their web SDK. Until that is built the phone is opened on their own website.
const crypto = require('node:crypto');
const { PhoneError } = require('../errors');
const { createHttp } = require('../http');

const API_HOST = 'api.vmoscloud.com';
const BASE = '/vcpcloud/api/padApi/';
const ROWS = 500;
const MAX_PAGES = 10;
const PROXY_TYPES = { SOCKS5: 'socks5', HTTP: 'http-relay', HTTPS: 'http-relay' };
const CODES = {
  2031: 'KEY', 2032: 'KEY', 2019: 'KEY', 1117: 'KEY', 100007: 'KEY', 1116: 'IP_LIST', 2033: 'CLOCK', 1002: 'ACCOUNT',
  2020: 'GONE', 110013: 'GONE', 110028: 'GONE', 110031: 'BUSY', 100011: 'BUSY', 110014: 'RATE'
};
function statusOf(p, now) {
  if (Number(p.signExpirationTime) > 0 && Number(p.signExpirationTime) < now) return 'expired';
  const s = Number(p.cvmStatus);
  if (s === 100 || s === 101 || s === 121) return 'on';
  if ([99, 102, 103, 107, 108, 111, 113, 115, 116, 119, 120, 201, 202].includes(s)) return 'starting';
  return 'unknown';
}
function sign(sk, ts, path, body) { return crypto.createHash('sha256').update(`${sk}${ts}${path}${body}`, 'utf8').digest('hex'); }

function create({ secrets, fetch, now = () => Date.now() }) {
  const post = createHttp({ fetch, apiHost: API_HOST, now });
  async function call(name, data, map = {}) {
    const path = BASE + name;
    const body = JSON.stringify(data);
    const ts = String(Math.floor(now() / 1000));
    const { status, json } = await post(path, { headers: { 'X-Access-Key': secrets.accessKey, 'X-Timestamp': ts, 'X-Sign': sign(secrets.secretKey, ts, path, body), 'accept-language': 'en' }, body });
    if (json.code !== 200) throw new PhoneError(map[json.code] || CODES[json.code] || (status === 401 ? 'KEY' : 'PROVIDER'), `VMOS Cloud answered ${json.code}.`, { providerCode: json.code, status });
    return json;
  }
  // The docs name no code for "this phone is not a timed one"; these two are the likely ones (to be seen with a real account).
  const NOT_TIMED = { 1001: 'ALWAYS_ON', 120007: 'ALWAYS_ON' };
  return {
    async test() { await call('userPadList', { page: 1, rows: 1 }); },
    async list() {
      const out = [];
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const r = await call('userPadList', { page, rows: ROWS });
        for (const p of Array.isArray(r.data) ? r.data : []) {
          const kind = p.supplierType == null || p.supplierType === '' ? null : String(p.supplierType);
          out.push({
            ...(kind && kind !== '6' ? { power: false } : {}),
            id: String(p.padCode), name: String(p.remark || p.padName || p.padCode), status: statusOf(p, now()), system: p.androidVersion ? `Android ${p.androidVersion}` : '',
            model: String(p.configName || ''), country: String(p.ipAddress || ''), billing: kind == null ? 'unknown' : kind === '6' ? 'minute' : 'month', expiresAt: Number(p.signExpirationTime) > 0 ? new Date(Number(p.signExpirationTime)).toISOString() : null
          });
        }
        if (r.hasNext !== true) break;
      }
      return out;
    },
    async start(id) { await call('timingPadOn', { padCodes: [id] }, NOT_TIMED); return { screenUrl: null }; },
    // isBackUp 1 keeps what is on the phone (0 would delete it for good).
    async stop(id) { await call('timingPadOff', { padCodes: [id], isBackUp: 1 }, NOT_TIMED); },
    async setProxy(id, proxy) {
      if (proxy && !PROXY_TYPES[proxy.type]) throw new PhoneError('PROXY_TYPE', 'This kind of proxy is not supported by VMOS Cloud.');
      await call('setProxy', proxy
        ? { padCodes: [id], enable: true, ip: proxy.host, port: proxy.port, account: proxy.username || '', password: proxy.password || '', proxyType: 'proxy', proxyName: PROXY_TYPES[proxy.type] }
        : { padCodes: [id], enable: false });
    }
  };
}

module.exports = {
  id: 'vmos', name: 'VMOS Cloud', site: 'https://www.vmoscloud.com/', console: 'https://cloud.vmoscloud.com/',
  fields: [{ id: 'accessKey', pattern: /^[\x21-\x7e]{8,256}$/ }, { id: 'secretKey', pattern: /^[\x21-\x7e]{8,256}$/ }], features: { power: true, screen: false, proxy: true }, screenHosts: [], apiHost: API_HOST, create, sign
};
