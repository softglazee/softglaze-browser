'use strict';
// DuoPlus OpenAPI (help.duoplus.net/docs, read 31 Dec 2026; facts and open doubts in docs/CLOUD-PHONES.md).
// POST + JSON, headers DuoPlus-API-Key and Lang, code 200 = fine, 401 = key not accepted. One request a second for each
// interface, so calls to one interface wait their turn here.
// The screen is their "Share Cloud Phone" link: service.js switches sharing on for one window and off again after it.
const crypto = require('node:crypto');
const { PhoneError } = require('../errors');
const { createHttp, hostAllowed } = require('../http');

const API_HOST = 'openapi.duoplus.net';
const SCREEN_HOSTS = ['.duoplus.net', 'duoplus.net', '.duoplus.cn', 'duoplus.cn'];
const API = '/api/v1/';
const GAP_MS = 1100; // a little over their second, counted from the end of the call before
const PAGE = 100;
const MAX_PAGES = 20;
const BATCH = 20;
const STATUS = { 0: 'setup', 1: 'on', 2: 'off', 3: 'expired', 4: 'overdue', 10: 'starting', 11: 'configuring', 12: 'failed' };
const PROXY_TYPES = { SOCKS5: 'socks5', HTTP: 'http', HTTPS: 'https' };
const OURS = 'SoftGlaze ';
const BUSY = /being configured/i;

// One queue per key and interface, kept outside the client so a new client (key saved again) still waits its turn.
const lanes = new Map(); // lane -> { tail, last }
function inTurn(lane, fn, { now, sleep, gap }) {
  const l = lanes.get(lane) || { tail: Promise.resolve(), last: null };
  lanes.set(lane, l);
  const run = l.tail.then(async () => {
    const wait = l.last == null ? 0 : Math.min(gap, l.last + gap - now());
    if (wait > 0) await sleep(wait);
    try { return await fn(); } finally { l.last = now(); }
  });
  l.tail = run.catch(() => {});
  return run;
}

const ids = (v) => (Array.isArray(v) ? v.map(String) : []);
const address = (s) => String(s == null ? '' : s).trim().toLowerCase();

function create({ secrets, fetch, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const post = createHttp({ fetch, apiHost: API_HOST, now });
  const owner = crypto.createHash('sha256').update(secrets.apiKey).digest('hex').slice(0, 16);
  const clock = { now, sleep };

  async function call(name, body) {
    const path = API + name;
    const { status, json } = await inTurn(`${owner}:${name}`, () => post(path, { headers: { 'DuoPlus-API-Key': secrets.apiKey, Lang: 'en' }, body: JSON.stringify(body) }), { ...clock, gap: GAP_MS });
    if (status === 401 || status === 403 || [401, 160000, 160005].includes(json.code)) throw new PhoneError('KEY', 'DuoPlus refused the API key.', { status });
    if (json.code !== 200) throw new PhoneError('PROVIDER', `DuoPlus answered ${Number(json.code)}.`, { providerCode: json.code, status });
    return json.data || {};
  }
  async function pages(name, filter) {
    const out = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const d = await call(name, { ...filter, page, pagesize: PAGE });
      const items = Array.isArray(d.list) ? d.list : [];
      out.push(...items);
      if (!items.length || page >= Number(d.total_page || 1)) break;
    }
    return out;
  }
  const phone = (p) => ({
    id: String(p.id), name: String(p.name || p.id), status: STATUS[p.status] || 'unknown', system: String(p.os || ''), model: '',
    // The list does not say whether a phone starts as "temporary" (paid while on) or "subscription".
    country: String(p.area || p.region || ''), billing: 'unknown', expiresAt: isoOf(p.expired_at)
  });
  async function statusOf(id) {
    const d = await call('cloudPhone/status', { image_ids: [id] });
    const p = (Array.isArray(d.list) ? d.list : []).find((x) => String(x.id) === id);
    if (!p) throw new PhoneError('GONE', 'Unknown phone.');
    return STATUS[p.status] || 'unknown';
  }
  const needsSetup = (s) => s === 'setup' || s === 'failed';
  // Why DuoPlus listed a phone under "fail". Its own words come first (undocumented `fail_reason`), then the phone's status.
  async function explain(id, wanted, reason) {
    if (/balance/i.test(reason)) throw new PhoneError('CREDIT', 'Not enough balance or startup time at DuoPlus.');
    const s = await statusOf(id);
    if (wanted.includes(s)) return;
    if (needsSetup(s)) throw new PhoneError('SETUP', 'The phone needs its first set-up at DuoPlus.');
    if (s === 'expired' || s === 'overdue') throw new PhoneError('EXPIRED', 'The phone has expired.');
    throw new PhoneError('REFUSED', 'DuoPlus did not do it.');
  }
  async function power(name, list) {
    const d = await call(name, { image_ids: list });
    const ok = new Set(ids(d.success));
    return { done: list.filter((id) => ok.has(id)), failed: list.filter((id) => !ok.has(id)), reasons: d.fail_reason || {} };
  }
  async function proxySwitch(id, status) {
    let why = '';
    for (let i = 0; i < 5; i += 1) {
      const d = await call('cloudPhone/proxySwitch', { image_ids: [id], status });
      if (!ids(d.fail).includes(id)) return;
      why = String((d.fail_reason || {})[id] || '');
      if (!BUSY.test(why)) break;
      await sleep(3000); // set up again after a change of its proxy
    }
    if (BUSY.test(why)) throw new PhoneError('BUSY', 'DuoPlus is still setting up the phone.');
    if (/not turned on/i.test(why)) throw new PhoneError('NOT_RUNNING', 'DuoPlus switches a proxy only while the phone is on.');
    throw new PhoneError('PROXY', 'DuoPlus could not switch the proxy.');
  }
  // DuoPlus keeps its own list of proxies; a phone takes one of those by its id. An entry we added is brought up to date, one
  // the person added for the same address and user is used as it is, and only a missing one is added.
  async function proxyId(proxy, protocol) {
    const same = (await pages('proxy/list', {})).filter((p) => address(p.host) === address(proxy.host) && Number(p.port) === Number(proxy.port) && String(p.user || '') === String(proxy.username || ''));
    const ours = same.find((p) => String(p.name || '').startsWith(OURS));
    const fields = { protocol, host: proxy.host, port: Number(proxy.port), user: proxy.username || '', password: proxy.password || '', name: `${OURS}${protocol} ${proxy.host}:${proxy.port}` };
    if (ours) {
      const d = await call('proxy/update', { id: String(ours.id), ...fields });
      return { id: String(ours.id), on: ids(d.result && d.result.success) }; // the phones that already use it are set up again
    }
    if (same.length) return { id: String(same[0].id), on: [] };
    const d = await call('proxy/add', { proxy_list: [fields] });
    const added = (Array.isArray(d.success) ? d.success : [])[0];
    if (!added || !added.id) throw new PhoneError('PROXY', 'DuoPlus did not accept the proxy.');
    return { id: String(added.id), on: [] };
  }
  async function share(list, config) {
    return call('cloudPhone/share', { share: [{ image_ids: list, config }] });
  }

  return {
    async test() { await call('cloudPhone/list', { page: 1, pagesize: 1 }); },
    async list() { return (await pages('cloudPhone/list', {})).map(phone); },
    async find(id) { return (await pages('cloudPhone/list', { image_id: [id] })).map(phone).find((p) => p.id === id) || null; },
    async start(id) {
      const r = await power('cloudPhone/powerOn', [id]);
      if (r.failed.length) await explain(id, ['on', 'starting'], String(r.reasons[id] || ''));
      return { screenUrl: null };
    },
    async stop(id) {
      const r = await power('cloudPhone/powerOff', [id]);
      if (r.failed.length) await explain(id, ['off'], '');
    },
    async stopMany(list) {
      const out = { done: [], failed: [] };
      for (let i = 0; i < list.length; i += BATCH) {
        const part = list.slice(i, i + BATCH);
        try { const r = await power('cloudPhone/powerOff', part); out.done.push(...r.done); out.failed.push(...r.failed.map((id) => ({ id, code: 'PHONES_REFUSED' }))); } catch (e) {
          out.failed.push(...part.map((id) => ({ id, code: e instanceof PhoneError ? e.code : 'PHONES_PROVIDER' })));
        }
      }
      return out;
    },
    // proxy null = the phone's proxy is switched off.
    async setProxy(id, proxy) {
      const protocol = proxy ? PROXY_TYPES[proxy.type] : null;
      if (proxy && !protocol) throw new PhoneError('PROXY_TYPE', 'This kind of proxy is not supported by DuoPlus.');
      // One proxy change at a time: two at once could both add the same proxy.
      await inTurn(`${owner}:set-proxy`, async () => {
        const status = await statusOf(id);
        if (needsSetup(status)) throw new PhoneError('SETUP', 'The phone needs its first set-up at DuoPlus.');
        if (!proxy) { await proxySwitch(id, 0); return; }
        const px = await proxyId(proxy, protocol);
        // DuoPlus is busy with a phone that already has it and would refuse a second request.
        if (!px.on.includes(id)) {
          const d = await call('cloudPhone/update', { images: [{ image_id: id, proxy: { id: px.id } }] });
          if (ids(d.fail).includes(id)) {
            const busy = BUSY.test(String((d.fail_reason || {})[id] || ''));
            throw busy ? new PhoneError('BUSY', 'DuoPlus is still setting up the phone.') : new PhoneError('PROXY', 'DuoPlus could not give the phone this proxy.');
          }
        }
        // It may have been switched off before. A phone that is off refuses the switch and keeps the proxy just given to it.
        if (status === 'on') await proxySwitch(id, 1);
      }, { ...clock, gap: 0 });
    },
    // Whether sharing is on for this phone (asked before we share, so that a share the person made is never replaced).
    async isShared(id) { return (await pages('cloudPhone/list', { image_id: [id], share_status: [1] })).some((p) => String(p.id) === id); },
    // Sharing on: anyone with the link and the password can use the phone, without the extra rights (reset, factory reset,
    // edit, cloud drive, command line). password_autofill is not sent: sending it changes the team's own setting.
    async shareOn(id, password) {
      const d = await share([id], { share_status: 1, share_code: password, share_auth: [] });
      let url = typeof d[id] === 'string' ? d[id] : '';
      if (!hostAllowed(url, SCREEN_HOSTS)) {
        // The host is all we note: it tells us which address to allow if their link ever lives somewhere else.
        let host = '';
        try { host = new URL(url).hostname; } catch (_) { host = 'none'; }
        console.warn(`[cloud phones] DuoPlus share link refused, host: ${host}`);
        return { url: null, passwordInLink: false };
      }
      // Their example link carries the password after "#" (never sent to a server). Without it, add it the same way.
      const passwordInLink = url.includes('#password=');
      if (!passwordInLink && !url.includes('#')) url += `#password=${encodeURIComponent(password)}`;
      return { url, passwordInLink };
    },
    async shareOff(list) {
      for (let i = 0; i < list.length; i += BATCH) await share(list.slice(i, i + BATCH), { share_status: 2 });
    }
  };
}

// "1801296280" (seconds, what the API really sends) or "2024-06-10 19:14:56" (what the docs show, no time zone named).
function isoOf(value) {
  if (/^\d{9,11}$/.test(String(value || ''))) return new Date(Number(value) * 1000).toISOString();
  const t = Date.parse(String(value || '').replace(' ', 'T'));
  return Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : null;
}

module.exports = {
  id: 'duoplus', name: 'DuoPlus', site: 'https://www.duoplus.net/', console: 'https://my.duoplus.net/',
  fields: [{ id: 'apiKey', pattern: /^[\x21-\x7e]{8,512}$/ }], features: { power: true, screen: true, proxy: true, share: true }, screenHosts: SCREEN_HOSTS, apiHost: API_HOST, create
};
