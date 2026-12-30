'use strict';
// GeeLark OpenAPI (github.com/GeeLark/geelark-openapi, read 31 Dec 2026; facts in docs/CLOUD-PHONES.md).
// Token mode: Authorization: Bearer <token> and a new traceId (UUID v4) on every request.
const crypto = require('node:crypto');
const { PhoneError } = require('../errors');
const { createHttp, hostAllowed } = require('../http');

const API_HOST = 'openapi.geelark.com';
const SCREEN_HOSTS = ['.geelark.com', 'geelark.com'];
const PAGE = 100;
const MAX_PAGES = 20;
const STATUS = { 0: 'on', 1: 'starting', 2: 'off', 3: 'expired' };
const PROXY_TYPES = { SOCKS5: 1, HTTP: 2, HTTPS: 3 };
const CODES = {
  40003: 'KEY', 40014: 'LOCKED', 40007: 'RATE', 40017: 'RATE', 40011: 'PLAN', 43002: 'PLAN', 40015: 'ACCOUNT', 40018: 'ACCOUNT', 40016: 'IP_LIST', 41001: 'CREDIT',
  42001: 'GONE', 43004: 'EXPIRED', 43005: 'BUSY', 43006: 'BUSY', 43007: 'BUSY', 43010: 'BUSY', 43011: 'BUSY', 43021: 'BUSY', 43036: 'BUSY', 43008: 'CAPACITY', 43017: 'CAPACITY', 43020: 'MAINTENANCE', 43029: 'MAINTENANCE',
  45002: 'PROXY', 47002: 'CAPACITY', 47004: 'GONE'
};
const fail = (code, status) => new PhoneError(CODES[code] || 'PROVIDER', `GeeLark answered ${code}.`, { providerCode: code, status });

function create({ secrets, fetch, now }) {
  const post = createHttp({ fetch, apiHost: API_HOST, now });
  async function call(path, body) {
    const { status, json } = await post(path, { headers: { authorization: `Bearer ${secrets.token}`, traceId: crypto.randomUUID().toUpperCase() }, body: JSON.stringify(body) });
    if (status === 401 || status === 403) throw new PhoneError('KEY', 'GeeLark refused the token.', { status });
    // 40006 = some of a batch failed: the callers read failDetails.
    if (json.code !== 0 && json.code !== 40006) throw fail(json.code, status);
    return json.data || {};
  }
  const one = (data, id) => {
    const bad = (Array.isArray(data.failDetails) ? data.failDetails : []).find((x) => String(x.id) === id) || (data.failAmount ? (data.failDetails || [])[0] : null);
    if (bad) throw fail(bad.code);
    return (Array.isArray(data.successDetails) ? data.successDetails : []).find((x) => String(x.id) === id) || null;
  };
  return {
    async test() { await call('/open/v1/phone/list', { page: 1, pageSize: 1 }); },
    async list() {
      const out = [];
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const d = await call('/open/v1/phone/list', { page, pageSize: PAGE });
        const items = Array.isArray(d.items) ? d.items : [];
        for (const p of items) {
          const eq = p.equipmentInfo || {};
          out.push({
            id: String(p.id), name: String(p.serialName || p.serialNo || p.id), status: STATUS[p.status] || 'unknown',
            system: String(p.systemVer || eq.osVersion || ''), model: [eq.deviceBrand, eq.deviceModel].filter(Boolean).join(' '), country: String(eq.countryName || ''),
            billing: p.chargeMode === 1 || p.hasBind === true ? 'month' : 'minute', expiresAt: p.monthlyExpire ? new Date(p.monthlyExpire * 1000).toISOString() : null
          });
        }
        if (items.length < PAGE || out.length >= Number(d.total || 0)) break;
      }
      return out;
    },
    // The answer carries the address of the phone's screen, meant to be opened in a browser.
    async start(id) {
      const ok = one(await call('/open/v1/phone/start', { ids: [id] }), id);
      const url = ok && typeof ok.url === 'string' ? ok.url : '';
      return { screenUrl: hostAllowed(url, SCREEN_HOSTS) ? url : null };
    },
    async stop(id) { one(await call('/open/v1/phone/stop', { ids: [id] }), id); },
    // proxy null = no proxy.
    async setProxy(id, proxy) {
      const typeId = proxy ? PROXY_TYPES[proxy.type] : -1;
      if (!typeId) throw new PhoneError('PROXY_TYPE', 'This kind of proxy is not supported by GeeLark.');
      await call('/open/v1/phone/detail/update', { id, proxyConfig: proxy ? { typeId, server: proxy.host, port: proxy.port, username: proxy.username || '', password: proxy.password || '' } : { typeId } });
    }
  };
}

module.exports = {
  id: 'geelark', name: 'GeeLark', site: 'https://www.geelark.com/', console: 'https://app.geelark.com/',
  fields: [{ id: 'token', pattern: /^[\x21-\x7e]{12,512}$/ }], features: { power: true, screen: true, proxy: true }, screenHosts: SCREEN_HOSTS, apiHost: API_HOST, create
};
