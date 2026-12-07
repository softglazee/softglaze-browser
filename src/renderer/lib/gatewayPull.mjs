// Sticky or rotating, for the connectors whose pull builds proxies on a gateway with Keep same IP and a
// session name. Mirrors gatewayPullPlan in src/main/ipcHandlers.js, so the form says what main does:
// one proxy with no session name and Keep same IP blank is one rotating proxy ("Different IP each
// time"); a session name, a Keep same IP time, or How many above 1 makes sticky proxies, and with Keep
// same IP blank each keeps its IP for the vendor's default time.
export function gatewayPullIsSticky({ count, session, life } = {}) {
  const n = Number.parseInt(String(count == null ? '' : count), 10);
  const minutes = Number.parseInt(String(life == null ? '' : life), 10);
  return Boolean(String(session == null ? '' : session).trim())
    || (Number.isFinite(minutes) && minutes > 0)
    || (Number.isFinite(n) && n > 1);
}

// What Keep same IP left blank means on a sticky pull, per connector: minutes the vendor (or the
// username the app builds) holds the IP; { upTo } is "as long as the vendor can, up to"; null is the
// vendor's own default, which its docs do not give; 'rotating' means blank always rotates, because
// each proxy is its own purchase. A connector with Keep same IP must have an entry (test/connectorsShared).
export const LIFE_BLANK_DEFAULTS = Object.freeze({
  ipfoxy: 30, // IPFoxy's default ttl (no -ttl- is sent)
  proxy302: 'rotating', // Standard line: blank buys a rotating proxy, one per row
  mangoproxy: 30, // the app sends sessionDuration 30 for more than one row
  ipburger: 30, // ipBurgerUsername sends sesstime 30
  anyip: 10080, // AnyIP's default session, 7 days
  nodemaven: { upTo: 1440 }, // no -ttl-: as long as possible, up to 24 hours
  catproxies: 30, // the app sends 30 minutes
  rapidproxy: null, // no -stime-: RapidProxy's own default, not documented
  novada: 10, // novadaUsername sends sessTime 10
  proxmint: 30, // proxmintUsername sends sessttl 30
  databay: 30, // databayUsername sends sessionLength 30
  proxyhat: 30, // the app sends -ttl-30m
  twoextract: 10, // 2extract's default
  gonzoproxy: 4320, // the app sends 72h, the dashboard generator's default
  simplyproxies: 120, // 2 hours, extended while in use
  marsproxies: 1440, // no lifetime is sent: MarsProxies' default of 24 hours
  proxiessx: 1440, // the app sends -ttl-86400 (Proxies.sx's own default is 1 hour)
  simplynode: 30, // the app sends ttl 1800 seconds
  proxyempire: null, // sticky "Same IP": held until ProxyEmpire rotates it or its device goes offline
  massive: 15 // no sessionttl is sent: Massive's default of 15 minutes
});

// Every Keep same IP time the form can offer, in minutes; a connector shows those up to its maxLife
// (24 hours when unset), or its own lifeOptions list (times the shared list has no step for, such as
// RapidProxy's 180 minutes). A pool's own maximum (maxLifeByPool: NOVADA's Rotating ISP, Databay's
// Residential Flex, CatProxies' Mobile) cuts either list for that pool, so a pick is never clamped.
export const LIFE_OPTIONS = Object.freeze([5, 10, 30, 60, 120, 360, 720, 1440, 4320, 10080]);
export function lifeOptionsFor(geoSync = {}, poolType = '') {
  const byPool = geoSync.maxLifeByPool && Number(geoSync.maxLifeByPool[poolType]) > 0 ? Number(geoSync.maxLifeByPool[poolType]) : 0;
  if (Array.isArray(geoSync.lifeOptions) && geoSync.lifeOptions.length) {
    return byPool ? geoSync.lifeOptions.filter((m) => m <= byPool) : geoSync.lifeOptions.slice();
  }
  const max = byPool || (Number(geoSync.maxLife) > 0 ? Number(geoSync.maxLife) : 1440);
  return LIFE_OPTIONS.filter((m) => m <= max);
}

// Whether State, City and the other place filters apply to the chosen pool: a connector whose pools
// differ lists the ones that take them in geoSync.geoPools (MangoProxy, Proxy302, CatProxies).
export function geoForPool(geoSync = {}, poolType = '') {
  if (!geoSync.geo) return false;
  return !Array.isArray(geoSync.geoPools) || geoSync.geoPools.includes(poolType);
}

// Whether Sticky session and Keep same IP apply to the chosen pool, the same way: a connector whose other
// pools have fixed IPs lists the ones that mint sessions in geoSync.stickyPools (CatProxies' ISP and
// Datacenter plans import their IPs). Elsewhere the form hides both and the pull sends neither.
export function stickyForPool(geoSync = {}, poolType = '') {
  return !Array.isArray(geoSync.stickyPools) || geoSync.stickyPools.includes(poolType);
}

// Whether Country applies to the chosen pool: not for a connector without one (noCountry), nor for a pool
// whose IPs carry their location (geoSync.noCountryPools: CatProxies' ISP plans).
export function countryForPool(geoSync = {}, poolType = '') {
  if (geoSync.noCountry) return false;
  return !(Array.isArray(geoSync.noCountryPools) && geoSync.noCountryPools.includes(poolType));
}

// What How many left blank adds, as main does: 'all' where the pull imports the proxies the account owns
// (a list connector, a pool in geoSync.listPools, or Proxidize's Per-Proxy list, picked by typing its
// username: listByUsername); otherwise the number main uses for a blank count: 1 for the gateway
// connectors (one proxy, rotating while Keep same IP and the session are blank too), or geoSync.countBlank
// where the adapter adds more (Apify and Proxy302 add 5).
export function countBlankFor(geoSync = {}, { poolType = '', username = '' } = {}) {
  if (geoSync.list) return 'all';
  if (Array.isArray(geoSync.listPools) && geoSync.listPools.includes(poolType)) return 'all';
  if (geoSync.listByUsername && String(username == null ? '' : username).trim()) return 'all';
  return Number(geoSync.countBlank) > 0 ? Number(geoSync.countBlank) : 1;
}

// The text of the blank Keep same IP option, as an i18n key and its values: "Different IP each time"
// only when the pull is really rotating.
export function lifeBlankLabel(providerKey, { count, session } = {}) {
  const def = Object.prototype.hasOwnProperty.call(LIFE_BLANK_DEFAULTS, providerKey) ? LIFE_BLANK_DEFAULTS[providerKey] : null;
  if (def === 'rotating' || !gatewayPullIsSticky({ count, session })) return { key: 'lifeDifferent' };
  if (def && typeof def === 'object' && Number(def.upTo) > 0) return { key: 'lifeDefaultUpTo', minutes: Number(def.upTo) };
  if (Number(def) > 0) return { key: 'lifeDefaultTime', minutes: Number(def) };
  return { key: 'lifeProviderDefault' };
}
