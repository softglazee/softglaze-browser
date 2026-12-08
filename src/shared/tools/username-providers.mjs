// App copy of the website's proxy username builder core (named providers). In the app the grammar sits next to the
// connectors it was ported from, and test/tools/username-providers.test.mjs checks both give the same login.
// Proxy username builder: the logic, with no DOM, so the page script and the unit tests share it.
//
// Every provider here is one grammar spec ported from SoftGlaze Browser's own connector code (the app repository,
// src/main/proxyVendorUtils.js for the username builders, src/main/ipcHandlers.js for the gateways, the
// ports, the defaults and the checks each connector makes before it builds a login). The helper functions
// below keep the app's names so a reader can diff them. tests/tools/proxy-username-builder.test.mjs requires
// the app's module and checks that both give the same username for the same inputs. Only providers whose grammar
// is implemented in the app are listed; nothing here is guessed.
//
// A spec:
//   id, name, partner   the provider, and its /partners/<slug> page
//   docs                the docs URL the app's code comment names, or null when the comment names none
//   example             sample base username and password for the "Try an example" button
//   pools               [{ id, label }] when the grammar has a pool/zone/network switch
//   protocols           which of http, https, socks5 the gateway takes
//   gateway(f)          { host, port } for the form (f.protocol, f.pool, f.sticky, f.region)
//   ttl                 { max } minutes, or null when the provider has no session time
//   geo                 which of country, state, city the grammar reads
//   sid                 how the app makes a sticky session id: style alnum | hex | mint | digits | ports | none
//   notes               [{ k, v }] message keys with values, shown under the form
//   check(f)            error codes the app's connector raises before it builds anything
//   build(f, sid)       { username, password } for one row (sid is '' for a rotating row)

// ---- helpers ported from the app (proxyVendorUtils.js), same names ----

function placeToken(value, joiner = '_') {
  const out = String(value || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .trim().toLowerCase().replace(/[\s_-]+/g, joiner);
  return out.replace(joiner ? /[^a-z0-9_]/g : /[^a-z0-9]/g, '').replace(/^_+|_+$/g, '');
}

function isoCountry(value) {
  const v = String(value || '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(v) ? v : '';
}

// ipcHandlers.js normCountryCode
function normCountryCode(value) {
  const v = String(value || '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(v) ? v : '';
}

const OXYLABS_FLAGS = /-(?:cc|city|st|cn|postalcode|sessid|sesstime|asn|geohash|geohash_fallback)-[^-]*/gi;
const OXYLABS_MAX_SESSTIME = 1440;
function oxylabsBaseUser(raw) {
  const user = String(raw || '').trim().replace(OXYLABS_FLAGS, '');
  if (!user) return '';
  return /^customer-/i.test(user) ? user : `customer-${user}`;
}
function oxylabsUsername(base, { country, state, city, session, minutes } = {}) {
  const parts = [base];
  const cc = isoCountry(country);
  const ct = placeToken(city, '_');
  const st = placeToken(state, '_').replace(/^us_/, '');
  if (cc && ct) parts.push(`cc-${cc}`, `city-${ct}`);
  else if (st && (!cc || cc === 'US')) parts.push(`st-us_${st}`);
  else if (cc) parts.push(`cc-${cc}`);
  if (session) {
    parts.push(`sessid-${session}`);
    const m = Number.parseInt(String(minutes), 10);
    if (Number.isFinite(m) && m > 0) parts.push(`sesstime-${Math.min(OXYLABS_MAX_SESSTIME, m)}`);
  }
  return parts.join('-');
}

const DECODO_FLAGS = /-(?:country|state|city|zip|asn|continent|session|sessionduration|geohash)-[^-]*/gi;
const DECODO_MAX_DURATION = 1440;
function decodoBaseUser(raw) {
  const user = String(raw || '').trim().replace(DECODO_FLAGS, '');
  if (!user) return '';
  return /^user-/i.test(user) ? user : `user-${user}`;
}
function decodoUsername(base, { country, state, city, session, minutes } = {}) {
  const parts = [base];
  const cc = isoCountry(country).toLowerCase();
  const ct = placeToken(city, '_');
  const st = placeToken(state, '_').replace(/^us_/, '');
  if (cc) parts.push(`country-${cc}`);
  if (cc && ct) parts.push(`city-${ct}`);
  else if (st && cc === 'us') parts.push(`state-us_${st}`);
  if (session) {
    parts.push(`session-${session}`);
    const m = Number.parseInt(String(minutes), 10);
    if (Number.isFinite(m) && m > 0) parts.push(`sessionduration-${Math.min(DECODO_MAX_DURATION, m)}`);
  }
  return parts.join('-');
}

const BRIGHTDATA_OWN_FLAGS = new Set(['country', 'state', 'city', 'zip', 'asn', 'session', 'ip']);
function brightDataZoneUser(raw) {
  const m = /^(brd-customer-[^-\s]+-zone-[^-\s]+)((?:-[^-\s]+)*)$/.exec(String(raw || '').trim());
  if (!m) return null;
  const tokens = m[2].split('-').filter(Boolean);
  const kept = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    if (!BRIGHTDATA_OWN_FLAGS.has(tokens[i].toLowerCase())) kept.push(tokens[i], tokens[i + 1]);
  }
  return { base: [m[1], ...kept].join('-'), zone: m[1].split('-zone-')[1] };
}
const US_STATE_CODES = Object.freeze({
  alabama: 'al', alaska: 'ak', arizona: 'az', arkansas: 'ar', california: 'ca', colorado: 'co', connecticut: 'ct',
  delaware: 'de', districtofcolumbia: 'dc', florida: 'fl', georgia: 'ga', hawaii: 'hi', idaho: 'id', illinois: 'il',
  indiana: 'in', iowa: 'ia', kansas: 'ks', kentucky: 'ky', louisiana: 'la', maine: 'me', maryland: 'md',
  massachusetts: 'ma', michigan: 'mi', minnesota: 'mn', mississippi: 'ms', missouri: 'mo', montana: 'mt',
  nebraska: 'ne', nevada: 'nv', newhampshire: 'nh', newjersey: 'nj', newmexico: 'nm', newyork: 'ny',
  northcarolina: 'nc', northdakota: 'nd', ohio: 'oh', oklahoma: 'ok', oregon: 'or', pennsylvania: 'pa',
  rhodeisland: 'ri', southcarolina: 'sc', southdakota: 'sd', tennessee: 'tn', texas: 'tx', utah: 'ut',
  vermont: 'vt', virginia: 'va', washington: 'wa', westvirginia: 'wv', wisconsin: 'wi', wyoming: 'wy'
});
function brightDataState(value) {
  const t = placeToken(value, '');
  if (!t) return '';
  if (/^[a-z]{2}$/.test(t) && Object.values(US_STATE_CODES).includes(t)) return t;
  return US_STATE_CODES[t] || '';
}
function brightDataUsername(base, { country, state, city, session } = {}) {
  const parts = [base];
  const cc = isoCountry(country).toLowerCase();
  const ct = placeToken(city, '');
  const st = brightDataState(state);
  if (cc) parts.push(`country-${cc}`);
  if (cc && ct) parts.push(`city-${ct}`);
  else if (cc === 'us' && st) parts.push(`state-${st}`);
  if (session) parts.push(`session-${session}`);
  return parts.join('-');
}

function apifyUsername({ country, state, session } = {}) {
  const parts = ['groups-RESIDENTIAL'];
  const cc = isoCountry(country);
  const st = String(state || '').trim().toUpperCase();
  if (cc) parts.push(cc === 'US' && /^[A-Z]{2}$/.test(st) ? `country-US_${st}` : `country-${cc}`);
  const sid = String(session || '').replace(/[^A-Za-z0-9._~]/g, '').slice(0, 50);
  if (sid) parts.push(`session-${sid}`);
  return parts.join(',');
}

const NODEMAVEN_TTL = /^[1-9]\d*[smh]$/;
function nodeMavenTtl(value) {
  const v = String(value || '').trim().toLowerCase();
  return NODEMAVEN_TTL.test(v) ? v : '';
}
function nodeMavenToken(v) {
  const s = String(v || '').trim().toLowerCase().replace(/\s+/g, '_');
  if (!s || s.includes('-')) return '';
  return s.replace(/[^a-z0-9_]/g, '');
}
function nodeMavenUsername(login, { country, region, city, isp, type, sid, ttl, filter, ipv4 } = {}) {
  const base = String(login || '').trim();
  if (!base) return '';
  const parts = [base];
  const cc = String(country || '').trim().toLowerCase().replace(/[^a-z]/g, '');
  const hasCountry = /^[a-z]{2}$/.test(cc);
  if (hasCountry) parts.push('country', cc);
  const rg = nodeMavenToken(region);
  if (hasCountry && rg) parts.push('region', rg);
  const ct = nodeMavenToken(city);
  if (hasCountry && rg && ct) parts.push('city', ct);
  const ip = nodeMavenToken(isp);
  if (ip) parts.push('isp', ip);
  const ty = nodeMavenToken(type);
  if (ty === 'residential' || ty === 'mobile') parts.push('type', ty);
  const sd = String(sid || '').trim().replace(/[^A-Za-z0-9]/g, '');
  if (sd) parts.push('sid', sd);
  const tl = nodeMavenTtl(ttl);
  if (sd && tl) parts.push('ttl', tl);
  const fl = String(filter || '').trim().toLowerCase();
  if (/^(low|medium|high)$/.test(fl)) parts.push('filter', fl);
  if (ipv4 === true) parts.push('ipv4', 'true');
  return parts.join('-');
}
// ipcHandlers.js nodeMavenTtlFromMinutes
function nodeMavenTtlFromMinutes(life) {
  const m = Number.parseInt(String(life || ''), 10);
  if (!Number.isFinite(m) || m <= 0) return '';
  return m % 60 === 0 ? `${m / 60}h` : `${m}m`;
}

const CATPROXIES_RESI_MAX_LIFETIME = 1440;
function catProxiesResiUsername(base, { country, state, city, session, lifetimeMin } = {}) {
  let u = `${String(base || '').trim()}-type-residential`;
  const code = (v) => String(v || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
  const cc = code(country);
  const hasCc = /^[a-z]{2}$/.test(cc);
  if (hasCc) u += `-country-${cc}`;
  const st = hasCc ? code(state) : '';
  if (st) u += `-state-${st}`;
  const ct = hasCc ? code(city) : '';
  if (ct) u += `-city-${ct}`;
  const sid = String(session || '').trim().replace(/[^A-Za-z0-9]/g, '');
  const life = Number(lifetimeMin);
  if (sid && Number.isInteger(life) && life > 0) u += `-lifetime-${Math.min(life, CATPROXIES_RESI_MAX_LIFETIME)}-session-${sid}`;
  return u;
}
const CATPROXIES_MOBILE_TTLS = Object.freeze([1, 5, 10, 30, 60, 120, 180, 240]);
function catProxiesMobileTtl(minutes) {
  const n = Number(minutes);
  if (!Number.isInteger(n) || n < 1) return 0;
  return CATPROXIES_MOBILE_TTLS.filter((t) => t <= n).pop();
}
function catProxiesMobileUsername(base, { country, region, city, session, ttlMin } = {}) {
  let u = String(base || '').trim();
  const cc = String(country || '').trim().toUpperCase().replace(/[^A-Z]/g, '');
  const hasCc = /^[A-Z]{2}$/.test(cc);
  if (hasCc) u += `-country-${cc}`;
  const place = (v) => (hasCc ? String(v || '').trim().toLowerCase().replace(/\s+/g, '+').replace(/[^a-z0-9+]/g, '') : '');
  const rg = place(region);
  if (rg) u += `-region-${rg}`;
  const ct = place(city);
  if (ct) u += `-city-${ct}`;
  const sid = String(session || '').trim().replace(/[^A-Za-z0-9]/g, '');
  const ttl = catProxiesMobileTtl(ttlMin);
  if (sid) u += ttl ? `-sid-${sid}-ttl-${ttl}m` : `-sid-${sid}`;
  return u;
}
const CATPROXIES_PREMIUM_MAX_LIFETIME = 168 * 60;
function catProxiesPremiumSession(id) {
  const raw = String(id || '').trim().toLowerCase();
  if (!raw) return '';
  if (/^[a-z0-9]{8}$/.test(raw)) return raw;
  let a = 2166136261;
  let b = 0x9747b28c;
  for (const ch of raw) {
    const c = ch.codePointAt(0);
    a = Math.imul(a ^ c, 16777619) >>> 0;
    b = Math.imul(b ^ c, 16777619) >>> 0;
  }
  return a.toString(36).padStart(7, '0').slice(-4) + b.toString(36).padStart(7, '0').slice(-4);
}
function catProxiesPremiumLifetime(minutes) {
  const m = Number(minutes);
  if (!Number.isInteger(m) || m < 1) return '';
  const c = Math.min(m, CATPROXIES_PREMIUM_MAX_LIFETIME);
  return c % 60 === 0 ? `${c / 60}h` : `${c}m`;
}
function catProxiesPremiumPassword(base, { country, state, city, session, lifetimeMin } = {}) {
  const pass = base != null ? String(base) : '';
  const flags = [];
  const cc = String(country || '').trim().toLowerCase().replace(/[^a-z]/g, '');
  const hasCc = /^[a-z]{2}$/.test(cc);
  if (hasCc) flags.push(`country-${cc}`);
  const place = (v) => (hasCc ? String(v || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '') : '');
  const ct = place(city);
  const st = cc === 'us' ? place(state) : '';
  if (ct) flags.push(`city-${ct}`);
  else if (st) flags.push(`state-${st}`);
  const sid = catProxiesPremiumSession(session);
  if (sid) {
    flags.push(`session-${sid}`);
    const life = catProxiesPremiumLifetime(lifetimeMin);
    if (life) flags.push(`lifetime-${life}`);
  }
  return flags.length ? `${pass}-${flags.join('_')}` : pass;
}

function proxidizeGeoToken({ country, state, city } = {}) {
  const place = (v) => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]/g, '');
  const co = String(country || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(co)) return '';
  let out = `-co-${co}`;
  const st = place(state);
  if (st) out += `-st-${st}`;
  const ci = place(city);
  if (ci) out += `-ci-${ci}`;
  return out;
}
function proxidizePerGbUsername(base, { country, state, city, session, residential = false } = {}) {
  const u = String(base || '').trim().replace(/-type-residential$/i, '');
  if (!u) return '';
  let out = u;
  const sid = String(session || '').trim().replace(/[^A-Za-z0-9]/g, '').slice(0, 256);
  if (sid) out += `-s-${sid}`;
  out += proxidizeGeoToken({ country, state, city });
  if (residential) out += '-type-residential';
  return out;
}

const LIVEPROXIES_SID_MAX = 8;
function liveProxiesBaseUser(raw) {
  const m = String(raw || '').trim().match(/^([A-Za-z]{2}\d{2,})/);
  return m ? m[1].toUpperCase() : '';
}
function liveProxiesUsername(base, { country, sid } = {}) {
  const acct = liveProxiesBaseUser(base);
  const cc = String(country || '').trim().toLowerCase().replace(/[^a-z]/g, '');
  if (!acct || !/^[a-z]{2}$/.test(cc)) return '';
  const s = String(sid || '').replace(/\D/g, '').slice(0, 8);
  return `${acct}-lv_${cc}${s ? `-${s}` : ''}`;
}
const LIVEPROXIES_STICKY_SERVERS = 17;
function liveProxiesStickyHost(n) {
  const i = Math.max(1, Number.parseInt(String(n), 10) || 1);
  return `b2b-s${((i - 1) % LIVEPROXIES_STICKY_SERVERS) + 1}.liveproxies.io`;
}

function camelPlace(value) {
  return String(value || '').trim().split(/[\s_-]+/).filter(Boolean)
    .map((w) => w.replace(/[^A-Za-z0-9]/g, ''))
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('');
}

const RAPIDPROXY_MAX_STIME = 180;
function rapidProxySid(session) {
  const raw = String(session || '').trim();
  if (!raw) return '';
  if (/^\d{1,8}$/.test(raw)) return raw;
  let h = 2166136261;
  for (const ch of raw) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return String(10000000 + (h % 90000000));
}
function rapidProxyUsername(base, { country, state, city, session, lifeMin } = {}) {
  const sub = String(base || '').trim();
  const cc = String(country || '').trim().toUpperCase().replace(/[^A-Z]/g, '');
  const hasCc = /^[A-Z]{2}$/.test(cc);
  let user = `${sub}-residential-${hasCc ? cc : 'GLOBAL'}`;
  const st = camelPlace(state);
  if (hasCc && st) {
    user += `-state-${st}`;
    const ct = camelPlace(city);
    if (ct) user += `-city-${ct}`;
  }
  const sid = rapidProxySid(session);
  if (sid) {
    user += `-session-${sid}`;
    const m = Number(lifeMin);
    if (Number.isInteger(m) && m > 0) user += `-stime-${Math.min(m, RAPIDPROXY_MAX_STIME)}`;
  }
  return user;
}

const NOVADA_ZONES = Object.freeze({ residential: 'res', isp: 'isp', mobile: 'mob' });
const NOVADA_MAX_SESSTIME = Object.freeze({ res: 120, isp: 360, mob: 120 });
function novadaPlace(value) {
  return String(value || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}
function novadaUsername(base, { poolType, country, state, city, session, lifeMin } = {}) {
  const zone = NOVADA_ZONES[String(poolType || '').toLowerCase()] || NOVADA_ZONES.residential;
  let user = `${String(base || '').trim()}-zone-${zone}`;
  const cc = String(country || '').trim().toLowerCase().replace(/[^a-z]/g, '');
  if (/^[a-z]{2}$/.test(cc)) {
    user += `-region-${cc}`;
    const st = novadaPlace(state);
    if (st) user += `-st-${st}`;
    const ct = novadaPlace(city);
    if (ct) user += `-city-${ct}`;
  }
  const sid = String(session || '').trim().replace(/[^A-Za-z0-9]/g, '');
  if (sid) {
    const m = Number(lifeMin);
    const mins = Number.isInteger(m) && m > 0 ? Math.min(m, NOVADA_MAX_SESSTIME[zone]) : 10;
    user += `-session-${sid}-sessTime-${mins}`;
  }
  return user;
}

const PROXIESSX_TTL_MIN_S = 60;
const PROXIESSX_TTL_MAX_S = 2592000;
const PROXIESSX_POOLS = Object.freeze({ mobile: 'mbl', residential: 'peer' });
const PROXIESSX_MOBILE_COUNTRIES = Object.freeze(['US', 'GB', 'FR', 'NL', 'PL', 'GE']);
const PROXIESSX_MAX_SESSIONS = 250;
function proxiesSxSid(prefix, index) {
  let core = String(prefix || '').toLowerCase().replace(/[^a-z0-9_]/g, '');
  if (index != null) core = `${core}_${index}`;
  if (core.length >= 8) return core.slice(0, 64);
  return `sg_${core.padStart(5, '0')}`.slice(0, 64);
}
function proxiesSxUsername(login, { poolType, country, sid, state, city, ttlSeconds } = {}) {
  const acct = String(login || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
  const pool = PROXIESSX_POOLS[String(poolType || '').toLowerCase()] || PROXIESSX_POOLS.mobile;
  const cc = String(country || '').trim().toLowerCase().replace(/[^a-z]/g, '');
  if (!acct || !/^[a-z]{2}$/.test(cc)) return '';
  let user = `${acct}-${pool}-${cc}`;
  if (pool === PROXIESSX_POOLS.residential) {
    user += '-iptype-residential';
    const st = String(state || '').trim().toLowerCase();
    if (/^[a-z]{2}$/.test(st)) user += `-state-${st}`;
    const ct = String(city || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 64);
    if (ct) user += `-city-${ct}`;
  }
  const s = String(sid || '').toLowerCase().replace(/[^a-z0-9_]/g, '');
  const ttl = Number(ttlSeconds);
  const ttlTag = s && Number.isInteger(ttl) && ttl > 0 ? `-ttl-${Math.min(PROXIESSX_TTL_MAX_S, Math.max(PROXIESSX_TTL_MIN_S, ttl))}` : '';
  user += s ? `-sid-${s}${ttlTag}-rot-sticky` : '-rot-ondemand';
  return `${user}-failover-strict`;
}

const DATABAY_ZONES = Object.freeze(['residential', 'residential_FLEX', 'mobile', 'datacenter']);
const DATABAY_MAX_SESSION = Object.freeze({ residential: 120, residential_FLEX: 30, mobile: 120, datacenter: 120 });
function databayZone(value) {
  const v = String(value || '').trim().toLowerCase();
  return DATABAY_ZONES.find((z) => z.toLowerCase() === v) || 'residential';
}
function databayGeoValue(v) {
  const plain = String(v || '').replace(/%2D/gi, '-').replace(/%20/g, ' ').replace(/_+/g, ' ')
    .replace(/[^\p{L}\p{N} .'-]/gu, '').replace(/\s*-\s*/g, '-').replace(/-+/g, '-').replace(/\s+/g, ' ')
    .trim().replace(/^-+|-+$/g, '').slice(0, 60);
  return plain.replace(/-/g, '%2D').replace(/ /g, '%20');
}
function databayUsername(base, { zone, country, state, city, session, lengthMin } = {}) {
  const user = String(base || '').trim().replace(/-zone-.*$/i, '');
  if (!user) return '';
  const z = databayZone(zone);
  let u = `${user}-zone-${z}`;
  const cc = String(country || '').trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (/^[A-Z]{2}$/.test(cc)) {
    const ct = z === 'residential' ? databayGeoValue(city) : '';
    const st = z === 'residential' ? databayGeoValue(state) : '';
    if (ct) u += `-cityName-${ct}`;
    else if (st) u += `-stateName-${st}`;
    else u += `-countryCode-${cc}`;
  }
  const sid = String(session || '').trim().replace(/[^A-Za-z0-9]/g, '').slice(0, 32);
  if (sid) {
    const len = Math.min(DATABAY_MAX_SESSION[z], Math.max(1, Number.parseInt(String(lengthMin), 10) || 30));
    u += `-sessionId-${sid}-sessionLength-${len}`;
  }
  return u;
}

const PROXYHAT_FILTERS = Object.freeze(['filter-medium', 'filter-high', 'filter-high-speed-fast', 'filter-medium-speed-fast']);
function proxyHatCode(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase().replace(/\s+/g, '_');
  if (!s || s.includes('-')) return '';
  return s.replace(/[^a-z0-9_.]/g, '');
}
function proxyHatTtl(minutes) {
  const m = Number.parseInt(String(minutes), 10);
  if (!Number.isFinite(m) || m <= 0) return '';
  const c = Math.min(1440, Math.max(1, m));
  return c % 60 === 0 ? `${c / 60}h` : c > 60 ? `${Math.floor(c / 60)}h${c % 60}m` : `${c}m`;
}
function proxyHatUsername(base, { country, region, city, mobile, sid, lifeMin, filter, ipv4 } = {}) {
  const user = String(base || '').trim();
  if (!user) return '';
  const cc = String(country || '').trim().toLowerCase().replace(/[^a-z]/g, '');
  let u = `${user}-country-${/^[a-z]{2}$/.test(cc) ? cc : 'any'}`;
  const rg = proxyHatCode(region);
  if (rg) {
    u += `-region-${rg}`;
    const ct = proxyHatCode(city);
    if (ct) u += `-city-${ct}`;
  }
  if (mobile) u += '-type-mobile';
  if (ipv4 === true) u += '-ipv4-true';
  const sd = String(sid || '').trim().toLowerCase().replace(/[^0-9a-f]/g, '').slice(0, 32);
  if (sd.length >= 8) {
    u += `-sid-${sd}`;
    const t = proxyHatTtl(lifeMin);
    if (t) u += `-ttl-${t}`;
  }
  const fl = PROXYHAT_FILTERS.find((f) => f === `filter-${String(filter || '').trim().toLowerCase()}`);
  if (fl) u += `-${fl}`;
  return u;
}

function scraperApiUsername({ country, premium, session } = {}) {
  let u = 'scraperapi';
  const cc = String(country || '').trim().toLowerCase().replace(/[^a-z]/g, '');
  if (/^[a-z]{2}$/.test(cc)) u += `.country_code=${cc}`;
  if (premium === true) u += '.premium=true';
  const sn = Number.parseInt(String(session == null ? '' : session), 10);
  if (Number.isFinite(sn) && sn >= 0 && premium !== true) u += `.session_number=${sn}`;
  return u;
}

function ipfoxyTtl(min) {
  const m = Number.parseInt(String(min), 10);
  if (!Number.isInteger(m) || m <= 0) return 0;
  return m > 30 ? 60 : 30;
}
function ipfoxyGeo(v) { return String(v || '').trim().replace(/[^\p{L}\p{N}]+/gu, ''); }
function ipfoxyUsername(account, { country, state, city, session, ttlMin } = {}) {
  let user = String(account || '').trim();
  if (!user) return '';
  user = user.replace(/-(cc|st|city|sessid|ttl)-.*$/i, '');
  if (!/^customer-/i.test(user)) user = `customer-${user}`;
  const cc = String(country || '').trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (/^[A-Z]{2}$/.test(cc)) {
    user += `-cc-${cc}`;
    const st = ipfoxyGeo(state);
    const ct = ipfoxyGeo(city);
    if (st) user += `-st-${st}`;
    if (ct) user += `-city-${ct}`;
  }
  const sid = String(session || '').trim().replace(/[^A-Za-z0-9_]/g, '').slice(0, 40);
  if (sid) {
    user += `-sessid-${sid}`;
    const ttl = ipfoxyTtl(ttlMin);
    if (ttl) user += `-ttl-${ttl}`;
  }
  return user;
}

function ipBurgerBaseUser(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/^customer-([A-Za-z0-9]+)/i);
  if (m) return `customer-${m[1]}`;
  const id = s.replace(/[^A-Za-z0-9]/g, '');
  return id ? `customer-${id}` : '';
}
function ipBurgerPlace(v) {
  return String(v || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}
const IPBURGER_MAX_SESSTIME = 30;
function ipBurgerUsername(base, { country, state, city, session, sesstimeMin } = {}) {
  const user = ipBurgerBaseUser(base);
  if (!user) return '';
  const parts = [user];
  const cc = String(country || '').trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (/^[A-Z]{2}$/.test(cc)) {
    const ct = ipBurgerPlace(city);
    const st = ipBurgerPlace(state);
    if (ct) parts.push('city', ct);
    else if (st) parts.push('state', st);
    else parts.push('cc', cc);
  }
  const sid = String(session || '').trim().replace(/[^A-Za-z0-9]/g, '').slice(0, 32);
  if (sid) {
    const mins = Math.min(IPBURGER_MAX_SESSTIME, Math.max(1, Number.parseInt(String(sesstimeMin), 10) || IPBURGER_MAX_SESSTIME));
    parts.push('sessid', sid, 'sesstime', String(mins));
  }
  return parts.join('-');
}

const TWOEXTRACT_COUNTRIES = new Set('af ax al dz as ad ao ai aq ag ar am aw au at az bh bd bb by be bz bj bm bt bo ba bw bv br io vg bn bg bf bi kh cm ca cv bq ky cf td cl cn cx cc co km ck cr ci hr cu cw cy cz cd dk dj dm do ec eg sv en gq er ee sz et fk fo fj fi fr gf pf tf ga ge de gh gi gr gl gd gp gu gt gg gn gw gy ht hm hn hk hu is in id ir iq ie im il it jm jp je jo kz ke ki xk kw kg la lv lb ls lr ly li lt lu mo mg mw my mv ml mt mh mq mr mu yt mx fm md mc mn me ms ma mz mm na nr np nl nc nz ni ne ng nu nf kp mk mp no om pk pw ps pa pg py pe ph pn pl pt pr qa cg re ro ru rw bl kn lc mf pm vc ws sm st sa sn rs sc sl sg sx sk si sb so za gs kr ss es lk sd sr sj se ch sy tj tw tz th bs gm tl tg tk to tt tn tr tm tc tv vi ug ua ae gb us uy uz vu va ve vn wf eh ye zm zw'.split(' '));
function twoExtractBaseUser(raw) {
  const m = /^2xt-customer-[A-Za-z0-9]+-proxy-[A-Za-z0-9_]+/.exec(String(raw || '').trim());
  return m ? m[0] : '';
}
function twoExtractCountry(country) {
  const cc = String(country || '').trim().toLowerCase();
  return TWOEXTRACT_COUNTRIES.has(cc) ? cc : '';
}
function twoExtractPlace(v) {
  return String(v || '').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}
// The app throws on bad input; the page checks the same things first (see check() on the spec) and the
// builder here keeps the app's output for good input.
function twoExtractUsername(base, { country, state, city, session, timeMin } = {}) {
  const user = twoExtractBaseUser(base);
  const parts = [user];
  const rawCc = String(country || '').trim();
  const st = twoExtractPlace(state);
  const ct = twoExtractPlace(city);
  if (rawCc) {
    const cc = twoExtractCountry(rawCc);
    parts.push('country', cc);
    if (st) parts.push('state', st);
    if (ct) parts.push('city', ct);
  }
  const sid = String(session || '').trim().replace(/[^A-Za-z0-9]/g, '');
  const rawTime = String(timeMin == null ? '' : timeMin).trim();
  if (sid) {
    parts.push('session', sid);
    if (rawTime) parts.push('time', rawTime);
  }
  return parts.join('-');
}

const GONZOPROXY_TTL = '72h';
const GONZOPROXY_MAX_TTL_MIN = 7 * 24 * 60;
function gonzoProxyTtl(minutes) {
  const raw = String(minutes == null ? '' : minutes).trim();
  if (!raw) return GONZOPROXY_TTL;
  const m = Number(raw);
  return m % 60 === 0 ? `${m / 60}h` : `${m}m`;
}
function gonzoProxyBaseLogin(raw) {
  const s = String(raw || '').trim();
  const base = s.split(/_c_/)[0];
  return /^[A-Za-z0-9]+$/.test(base) ? base : '';
}
function gonzoProxyCity(v) {
  return String(v || '').trim().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('-');
}
function gonzoProxyUsername(login, { country, state, city, session, ttlMin } = {}) {
  const base = gonzoProxyBaseLogin(login);
  const cc = String(country || '').trim().toUpperCase();
  const parts = [base, 'c', cc];
  const sd = String(state || '').trim();
  if (sd) parts.push('sd', sd);
  const ct = gonzoProxyCity(city);
  if (ct) parts.push('city', ct);
  const sid = String(session || '').trim().replace(/[^A-Za-z0-9]/g, '');
  if (sid) parts.push('s', sid, 'ttl', gonzoProxyTtl(String(ttlMin == null ? '' : ttlMin).trim()));
  return parts.join('_');
}

const SIMPLYPROXIES_NETWORKS = Object.freeze(['ee', 'o2', 'vodafone', 'three']);
function simplyProxiesUsername(base, { network, session, minutes } = {}) {
  const user = String(base || '').trim().replace(/-session-.*$/i, '').replace(/-(ee|o2|vodafone|three)$/i, '');
  const parts = [user];
  const net = String(network || '').trim().toLowerCase();
  if (net && net !== 'any' && net !== 'residential') parts.push(net);
  const sid = String(session || '').trim().replace(/[^A-Za-z0-9]/g, '');
  const rawMin = String(minutes == null ? '' : minutes).trim();
  if (sid) {
    parts.push('session', sid);
    if (rawMin) parts.push(String(Number(rawMin)));
  }
  return parts.join('-');
}

const MASSIVE_MAX_TTL = 1440;
function massiveBaseUser(raw) {
  const s = String(raw || '').trim();
  const m = /-(country|session|type|subaccount)-/i.exec(s);
  return (m ? s.slice(0, m.index) : s).trim();
}
function massiveCity(v) {
  return encodeURIComponent(String(v || '').trim()).replace(/-/g, '%2D');
}
function massiveUsername(base, { type, country, subdivision, city, zip, asn, session, ttlMin } = {}) {
  const parts = [base];
  const cc = String(country || '').trim().toUpperCase();
  if (cc) {
    parts.push('country', cc);
    const sub = String(subdivision || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (sub) parts.push('subdivision', sub);
    const z = String(zip || '').trim().replace(/\s+/g, '');
    const ct = String(city || '').trim();
    if (z) parts.push('zipcode', encodeURIComponent(z).replace(/-/g, '%2D'));
    else if (ct) parts.push('city', massiveCity(ct));
    const a = String(asn || '').trim().replace(/^AS/i, '');
    if (/^\d{1,10}$/.test(a)) parts.push('asn', a);
  }
  if (type) parts.push('type', type);
  const sid = String(session || '').trim();
  if (sid) {
    parts.push('session', sid);
    const t = Number.parseInt(String(ttlMin == null ? '' : ttlMin), 10);
    if (Number.isFinite(t) && t > 0) parts.push('sessionttl', String(Math.min(MASSIVE_MAX_TTL, t)));
  }
  return parts.join('-');
}

function weProxyBaseUser(raw) {
  const s = String(raw == null ? '' : raw).trim();
  const at = s.toLowerCase().indexOf('-package-');
  return at >= 0 ? s.slice(0, at) : s;
}
function weProxyUsername(base, { country, city } = {}) {
  let user = `${weProxyBaseUser(base)}-package-residential`;
  const cc = String(country || '').trim().toLowerCase();
  if (/^[a-z]{2}$/.test(cc)) user += `-country-${cc}`;
  const town = String(city || '').trim().toLowerCase().replace(/[\s\-:@/]+/g, '');
  if (town) user += `-city-${town}`;
  return user;
}

const PACKETSTREAM_COUNTRIES = Object.freeze({
  US: 'UnitedStates', CA: 'Canada', AF: 'Afghanistan', AL: 'Albania', DZ: 'Algeria',
  AR: 'Argentina', AM: 'Armenia', AW: 'Aruba', AU: 'Australia', AT: 'Austria', AZ: 'Azerbaijan',
  BS: 'Bahamas', BH: 'Bahrain', BD: 'Bangladesh', BY: 'Belarus', BE: 'Belgium',
  BA: 'BosniaandHerzegovina', BR: 'Brazil', VG: 'BritishVirginIslands', BN: 'Brunei',
  BG: 'Bulgaria', KH: 'Cambodia', CM: 'Cameroon', CL: 'Chile', CN: 'China', CO: 'Colombia',
  CR: 'CostaRica', HR: 'Croatia', CU: 'Cuba', CY: 'Cyprus', CZ: 'Czechia', DK: 'Denmark',
  DO: 'DominicanRepublic', EC: 'Ecuador', EG: 'Egypt', SV: 'ElSalvador', EE: 'Estonia',
  ET: 'Ethiopia', FI: 'Finland', FR: 'France', GE: 'Georgia', DE: 'Germany', GH: 'Ghana',
  GR: 'Greece', GT: 'Guatemala', GY: 'Guyana', JO: 'HashemiteKingdomofJordan', HK: 'HongKong',
  HU: 'Hungary', IN: 'India', ID: 'Indonesia', IR: 'Iran', IQ: 'Iraq', IE: 'Ireland', IL: 'Israel',
  IT: 'Italy', JM: 'Jamaica', JP: 'Japan', KZ: 'Kazakhstan', KE: 'Kenya', KW: 'Kuwait',
  LV: 'Latvia', LI: 'Liechtenstein', LU: 'Luxembourg', MK: 'Macedonia', MG: 'Madagascar',
  MY: 'Malaysia', MU: 'Mauritius', MX: 'Mexico', MN: 'Mongolia', ME: 'Montenegro', MA: 'Morocco',
  MZ: 'Mozambique', MM: 'Myanmar', NP: 'Nepal', NL: 'Netherlands', NZ: 'NewZealand', NG: 'Nigeria',
  NO: 'Norway', OM: 'Oman', PK: 'Pakistan', PS: 'Palestine', PA: 'Panama', PG: 'PapuaNewGuinea',
  PY: 'Paraguay', PE: 'Peru', PH: 'Philippines', PL: 'Poland', PT: 'Portugal', PR: 'PuertoRico',
  QA: 'Qatar', LT: 'RepublicofLithuania', MD: 'RepublicofMoldova', RO: 'Romania', RU: 'Russia',
  SA: 'SaudiArabia', SN: 'Senegal', RS: 'Serbia', SC: 'Seychelles', SG: 'Singapore',
  SK: 'Slovakia', SI: 'Slovenia', SO: 'Somalia', ZA: 'SouthAfrica', KR: 'SouthKorea', ES: 'Spain',
  LK: 'SriLanka', SD: 'Sudan', SR: 'Suriname', SE: 'Sweden', CH: 'Switzerland', SY: 'Syria',
  TW: 'Taiwan', TJ: 'Tajikistan', TH: 'Thailand', TT: 'TrinidadandTobago', TN: 'Tunisia',
  TR: 'Turkey', UG: 'Uganda', UA: 'Ukraine', AE: 'UnitedArabEmirates', GB: 'UnitedKingdom',
  UZ: 'Uzbekistan', VE: 'Venezuela', VN: 'Vietnam', ZM: 'Zambia'
});
function packetStreamCountry(country) {
  const cc = String(country || '').trim().toUpperCase().replace(/[^A-Z]/g, '');
  return PACKETSTREAM_COUNTRIES[cc] || '';
}
function packetStreamPassword(base, { country, session } = {}) {
  let pw = base != null ? String(base) : '';
  const name = packetStreamCountry(country);
  if (name) pw += `_country-${name}`;
  const sid = String(session || '').trim().replace(/[^A-Za-z0-9]/g, '');
  if (sid) pw += `_session-${sid}`;
  return pw;
}

const FROXY_TYPE_WORDS = Object.freeze({ wifi: 'residential', mobile: 'mobile', shared: 'datacenter', fast: 'fast' });
function froxyField(v) {
  return String(v || '').trim().toLowerCase().replace(/\s+/g, '+').replace(/[^a-z0-9+]/g, '');
}
function froxyBasePassword(pasted) {
  return String(pasted == null ? '' : pasted).split(';')[0].trim();
}
function froxyPassword(base, { country, region, city } = {}) {
  const cc = String(country || '').trim().toLowerCase().replace(/[^a-z]/g, '');
  const head = froxyBasePassword(base);
  return [head, /^[a-z]{2}$/.test(cc) ? cc : '', froxyField(region), froxyField(city), ''].join(';');
}

// ---- the form ----

const clamp = (value, def, max) => {
  const n = Number.parseInt(String(value), 10);
  if (!Number.isFinite(n) || n < 1) return def;
  return Math.min(n, max);
};
const text = (v) => String(v == null ? '' : v).trim();
const lifeNum = (v) => {
  const n = Number.parseInt(String(v == null ? '' : v), 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

const POOL = {
  residential: { id: 'residential', label: 'residential' },
  mobile: { id: 'mobile', label: 'mobile' },
  datacenter: { id: 'datacenter', label: 'datacenter' },
  isp: { id: 'isp', label: 'isp' }
};

// Shared geography checks, as the app's gatewayGeo() makes them (ipcHandlers.js).
function gatewayGeoErrors(f, { stateNeedsUs = true } = {}) {
  const e = [];
  if (f.city && !f.cc) e.push('cityNeedsCountry');
  if (f.state && !f.city && stateNeedsUs && f.cc !== 'US') e.push('stateUsOnly');
  if (f.state && !f.city && f.cc && f.cc !== 'US' && !stateNeedsUs) e.push('stateUsOnly');
  return e;
}

export const PROVIDERS = [
  // Oxylabs residential. pr.oxylabs.io:7777 serves HTTP and SOCKS5. fetchOxylabsPool in ipcHandlers.js.
  {
    id: 'oxylabs', name: 'Oxylabs', partner: 'oxylabs', docs: null,
    example: { base: 'USERNAME', password: 'PASSWORD' },
    protocols: ['http', 'socks5'], gateway: () => ({ host: 'pr.oxylabs.io', port: 7777 }),
    ttl: { max: OXYLABS_MAX_SESSTIME }, geo: { state: true, city: true },
    sid: { style: 'alnum', len: 10, named: false },
    notes: [{ k: 'sameGateway' }, { k: 'prefixAdded', v: { prefix: 'customer-' } }, { k: 'geoOxylabs' }, { k: 'maxTtl', v: { n: OXYLABS_MAX_SESSTIME } }],
    check: (f) => {
      const e = [];
      if (!oxylabsBaseUser(f.base)) e.push('baseRequired');
      return e.concat(gatewayGeoErrors(f, { stateNeedsUs: false }));
    },
    build: (f, sid) => ({
      username: oxylabsUsername(oxylabsBaseUser(f.base), { country: f.cc, state: f.state, city: f.city, session: sid, minutes: f.ttl }),
      password: f.password
    })
  },
  // Decodo, formerly Smartproxy. gate.decodo.com:7000 serves HTTP and SOCKS5. fetchSmartproxyPool.
  {
    id: 'decodo', name: 'Decodo', partner: 'decodo', docs: null,
    example: { base: 'USERNAME', password: 'PASSWORD' },
    protocols: ['http', 'socks5'], gateway: () => ({ host: 'gate.decodo.com', port: 7000 }),
    ttl: { max: DECODO_MAX_DURATION }, geo: { state: true, city: true },
    sid: { style: 'alnum', len: 10, named: false },
    notes: [{ k: 'sameGateway' }, { k: 'prefixAdded', v: { prefix: 'user-' } }, { k: 'geoDecodo' }, { k: 'maxTtl', v: { n: DECODO_MAX_DURATION } }],
    check: (f) => {
      const e = [];
      if (!decodoBaseUser(f.base)) e.push('baseRequired');
      return e.concat(gatewayGeoErrors(f));
    },
    build: (f, sid) => ({
      username: decodoUsername(decodoBaseUser(f.base), { country: f.cc, state: f.state, city: f.city, session: sid, minutes: f.ttl }),
      password: f.password
    })
  },
  // Bright Data zone login, brd.superproxy.io:44445 (HTTP). fetchBrightDataPool, sticky and rotating modes.
  {
    id: 'bright-data', name: 'Bright Data', partner: 'bright-data', docs: null,
    example: { base: 'brd-customer-hl_12345678-zone-residential_proxy1', password: 'PASSWORD' },
    baseHint: 'brd-customer-<id>-zone-<name>',
    protocols: ['http'], gateway: () => ({ host: 'brd.superproxy.io', port: 44445 }),
    ttl: null, geo: { state: true, city: true },
    sid: { style: 'alnum', len: 10, named: false },
    notes: [{ k: 'brightData' }, { k: 'noSessionTime' }],
    check: (f) => {
      const e = [];
      if (!brightDataZoneUser(f.base)) e.push('baseFormat');
      e.push(...gatewayGeoErrors(f));
      if (f.state && !f.city && !brightDataState(f.state)) e.push('usStateCode');
      return e;
    },
    build: (f, sid) => {
      const z = brightDataZoneUser(f.base);
      return { username: brightDataUsername(z ? z.base : '', { country: f.cc, state: f.state, city: f.city, session: sid }), password: f.password };
    }
  },
  // Apify residential, proxy.apify.com:8000 (HTTP). The password is the Apify proxy password; the username is built whole.
  {
    id: 'apify', name: 'Apify', partner: 'apify', docs: null, noBase: true,
    example: { base: '', password: 'PROXY_PASSWORD' },
    protocols: ['http'], gateway: () => ({ host: 'proxy.apify.com', port: 8000 }),
    ttl: null, geo: { state: true, city: false },
    sid: { style: 'alnum', len: 8, named: false },
    notes: [{ k: 'apify' }, { k: 'noSessionTime' }],
    check: (f) => {
      const e = [];
      if (f.state && f.cc !== 'US') e.push('stateUsOnly');
      if (f.state && !/^[A-Za-z]{2}$/.test(f.state)) e.push('usStateCode');
      return e;
    },
    build: (f, sid) => ({ username: apifyUsername({ country: f.cc, state: f.state, session: sid }), password: f.password })
  },
  // NodeMaven, gate.nodemaven.com (8080 HTTP, 1080 SOCKS5). fetchNodeMavenPool: filter medium and IPv4 on, as the app sets them.
  {
    id: 'nodemaven', name: 'NodeMaven', partner: 'nodemaven', docs: null,
    example: { base: 'USERNAME', password: 'PASSWORD' },
    pools: [POOL.residential, POOL.mobile],
    protocols: ['http', 'socks5'], gateway: (f) => ({ host: 'gate.nodemaven.com', port: f.protocol === 'socks5' ? 1080 : 8080 }),
    ttl: { max: null }, geo: { state: true, city: true },
    sid: { style: 'hex', len: 12, named: 'i0' },
    extras: [{ id: 'filter', type: 'select', options: ['', 'low', 'medium', 'high'], def: 'medium' }, { id: 'ipv4', type: 'check', def: true }],
    notes: [{ k: 'nodemavenHyphen' }, { k: 'cityNeedsRegion' }, { k: 'nodemavenDefaults' }],
    check: (f) => {
      const e = [];
      if (!f.base) e.push('baseRequired');
      return e;
    },
    build: (f, sid) => ({
      username: nodeMavenUsername(f.base, {
        country: f.cc, region: f.state, city: f.city, type: f.pool === 'mobile' ? 'mobile' : 'residential', sid,
        ttl: sid ? nodeMavenTtl(nodeMavenTtlFromMinutes(f.ttl)) : '', filter: f.extras.filter, ipv4: f.extras.ipv4 === true
      }),
      password: f.password
    })
  },
  // CatProxies: Standard Residential and Rotating Mobile carry the targeting on the username, Premium Residential on the password.
  {
    id: 'catproxies', name: 'CatProxies', partner: 'catproxies', docs: 'https://catproxies.com/docs/api',
    example: { base: 'USERNAME', password: 'PASSWORD' },
    pools: [{ id: 'residential', label: 'residential' }, { id: 'residential_premium', label: 'premiumResidential' }, { id: 'mobile', label: 'mobile' }],
    protocols: (f) => (f.pool === 'mobile' ? ['http'] : ['http', 'socks5']),
    extras: [{ id: 'region', type: 'select', options: ['us', 'eu', 'asia'], def: 'us' }],
    gateway: (f) => {
      const r = f.extras.region || 'us';
      const socks = f.protocol === 'socks5';
      if (f.pool === 'residential_premium') {
        return { host: `${r}.premium.catproxies.com`, port: ({ us: socks ? 6014 : 6011, eu: socks ? 6015 : 6012, asia: socks ? 6016 : 6013 })[r] };
      }
      if (f.pool === 'mobile') return { host: `mobile-${r}.catproxies.com`, port: 5000 };
      const host = { us: 'resi-us.catproxies.com', eu: 'resi-fr.catproxies.com', asia: 'resi-sg.catproxies.com' }[r];
      return { host, port: f.sticky ? (socks ? 12000 : 10000) : (socks ? 11000 : 9000) };
    },
    ttl: { max: null, def: 30 }, geo: { state: true, city: true },
    sid: { style: 'mint', named: 'i1' },
    notes: [{ k: 'catproxiesPorts' }, { k: 'catproxiesMobile', v: { list: CATPROXIES_MOBILE_TTLS.join(', ') } }, { k: 'catproxiesPremium' }],
    check: (f) => {
      const e = [];
      if (!f.base) e.push('baseRequired');
      if (f.pool === 'residential_premium') {
        if (f.state && f.city) e.push('stateOrCity');
        if (f.state && f.cc !== 'US') e.push('stateUsOnly');
      }
      return e;
    },
    build: (f, sid) => {
      const stickyMin = lifeNum(f.ttl) || 30;
      if (f.pool === 'mobile') {
        return { username: catProxiesMobileUsername(f.base, { country: f.cc, region: f.state, city: f.city, session: sid, ttlMin: stickyMin }), password: f.password };
      }
      if (f.pool === 'residential_premium') {
        return { username: f.base, password: catProxiesPremiumPassword(f.password, { country: f.cc, state: f.state, city: f.city, session: sid, lifetimeMin: stickyMin }) };
      }
      return { username: catProxiesResiUsername(f.base, { country: f.cc, state: f.state, city: f.city, session: sid, lifetimeMin: stickyMin }), password: f.password };
    }
  },
  // Proxidize Per GB access point, pg.proxi.es (20000 HTTP, 20002 SOCKS5). The base is the access point's username.
  {
    id: 'proxidize', name: 'Proxidize', partner: 'proxidize', docs: 'https://help.proxidize.com',
    example: { base: 'ACCESS_POINT_USERNAME', password: 'PASSWORD' },
    pools: [POOL.mobile, POOL.residential],
    protocols: ['http', 'socks5'], gateway: (f) => ({ host: 'pg.proxi.es', port: f.protocol === 'socks5' ? 20002 : 20000 }),
    ttl: null, geo: { state: true, city: true },
    sid: { style: 'hex', len: 10, named: 'i0' },
    notes: [{ k: 'proxidizePerGb' }, { k: 'noSessionTime' }],
    check: (f) => {
      const e = [];
      if (!f.base) e.push('baseRequired');
      if (f.pool !== 'residential' && f.cc && f.cc !== 'US') e.push('mobileUsOnly');
      if ((f.state || f.city) && !f.cc) e.push('stateNeedsCountry');
      return e;
    },
    build: (f, sid) => ({
      username: proxidizePerGbUsername(f.base, { session: sid, country: f.cc, state: f.state, city: f.city, residential: f.pool === 'residential' }),
      password: f.password
    })
  },
  // Live Proxies B2B residential. A country is required; sticky ids are digits and each row uses its own b2b-s<N> server.
  {
    id: 'live-proxies', name: 'Live Proxies', partner: 'live-proxies', docs: null,
    example: { base: 'LV00000', password: 'PASSWORD' },
    protocols: ['http', 'socks5'],
    gateway: (f) => (f.protocol === 'socks5' ? { host: 'socks.liveproxies.io', port: 1080 } : { host: 'b2b.liveproxies.io', port: 7383 }),
    rowHost: (f, i) => (f.protocol === 'socks5' ? 'socks.liveproxies.io' : liveProxiesStickyHost(i + 1)),
    ttl: null, geo: { state: false, city: false },
    sid: { style: 'digits', named: 'digits' },
    notes: [{ k: 'liveProxies', v: { n: LIVEPROXIES_STICKY_SERVERS, m: LIVEPROXIES_SID_MAX } }, { k: 'noSessionTime' }],
    check: (f) => {
      const e = [];
      if (!liveProxiesBaseUser(f.base)) e.push('baseFormat');
      if (!f.cc) e.push('countryRequired');
      if (f.sticky && f.named) {
        if (!/^\d+$/.test(f.named)) e.push('digitsOnly');
        else if (f.named.length > LIVEPROXIES_SID_MAX || (f.count > 1 && `${f.named}${f.count}`.length > LIVEPROXIES_SID_MAX)) e.push('liveTooLong');
      }
      return e;
    },
    build: (f, sid) => ({ username: liveProxiesUsername(f.base, { country: f.cc, sid }), password: f.password })
  },
  // RapidProxy residential sub-account, us.rapidproxy.io:5001 (HTTP and SOCKS5 on one port).
  {
    id: 'rapidproxy', name: 'RapidProxy', partner: 'rapidproxy', docs: null,
    example: { base: 'SUBACCOUNT', password: 'PASSWORD' },
    protocols: ['http', 'socks5'], gateway: () => ({ host: 'us.rapidproxy.io', port: 5001 }),
    ttl: { max: RAPIDPROXY_MAX_STIME }, geo: { state: true, city: true },
    sid: { style: 'mint', named: 'i1', unique: 'rapid' },
    notes: [{ k: 'sameGateway' }, { k: 'rapidGeo' }, { k: 'maxTtl', v: { n: RAPIDPROXY_MAX_STIME } }],
    check: (f) => {
      const e = [];
      if (!f.base || /[\s:@]/.test(f.base)) e.push('baseRequired');
      if (f.city && !f.state) e.push('cityNeedsState');
      if (f.state && !f.cc) e.push('stateNeedsCountry');
      return e;
    },
    build: (f, sid) => ({ username: rapidProxyUsername(f.base, { country: f.cc, state: f.state, city: f.city, session: sid, lifeMin: Number(f.ttl) }), password: f.password })
  },
  // NOVADA, super.novada.pro:7777 (HTTP). Pool: residential, rotating ISP, mobile.
  {
    id: 'novada', name: 'NOVADA', partner: 'novada', docs: null,
    example: { base: 'PROXY_USER', password: 'PASSWORD' },
    pools: [POOL.residential, { id: 'isp', label: 'rotatingIsp' }, POOL.mobile],
    protocols: ['http'], gateway: () => ({ host: 'super.novada.pro', port: 7777 }),
    ttl: { max: null, def: 10 }, geo: { state: true, city: true },
    sid: { style: 'mint', named: 'i1' },
    notes: [{ k: 'novada' }],
    check: (f) => {
      const e = [];
      if (!f.base || /[\s:@]/.test(f.base) || /-zone-/i.test(f.base)) e.push('baseRequired');
      return e;
    },
    build: (f, sid) => ({ username: novadaUsername(f.base, { poolType: f.pool, country: f.cc, state: f.state, city: f.city, session: sid, lifeMin: Number(f.ttl) }), password: f.password })
  },
  // Proxies.sx gateway, gw.proxies.sx (7000 HTTP, 7001 SOCKS5). A country is required.
  {
    id: 'proxies-sx', name: 'Proxies.sx', partner: 'proxies-sx', docs: 'https://agents.proxies.sx/pool/skill.md',
    example: { base: 'psx_ACCOUNT', password: 'PASSWORD' },
    pools: [POOL.mobile, POOL.residential],
    protocols: ['http', 'socks5'], gateway: (f) => ({ host: 'gw.proxies.sx', port: f.protocol === 'socks5' ? 7001 : 7000 }),
    ttl: { max: 43200, def: 1440 }, geo: { state: true, city: true },
    sid: { style: 'mint', named: 'i1', max: PROXIESSX_MAX_SESSIONS, transform: 'proxiessx' },
    notes: [{ k: 'proxiesSx', v: { list: PROXIESSX_MOBILE_COUNTRIES.join(', '), n: PROXIESSX_MAX_SESSIONS } }],
    check: (f) => {
      const e = [];
      if (!/^psx_[a-z0-9]+$/i.test(f.base)) e.push('baseFormat');
      if (!f.cc) e.push('countryRequired');
      if (f.pool === 'mobile') {
        if (f.cc && !PROXIESSX_MOBILE_COUNTRIES.includes(f.cc)) e.push('mobileCountries');
        if (f.state || f.city) e.push('poolNoGeo');
      }
      if (f.state && !/^[A-Za-z]{2}$/.test(f.state)) e.push('usStateCode');
      return e;
    },
    build: (f, sid) => {
      const life = lifeNum(f.ttl);
      return {
        username: proxiesSxUsername(f.base, { poolType: f.pool, country: f.cc, state: f.state, city: f.city, sid: sid ? proxiesSxSid(sid) : '', ttlSeconds: (life > 0 ? life : 1440) * 60 }),
        password: f.password
      };
    }
  },
  // Databay, gw.databay.co:8888 (HTTP and SOCKS5). Zone is the pool.
  {
    id: 'databay', name: 'Databay', partner: 'databay', docs: 'https://docs.databay.com',
    example: { base: 'PROXY_USER', password: 'PASSWORD' },
    pools: [POOL.residential, { id: 'residential_FLEX', label: 'residentialFlex' }, POOL.mobile, POOL.datacenter],
    protocols: ['http', 'socks5'], gateway: () => ({ host: 'gw.databay.co', port: 8888 }),
    ttl: { max: 120, def: 30 }, geo: { state: true, city: true },
    sid: { style: 'mint', named: 'i1' },
    notes: [{ k: 'sameGateway' }, { k: 'databay' }],
    check: (f) => {
      const e = [];
      if (!f.base || /@/.test(f.base)) e.push('baseRequired');
      if (f.pool !== 'residential' && (f.state || f.city)) e.push('poolNoGeo');
      return e;
    },
    build: (f, sid) => ({ username: databayUsername(f.base, { zone: f.pool, country: f.cc, state: f.state, city: f.city, session: sid, lengthMin: f.ttl }), password: f.password })
  },
  // ProxyHat, gate.proxyhat.com (8080 HTTP, 1080 SOCKS5); docs.proxyhat.com/connecting.
  {
    id: 'proxyhat', name: 'ProxyHat', partner: 'proxyhat', docs: 'https://docs.proxyhat.com/connecting',
    example: { base: 'ph-8f2a1c', password: 'PASSWORD' },
    pools: [POOL.residential, POOL.mobile],
    protocols: ['http', 'socks5'], gateway: (f) => ({ host: 'gate.proxyhat.com', port: f.protocol === 'socks5' ? 1080 : 8080 }),
    ttl: { max: 1440, def: 30 }, geo: { state: true, city: true },
    sid: { style: 'hex', len: 16, named: false },
    extras: [{ id: 'filter', type: 'select', options: ['', 'medium', 'high', 'high-speed-fast', 'medium-speed-fast'], def: 'medium' }],
    notes: [{ k: 'proxyhatSid' }, { k: 'cityNeedsRegion' }],
    check: (f) => {
      const e = [];
      if (!f.base || /@/.test(f.base) || /-country-/i.test(f.base)) e.push('baseRequired');
      if (f.city && !f.state) e.push('cityNeedsRegion');
      return e;
    },
    build: (f, sid) => ({
      username: proxyHatUsername(f.base, { country: f.cc, region: f.state, city: f.city, mobile: f.pool === 'mobile', sid, lifeMin: lifeNum(f.ttl) || 30, filter: f.extras.filter }),
      password: f.password
    })
  },
  // ScraperAPI proxy port, proxy-server.scraperapi.com:8001 (HTTP only). The username is built whole; the password is the API key.
  {
    id: 'scraperapi', name: 'ScraperAPI', partner: 'scraperapi', docs: 'https://docs.scraperapi.com/synchronous-apis/proxy-port-method',
    noBase: true, example: { base: '', password: 'API_KEY' },
    pools: [{ id: 'standard', label: 'standard' }, { id: 'premium', label: 'premium' }],
    protocols: ['http'], gateway: () => ({ host: 'proxy-server.scraperapi.com', port: 8001 }),
    ttl: null, geo: { state: false, city: false },
    sid: { style: 'number', named: 'digits' },
    notes: [{ k: 'scraperapiTls' }, { k: 'scraperapiSession' }],
    check: (f) => {
      const e = [];
      if (f.sticky && f.pool === 'premium') e.push('stickyNoPremium');
      if (f.sticky && f.named && !/^\d{1,9}$/.test(f.named)) e.push('digitsOnly');
      return e;
    },
    build: (f, sid) => ({ username: scraperApiUsername({ country: f.cc, premium: f.pool === 'premium', session: sid === '' ? null : sid }), password: f.password })
  },
  // IPFoxy rotating residential, gate-us.ipfoxy.io:58688 (HTTP and SOCKS5). Other routes: gate.ipfoxy.io, gate-sg, gate-de.
  {
    id: 'ipfoxy', name: 'IPFoxy', partner: 'ipfoxy', docs: 'https://www.ipfoxy.com/help/docs/session-time',
    example: { base: 'ACCOUNT', password: 'PASSWORD' },
    protocols: ['http', 'socks5'], gateway: () => ({ host: 'gate-us.ipfoxy.io', port: 58688 }),
    ttl: { max: 60, snap: [30, 60] }, geo: { state: true, city: true },
    sid: { style: 'mint', named: 'i1' },
    notes: [{ k: 'sameGateway' }, { k: 'ipfoxy' }],
    check: (f) => (f.base ? [] : ['baseRequired']),
    build: (f, sid) => ({ username: ipfoxyUsername(f.base, { country: f.cc, state: f.state, city: f.city, session: sid, ttlMin: f.ttl }), password: f.password })
  },
  // IP Burger rotating residential, residential.ipb.cloud:7777 (HTTP only).
  {
    id: 'ip-burger', name: 'IP Burger', partner: 'ip-burger', docs: null,
    example: { base: 'customer-ID', password: 'PASSWORD' },
    protocols: ['http'], gateway: () => ({ host: 'residential.ipb.cloud', port: 7777 }),
    ttl: { max: IPBURGER_MAX_SESSTIME, def: 30 }, geo: { state: true, city: true },
    sid: { style: 'mint', named: 'i1' },
    notes: [{ k: 'ipburger' }, { k: 'maxTtl', v: { n: IPBURGER_MAX_SESSTIME } }],
    check: (f) => (ipBurgerBaseUser(f.base) ? [] : ['baseRequired']),
    build: (f, sid) => ({ username: ipBurgerUsername(f.base, { country: f.cc, state: f.state, city: f.city, session: sid, sesstimeMin: f.ttl }), password: f.password })
  },
  // 2extract, proxy.2extract.net:5555. HTTP, HTTPS or SOCKS5 is set per proxy in its dashboard on the one port.
  {
    id: '2extract', name: '2extract', partner: '2extract', docs: null,
    example: { base: '2xt-customer-12345-proxy-main', password: 'PASSWORD' },
    baseHint: '2xt-customer-<id>-proxy-<name>',
    protocols: ['https', 'http', 'socks5'], gateway: () => ({ host: 'proxy.2extract.net', port: 5555 }),
    ttl: { max: null }, geo: { state: true, city: true },
    sid: { style: 'mint', named: 'i1' },
    notes: [{ k: 'twoextract' }],
    check: (f) => {
      const e = [];
      if (!twoExtractBaseUser(f.base)) e.push('baseFormat');
      if (f.cc && !twoExtractCountry(f.cc)) e.push('countryNotListed');
      if ((f.state || f.city) && !f.cc) e.push('stateNeedsCountry');
      return e;
    },
    build: (f, sid) => ({ username: twoExtractUsername(f.base, { country: f.cc, state: f.state, city: f.city, session: sid, timeMin: sid ? f.ttl : '' }), password: f.password })
  },
  // GonzoProxy, connect.gonzoproxy.app:10000 (HTTP and SOCKS5). A country is required.
  {
    id: 'gonzoproxy', name: 'GonzoProxy', partner: 'gonzoproxy', docs: null,
    example: { base: 'Gonzoj9CiIi', password: 'PASSWORD' },
    protocols: ['http', 'socks5'], gateway: () => ({ host: 'connect.gonzoproxy.app', port: 10000 }),
    ttl: { max: GONZOPROXY_MAX_TTL_MIN, def: 4320 }, geo: { state: true, city: true },
    sid: { style: 'mint', named: 'i1' },
    notes: [{ k: 'sameGateway' }, { k: 'gonzo' }],
    check: (f) => {
      const e = [];
      if (!gonzoProxyBaseLogin(f.base)) e.push('baseRequired');
      if (!f.cc) e.push('countryRequired');
      if (f.state && !/^\d+$/.test(f.state)) e.push('stateNumeric');
      return e;
    },
    build: (f, sid) => ({ username: gonzoProxyUsername(f.base, { country: f.cc, state: f.state, city: f.city, session: sid, ttlMin: sid ? f.ttl : '' }), password: f.password })
  },
  // Simply Proxies (UK mobile), proxy.simplyproxies.com:6890 (SOCKS5). Pool is the network.
  {
    id: 'simply-proxies', name: 'Simply Proxies', partner: 'simply-proxies', docs: null,
    example: { base: 'USERNAME', password: 'PASSWORD' },
    pools: [{ id: 'any', label: 'anyNetwork' }, { id: 'ee', label: 'EE' }, { id: 'o2', label: 'O2' }, { id: 'vodafone', label: 'Vodafone' }, { id: 'three', label: 'Three' }],
    protocols: ['socks5'], gateway: () => ({ host: 'proxy.simplyproxies.com', port: 6890 }),
    ttl: { max: 720, min: 5 }, geo: { state: false, city: false, country: 'GB' },
    sid: { style: 'mint', named: 'i1' },
    notes: [{ k: 'simplyProxies' }],
    check: (f) => {
      const e = [];
      const user = f.base.replace(/-session-.*$/i, '').replace(/-(ee|o2|vodafone|three)$/i, '');
      if (!user || /[\s:@]/.test(user)) e.push('baseRequired');
      if (f.cc && f.cc !== 'GB') e.push('ukOnly');
      const m = lifeNum(f.ttl);
      if (f.ttl && (m < 5 || m > 720)) e.push('ttlRange');
      return e;
    },
    build: (f, sid) => ({ username: simplyProxiesUsername(f.base, { network: f.pool, session: sid, minutes: sid ? f.ttl : '' }), password: f.password })
  },
  // Massive, network.joinmassive.com (65534 HTTP, 65533 SOCKS5) and isp.joinmassive.com:8000. The password is the API token.
  {
    id: 'massive', name: 'Massive', partner: 'massive', docs: 'https://docs.joinmassive.com',
    example: { base: 'USERNAME', password: 'API_TOKEN' },
    pools: [POOL.residential, { id: 'residential_mobile', label: 'residentialMobile' }, { id: 'isp', label: 'isp' }],
    protocols: ['http', 'socks5'],
    gateway: (f) => (f.pool === 'isp' ? { host: 'isp.joinmassive.com', port: 8000 } : { host: 'network.joinmassive.com', port: f.protocol === 'socks5' ? 65533 : 65534 }),
    ttl: { max: MASSIVE_MAX_TTL }, geo: { state: true, city: true },
    sid: { style: 'mint', named: 'i1' },
    notes: [{ k: 'massive' }, { k: 'maxTtl', v: { n: MASSIVE_MAX_TTL } }],
    check: (f) => {
      const e = [];
      const b = massiveBaseUser(f.base);
      if (!b || /[\s:]/.test(b)) e.push('baseRequired');
      if (f.pool === 'isp' && (f.cc || f.state || f.city)) e.push('noGeoIsp');
      else if ((f.state || f.city) && !f.cc) e.push('stateNeedsCountry');
      if (f.sticky && f.named && !/^[A-Za-z0-9_]{1,200}$/.test(f.named)) e.push('sessionChars');
      return e;
    },
    build: (f, sid) => {
      const isp = f.pool === 'isp';
      return {
        username: massiveUsername(massiveBaseUser(f.base), { type: f.pool === 'residential_mobile' ? 'mobile' : '', country: isp ? '' : f.cc, subdivision: isp ? '' : f.state, city: isp ? '' : f.city, session: sid, ttlMin: sid && !isp ? f.ttl : '' }),
        password: f.password
      };
    }
  },
  // WEPROXY, gw.weproxy.com.tr:8989 (HTTP and SOCKS5). Rotating only: WEPROXY has not published state, session or time tokens.
  {
    id: 'weproxy', name: 'WEPROXY', partner: 'weproxy', docs: null,
    example: { base: 'PROXY_USER', password: 'PASSWORD' },
    protocols: ['http', 'socks5'], gateway: () => ({ host: 'gw.weproxy.com.tr', port: 8989 }),
    ttl: null, geo: { state: false, city: true }, rotatingOnly: true,
    sid: { style: 'none' },
    notes: [{ k: 'sameGateway' }, { k: 'weproxy' }],
    check: (f) => {
      const b = weProxyBaseUser(f.base);
      return !b || /[\s:@]/.test(b) ? ['baseRequired'] : [];
    },
    build: (f) => ({ username: weProxyUsername(f.base, { country: f.cc, city: f.city }), password: f.password })
  },
  // PacketStream, proxy.packetstream.io (31111 HTTPS, 31112 HTTP, 31113 SOCKS5). Country and session go on the password (the auth key).
  {
    id: 'packetstream', name: 'PacketStream', partner: 'packetstream', docs: 'https://packetstream.io/docs',
    example: { base: 'USERNAME', password: 'AUTH_KEY' },
    protocols: ['http', 'https', 'socks5'], gateway: (f) => ({ host: 'proxy.packetstream.io', port: f.protocol === 'socks5' ? 31113 : f.protocol === 'https' ? 31111 : 31112 }),
    ttl: null, geo: { state: false, city: false },
    sid: { style: 'mint', named: 'i1' },
    notes: [{ k: 'packetstream' }, { k: 'noSessionTime' }],
    check: (f) => {
      const e = [];
      if (!f.base) e.push('baseRequired');
      if (f.cc && !packetStreamCountry(f.cc)) e.push('countryNotListed');
      return e;
    },
    build: (f, sid) => ({ username: f.base, password: packetStreamPassword(f.password, { country: f.cc, session: sid }) })
  },
  // Froxy, proxy.froxy.com ports 9000 to 9999. Country, region and city go on the password; each port holds its own exit IP.
  {
    id: 'froxy', name: 'Froxy', partner: 'froxy', docs: 'https://help.froxy.com',
    example: { base: 'LOGIN', password: 'wifi;;;;' },
    protocols: ['http', 'socks5'], gateway: () => ({ host: 'proxy.froxy.com', port: 9000 }),
    ttl: null, geo: { state: true, city: true },
    sid: { style: 'ports', max: 1000 },
    notes: [{ k: 'froxy' }, { k: 'noSessionTime' }],
    check: (f) => {
      const e = [];
      if (!f.base) e.push('baseRequired');
      if (!froxyBasePassword(f.password)) e.push('passwordRequired');
      return e;
    },
    build: (f) => ({ username: f.base, password: froxyPassword(f.password, { country: f.cc, region: f.state, city: f.city }) })
  }
];

export const PROVIDER_BY_ID = Object.fromEntries(PROVIDERS.map((p) => [p.id, p]));

/** The protocols a provider takes for this form (CatProxies Mobile is HTTP only). */
export function protocolsOf(spec, f = {}) {
  return typeof spec.protocols === 'function' ? spec.protocols(f) : spec.protocols;
}

// A two-letter country the form offers; the names come from Intl.DisplayNames in the page.
export const COUNTRY_CODES = ('AR AU AT BE BR BG CA CL CN CO HR CZ DK EG EE FI FR DE GR HK HU IN ID IE IL IT JP KZ KE LV LT MY MX NL NZ NG NO PK PE PH PL PT RO RU SA RS SG SK SI ZA KR ES SE CH TW TH TR UA AE GB US VN').split(' ');

/** Random helpers, replaceable in tests. */
export const defaultRandom = {
  hex(n) {
    const bytes = new Uint8Array(Math.ceil(n / 2));
    globalThis.crypto.getRandomValues(bytes);
    return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, n);
  },
  alnum(n) {
    const abc = '0123456789abcdefghijklmnopqrstuvwxyz';
    const bytes = new Uint8Array(n);
    globalThis.crypto.getRandomValues(bytes);
    return [...bytes].map((b) => abc[b % 36]).join('');
  },
  digits(min, span) {
    const v = new Uint32Array(1);
    globalThis.crypto.getRandomValues(v);
    return String(min + (v[0] % span));
  }
};

/** Normalise the raw form values into what the grammar functions read. */
export function normalise(spec, raw) {
  const pools = spec.pools || null;
  const pool = pools ? (pools.find((p) => p.id === raw.pool) ? raw.pool : pools[0].id) : '';
  const protoRaw = text(raw.protocol).toLowerCase();
  const draft = { pool, extras: {} };
  const protocols = protocolsOf(spec, draft);
  const protocol = protocols.includes(protoRaw) ? protoRaw : protocols[0];
  const extras = {};
  for (const x of spec.extras || []) {
    const v = raw.extras && raw.extras[x.id] !== undefined ? raw.extras[x.id] : x.def;
    extras[x.id] = x.type === 'check' ? v === true : (x.options.includes(v) ? v : x.def);
  }
  const sticky = !spec.rotatingOnly && raw.mode === 'sticky';
  return {
    base: spec.noBase ? '' : text(raw.base),
    password: text(raw.password) || 'PASSWORD',
    pool,
    protocol,
    cc: spec.geo.country ? spec.geo.country : normCountryCode(raw.country),
    countryRaw: text(raw.country),
    state: spec.geo.state ? text(raw.state) : '',
    city: spec.geo.city ? text(raw.city) : '',
    ttl: spec.ttl ? text(raw.ttl) : '',
    sticky,
    named: sticky && spec.sid.named !== false ? text(raw.named) : '',
    count: sticky ? clamp(raw.count, 1, spec.sid.max ? Math.min(spec.sid.max, 500) : 500) : 1,
    extras,
    hostOverride: text(raw.host),
    portOverride: text(raw.port)
  };
}

/** The error codes for a normalised form. Empty means the login can be built. */
export function validate(spec, f) {
  const e = spec.check(f);
  return [...new Set(e)];
}

/** Session ids for the rows, in the way the app makes them for this provider. */
export function sessionIds(spec, f, rng = defaultRandom) {
  if (!f.sticky) return [''];
  const n = f.count;
  const s = spec.sid;
  const out = [];
  if (s.style === 'none') return [''];
  if (s.style === 'ports') return Array.from({ length: n }, () => '');
  if (s.style === 'alnum') { for (let i = 0; i < n; i++) out.push(rng.alnum(s.len)); return out; }
  if (s.style === 'hex') {
    for (let i = 0; i < n; i++) {
      if (f.named) out.push(s.named === 'i0' ? (n > 1 ? `${f.named}${i}` : f.named) : f.named);
      else out.push(rng.hex(s.len));
    }
    return out;
  }
  if (s.style === 'digits') {
    const used = new Set();
    for (let i = 0; i < n; i++) {
      if (f.named) { out.push(n > 1 ? `${f.named}${i + 1}` : f.named); continue; }
      let v;
      do { v = rng.digits(100000, 900000); } while (used.has(v));
      used.add(v);
      out.push(v);
    }
    return out;
  }
  if (s.style === 'number') {
    for (let i = 0; i < n; i++) out.push(f.named ? String(Number(f.named) + (n > 1 ? i : 0)) : rng.digits(1, 999999999));
    return out;
  }
  // mint: the app's mintGatewayRows. One shared "sg" prefix, the row number added when there are several.
  const fixed = f.named || `sg${rng.hex(6)}`;
  const used = new Set();
  for (let i = 0; i < n; i++) {
    let sid = n > 1 ? `${fixed}${i + 1}` : fixed;
    if (s.unique === 'rapid') {
      // RapidProxy: names become 8-digit ids by hashing, so step past an id already used in this pull.
      let num = rapidProxySid(sid);
      while (num && used.has(num)) num = String(10000000 + ((Number(num) + 1) % 90000000));
      if (num) used.add(num);
      sid = num;
    }
    out.push(sid);
  }
  return out;
}

/** The rows for the form: [{ protocol, host, port, username, password, sid }]. */
export function buildRows(spec, raw, rng = defaultRandom) {
  const f = normalise(spec, raw);
  const errors = validate(spec, f);
  if (errors.length) return { form: f, errors, rows: [] };
  const sids = sessionIds(spec, f, rng);
  const gw = spec.gateway(f);
  const host = f.hostOverride || gw.host;
  const rows = sids.map((sid, i) => {
    const login = spec.build(f, sid);
    let port = Number.parseInt(f.portOverride, 10);
    if (!Number.isInteger(port) || port < 1 || port > 65535) port = gw.port;
    if (spec.sid.style === 'ports') port = gw.port + i;
    let rowHost = host;
    if (!f.hostOverride && spec.rowHost && f.sticky) rowHost = spec.rowHost(f, i);
    return { protocol: f.protocol, host: rowHost, port, username: login.username, password: login.password, sid };
  });
  return { form: f, errors, rows };
}

/** One row in a copy format: 'hpup' host:port:user:pass, 'upat' user:pass@host:port, 'url' scheme://user:pass@host:port. */
export function formatRow(row, format) {
  if (format === 'upat') return `${row.username}:${row.password}@${row.host}:${row.port}`;
  if (format === 'url') {
    const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    return `${row.protocol}://${enc(row.username)}:${enc(row.password)}@${row.host}:${row.port}`;
  }
  return `${row.host}:${row.port}:${row.username}:${row.password}`;
}

// Re-exported for the tests, which compare them with the app's own functions.
export const ported = {
  oxylabsBaseUser, oxylabsUsername, decodoBaseUser, decodoUsername, brightDataZoneUser, brightDataUsername, apifyUsername,
  nodeMavenUsername, catProxiesResiUsername, catProxiesMobileUsername, catProxiesPremiumPassword, proxidizePerGbUsername,
  liveProxiesUsername, rapidProxyUsername, novadaUsername, proxiesSxUsername, databayUsername, proxyHatUsername,
  scraperApiUsername, ipfoxyUsername, ipBurgerUsername, twoExtractUsername, gonzoProxyUsername, simplyProxiesUsername,
  massiveUsername, weProxyUsername, packetStreamPassword, froxyPassword
};
