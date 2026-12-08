// Unit tests for the app's Proxy username builder providers (src/shared/tools/username-providers.mjs, ported from the
// website tool). Here the app's own src/main/proxyVendorUtils.js is next door, so the parity checks always run.
//
// Run: node --test test/tools/username-providers.test.mjs
//
// The grammar is ported from SoftGlaze Browser's connector code. These tests require the app's own
// module (read only) and check that, for the same inputs, the browser module and the app give the same
// username or password. The app repository is expected next to this one (G:/softglaze-browser/softglaze-browser);
// set SG_APP_ROOT to use another checkout. Without it the app comparison is skipped and the rest still runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  PROVIDERS, PROVIDER_BY_ID, ported, buildRows, formatRow, normalise, validate, sessionIds, protocolsOf, COUNTRY_CODES
} from '../../src/shared/tools/username-providers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = process.env.SG_APP_ROOT ? path.resolve(process.env.SG_APP_ROOT) : path.resolve(here, '..', '..');
const appFile = path.join(appRoot, 'src', 'main', 'proxyVendorUtils.js');
const haveApp = fs.existsSync(appFile);
const app = haveApp ? createRequire(import.meta.url)(appFile) : null;
const withApp = haveApp ? test : test.skip;

// A fixed random source so session ids are the same in every run.
const fixedRng = {
  n: 0,
  hex(len) { return 'a1b2c3d4e5f60718293a4b5c6d7e8f90'.slice(0, len); },
  alnum(len) { return 'k3j9x2m8q1w7z5'.slice(0, len); },
  digits(min) { this.n += 1; return String(min + this.n * 7); }
};

// Inputs that cover places, odd characters, blanks and sessions.
const GEOS = [
  {},
  { country: 'US' },
  { country: 'us', state: 'New York' },
  { country: 'US', state: 'NY' },
  { country: 'US', state: 'California', city: 'Los Angeles' },
  { country: 'DE', city: 'Berlin' },
  { country: 'GB', state: 'England', city: 'St. Albans' },
  { country: 'BR', state: 'São Paulo', city: 'São Paulo' },
  { country: 'FR', state: 'Île-de-France', city: 'Paris' },
  { country: 'JP', city: 'Winston-Salem' },
  { country: 'ZZZ' },
  { country: 'U' },
  { state: 'Texas' },
  { city: 'Miami' }
];
const SESSIONS = ['', 'abc123', 'sgdeadbeef1', 'Weird Name!', 'a_b.c~d'];
const MINUTES = ['', '1', '5', '30', '45', '60', '90', '121', '720', '1440', '99999', 'x'];

function eachCase(fn) {
  for (const g of GEOS) for (const s of SESSIONS) for (const m of MINUTES.slice(0, 8)) fn(g, s, m);
}

// ---- 1. the ported builder functions equal the app's, over many inputs -------------------------

withApp('oxylabs, decodo and bright data usernames equal the app', () => {
  for (const base of ['user', 'customer-user', 'customer-user-cc-DE-sessid-x', 'user-country-fr-city-paris']) {
    assert.equal(ported.oxylabsBaseUser(base), app.oxylabsBaseUser(base));
    assert.equal(ported.decodoBaseUser(base), app.decodoBaseUser(base));
  }
  eachCase((g, s, m) => {
    const a = { country: g.country, state: g.state, city: g.city, session: s, minutes: m };
    assert.equal(ported.oxylabsUsername('customer-u', a), app.oxylabsUsername('customer-u', a));
    assert.equal(ported.decodoUsername('user-u', a), app.decodoUsername('user-u', a));
    assert.equal(ported.brightDataUsername('brd-customer-c-zone-z', a), app.brightDataUsername('brd-customer-c-zone-z', a));
  });
  for (const raw of ['brd-customer-hl_1-zone-res', 'brd-customer-hl_1-zone-res-country-us-session-x-os-windows', 'nope', '']) {
    assert.deepEqual(ported.brightDataZoneUser(raw), app.brightDataZoneUser(raw));
  }
});

withApp('apify and nodemaven usernames equal the app', () => {
  eachCase((g, s) => {
    assert.equal(ported.apifyUsername({ country: g.country, state: g.state, session: s }), app.apifyUsername({ country: g.country, state: g.state, session: s }));
    for (const ttl of ['', '30m', '2h', 'bad']) {
      for (const filter of ['', 'medium', 'high', 'nope']) {
        for (const ipv4 of [true, false]) {
          const a = { country: g.country, region: g.state, city: g.city, type: 'residential', sid: s, ttl, filter, ipv4 };
          assert.equal(ported.nodeMavenUsername('login', a), app.nodeMavenUsername('login', a));
        }
      }
    }
  });
});

withApp('catproxies usernames and passwords equal the app', () => {
  eachCase((g, s, m) => {
    const a = { country: g.country, state: g.state, city: g.city, session: s, lifetimeMin: m };
    assert.equal(ported.catProxiesResiUsername('base', a), app.catProxiesResiUsername('base', a));
    assert.equal(ported.catProxiesPremiumPassword('pw', a), app.catProxiesPremiumPassword('pw', a));
    const b = { country: g.country, region: g.state, city: g.city, session: s, ttlMin: m };
    assert.equal(ported.catProxiesMobileUsername('base', b), app.catProxiesMobileUsername('base', b));
  });
});

withApp('proxidize, live proxies, rapidproxy and novada usernames equal the app', () => {
  eachCase((g, s, m) => {
    assert.equal(ported.proxidizePerGbUsername('ap', { country: g.country, state: g.state, city: g.city, session: s, residential: true }), app.proxidizePerGbUsername('ap', { country: g.country, state: g.state, city: g.city, session: s, residential: true }));
    assert.equal(ported.proxidizePerGbUsername('ap-type-residential', { country: g.country, session: s }), app.proxidizePerGbUsername('ap-type-residential', { country: g.country, session: s }));
    assert.equal(ported.liveProxiesUsername('LV00123', { country: g.country, sid: s }), app.liveProxiesUsername('LV00123', { country: g.country, sid: s }));
    const r = { country: g.country, state: g.state, city: g.city, session: s, lifeMin: Number(m) };
    assert.equal(ported.rapidProxyUsername('sub', r), app.rapidProxyUsername('sub', r));
    for (const poolType of ['residential', 'isp', 'mobile', 'junk']) {
      assert.equal(ported.novadaUsername('u', { ...r, poolType }), app.novadaUsername('u', { ...r, poolType }));
    }
  });
});

withApp('proxies.sx, databay, proxyhat and scraperapi usernames equal the app', () => {
  eachCase((g, s, m) => {
    for (const poolType of ['mobile', 'residential']) {
      const a = { poolType, country: g.country, sid: s, state: g.state, city: g.city, ttlSeconds: Number(m) * 60 };
      assert.equal(ported.proxiesSxUsername('psx_acct', a), app.proxiesSxUsername('psx_acct', a));
    }
    for (const zone of ['residential', 'residential_FLEX', 'mobile', 'datacenter', 'bogus']) {
      const a = { zone, country: g.country, state: g.state, city: g.city, session: s, lengthMin: m };
      assert.equal(ported.databayUsername('user', a), app.databayUsername('user', a));
    }
    for (const filter of ['', 'medium', 'high', 'high-speed-fast', 'nope']) {
      for (const mobile of [true, false]) {
        const a = { country: g.country, region: g.state, city: g.city, mobile, sid: s.length >= 8 ? s : 'a1b2c3d4e5f6a7b8', lifeMin: m, filter, ipv4: mobile };
        assert.equal(ported.proxyHatUsername('ph-x', a), app.proxyHatUsername('ph-x', a));
      }
    }
    for (const premium of [true, false]) {
      assert.equal(ported.scraperApiUsername({ country: g.country, premium, session: m }), app.scraperApiUsername({ country: g.country, premium, session: m }));
    }
  });
  assert.equal(ported.scraperApiUsername({ country: 'us', premium: false, session: 0 }), app.scraperApiUsername({ country: 'us', premium: false, session: 0 }));
});

withApp('ipfoxy, ip burger, 2extract, gonzo, simply proxies, massive and weproxy usernames equal the app', () => {
  eachCase((g, s, m) => {
    const a = { country: g.country, state: g.state, city: g.city, session: s, ttlMin: m };
    assert.equal(ported.ipfoxyUsername('acct', a), app.ipfoxyUsername('acct', a));
    assert.equal(ported.ipfoxyUsername('customer-acct-cc-US', a), app.ipfoxyUsername('customer-acct-cc-US', a));
    const b = { country: g.country, state: g.state, city: g.city, session: s, sesstimeMin: m };
    assert.equal(ported.ipBurgerUsername('customer-77', b), app.ipBurgerUsername('customer-77', b));
    assert.equal(ported.ipBurgerUsername('77', b), app.ipBurgerUsername('77', b));
    assert.equal(ported.weProxyUsername('u-package-residential-country-us', { country: g.country, city: g.city }), app.weProxyUsername('u-package-residential-country-us', { country: g.country, city: g.city }));
    const c = { type: 'mobile', country: g.country, subdivision: g.state, city: g.city, session: s, ttlMin: m };
    assert.equal(ported.massiveUsername('user', c), app.massiveUsername('user', c));
    assert.equal(ported.massiveUsername('user', { ...c, type: '' }), app.massiveUsername('user', { ...c, type: '' }));
    // The apps' builders throw on bad input; compare only where the app accepts it.
    for (const fn of [
      ['twoExtractUsername', '2xt-customer-123-proxy-main', { country: g.country, state: g.state, city: g.city, session: s, timeMin: s ? m : '' }],
      ['gonzoProxyUsername', 'Gonzoj9CiIi', { country: g.country || 'US', state: /^\d+$/.test(g.state || '') ? g.state : '', city: g.city, session: s, ttlMin: s ? m : '' }],
      ['simplyProxiesUsername', 'user', { network: 'ee', session: s, minutes: s && m && Number(m) >= 5 && Number(m) <= 720 ? m : '' }]
    ]) {
      let expected;
      try { expected = app[fn[0]](fn[1], fn[2]); } catch { continue; }
      assert.equal(ported[fn[0]](fn[1], fn[2]), expected, `${fn[0]} ${JSON.stringify(fn[2])}`);
    }
  });
  assert.equal(ported.gonzoProxyUsername('Gonzoj9CiIi', { country: 'US', state: '443', city: 'new york', session: 'a1', ttlMin: '' }), app.gonzoProxyUsername('Gonzoj9CiIi', { country: 'US', state: '443', city: 'new york', session: 'a1', ttlMin: '' }));
  assert.equal(ported.gonzoProxyUsername('Gonzoj9CiIi', { country: 'US', session: 'a1', ttlMin: '90' }), app.gonzoProxyUsername('Gonzoj9CiIi', { country: 'US', session: 'a1', ttlMin: '90' }));
});

withApp('packetstream and froxy passwords equal the app', () => {
  eachCase((g, s) => {
    assert.equal(ported.packetStreamPassword('key', { country: g.country, session: s }), app.packetStreamPassword('key', { country: g.country, session: s }));
    assert.equal(ported.froxyPassword('wifi;;;;', { country: g.country, region: g.state, city: g.city }), app.froxyPassword('wifi;;;;', { country: g.country, region: g.state, city: g.city }));
  });
});

// ---- 2. each provider spec builds what the connector builds --------------------------------------

function form(over = {}) {
  return { base: 'USER', password: 'PW', country: '', state: '', city: '', mode: 'rotating', named: '', ttl: '', count: 1, ...over };
}

// What the app's connector (src/main/ipcHandlers.js) passes to its builder, written out per provider.
const APP = haveApp ? {
  oxylabs: (f, sid) => app.oxylabsUsername(app.oxylabsBaseUser(f.base), { country: f.cc, state: f.state, city: f.city, session: sid, minutes: f.ttl }),
  decodo: (f, sid) => app.decodoUsername(app.decodoBaseUser(f.base), { country: f.cc, state: f.state, city: f.city, session: sid, minutes: f.ttl }),
  'bright-data': (f, sid) => app.brightDataUsername(app.brightDataZoneUser(f.base).base, { country: f.cc, state: f.state, city: f.city, session: sid }),
  apify: (f, sid) => app.apifyUsername({ country: f.cc, state: f.state, session: sid }),
  nodemaven: (f, sid) => app.nodeMavenUsername(f.base, { country: f.cc, region: f.state, city: f.city, type: f.pool === 'mobile' ? 'mobile' : 'residential', sid, ttl: sid ? app.nodeMavenTtl(f.ttl ? (Number(f.ttl) % 60 === 0 ? `${Number(f.ttl) / 60}h` : `${f.ttl}m`) : '') : '', filter: 'medium', ipv4: true }),
  proxidize: (f, sid) => app.proxidizePerGbUsername(f.base, { session: sid, country: f.cc, state: f.state, city: f.city, residential: f.pool === 'residential' }),
  'live-proxies': (f, sid) => app.liveProxiesUsername(f.base, { country: f.cc, sid }),
  rapidproxy: (f, sid) => app.rapidProxyUsername(f.base, { country: f.cc, state: f.state, city: f.city, session: sid, lifeMin: Number(f.ttl) }),
  novada: (f, sid) => app.novadaUsername(f.base, { poolType: f.pool, country: f.cc, state: f.state, city: f.city, session: sid, lifeMin: Number(f.ttl) }),
  'proxies-sx': (f, sid) => app.proxiesSxUsername(f.base, { poolType: f.pool, country: f.cc, state: f.state, city: f.city, sid: sid ? app.proxiesSxSid(sid) : '', ttlSeconds: (Number(f.ttl) > 0 ? Number(f.ttl) : 1440) * 60 }),
  databay: (f, sid) => app.databayUsername(f.base, { zone: f.pool, country: f.cc, state: f.state, city: f.city, session: sid, lengthMin: f.ttl }),
  proxyhat: (f, sid) => app.proxyHatUsername(f.base, { country: f.cc, region: f.state, city: f.city, mobile: f.pool === 'mobile', sid, lifeMin: Number(f.ttl) > 0 ? Number(f.ttl) : 30, filter: 'medium' }),
  scraperapi: (f, sid) => app.scraperApiUsername({ country: f.cc, premium: f.pool === 'premium', session: sid === '' ? null : sid }),
  ipfoxy: (f, sid) => app.ipfoxyUsername(f.base, { country: f.cc, state: f.state, city: f.city, session: sid, ttlMin: f.ttl }),
  'ip-burger': (f, sid) => app.ipBurgerUsername(f.base, { country: f.cc, state: f.state, city: f.city, session: sid, sesstimeMin: f.ttl }),
  '2extract': (f, sid) => app.twoExtractUsername(f.base, { country: f.cc, state: f.state, city: f.city, session: sid, timeMin: sid ? f.ttl : '' }),
  gonzoproxy: (f, sid) => app.gonzoProxyUsername(f.base, { country: f.cc, state: f.state, city: f.city, session: sid, ttlMin: sid ? f.ttl : '' }),
  'simply-proxies': (f, sid) => app.simplyProxiesUsername(f.base, { network: f.pool, session: sid, minutes: sid ? f.ttl : '' }),
  massive: (f, sid) => {
    const isp = f.pool === 'isp';
    return app.massiveUsername(app.massiveBaseUser ? app.massiveBaseUser(f.base) : f.base, { type: f.pool === 'residential_mobile' ? 'mobile' : '', country: isp ? '' : f.cc, subdivision: isp ? '' : f.state, city: isp ? '' : f.city, session: sid, ttlMin: sid && !isp ? f.ttl : '' });
  },
  weproxy: (f) => app.weProxyUsername(f.base, { country: f.cc, city: f.city }),
  packetstream: (f, sid) => f.base,
  froxy: (f) => f.base
} : {};

const BASES = {
  oxylabs: 'USER', decodo: 'USER', 'bright-data': 'brd-customer-hl_1-zone-res', nodemaven: 'login', proxidize: 'ap1', 'live-proxies': 'LV00123',
  rapidproxy: 'sub', novada: 'cp_user', 'proxies-sx': 'psx_acct', databay: 'puser', proxyhat: 'ph-8f2a1c', ipfoxy: 'acct', 'ip-burger': 'customer-77',
  '2extract': '2xt-customer-123-proxy-main', gonzoproxy: 'Gonzoj9CiIi', 'simply-proxies': 'user', massive: 'user', weproxy: 'user', packetstream: 'user', froxy: 'login', catproxies: 'cpuser'
};

const CASES = [
  { country: '', state: '', city: '' },
  { country: 'US', state: '', city: '' },
  { country: 'US', state: 'NY', city: '' },
  { country: 'US', state: 'California', city: 'Los Angeles' },
  { country: 'DE', state: '', city: 'Berlin' },
  { country: 'GB', state: '', city: '' }
];

for (const spec of PROVIDERS) {
  if (!APP[spec.id]) continue;
  withApp(`${spec.name}: the form builds the connector's username`, () => {
    let compared = 0;
    for (const pool of (spec.pools || [{ id: '' }]).map((p) => p.id)) {
      for (const geo of CASES) {
        for (const mode of ['rotating', 'sticky']) {
          for (const ttl of ['', '30', '75']) {
            const raw = form({ base: BASES[spec.id] || 'USER', pool, ...geo, mode, ttl, count: 3, named: '' });
            const r = buildRows(spec, raw, { ...fixedRng, n: 0 });
            if (r.errors.length) continue; // the app refuses these inputs too; the error tests below cover them
            const f = r.form;
            const sids = sessionIds(spec, f, { ...fixedRng, n: 0 });
            r.rows.forEach((row, i) => {
              let expected;
              try { expected = APP[spec.id](f, sids[i]); } catch { return; }
              if (spec.id === 'packetstream' || spec.id === 'froxy') {
                // The grammar is on the password for these two; compared in their own tests.
                return;
              }
              assert.equal(row.username, expected, `${spec.id} ${JSON.stringify({ pool, geo, mode, ttl })}`);
              compared += 1;
            });
          }
        }
      }
    }
    if (spec.id !== 'packetstream' && spec.id !== 'froxy') assert.ok(compared > 0, 'nothing was compared');
  });
}

withApp('packetstream: session and country go on the password, as in the app', () => {
  const spec = PROVIDER_BY_ID.packetstream;
  const r = buildRows(spec, form({ base: 'me', password: 'KEY', country: 'US', mode: 'sticky', count: 2, named: 'job' }), fixedRng);
  assert.deepEqual(r.rows.map((x) => x.username), ['me', 'me']);
  assert.deepEqual(r.rows.map((x) => x.password), [
    app.packetStreamPassword('KEY', { country: 'US', session: 'job1' }),
    app.packetStreamPassword('KEY', { country: 'US', session: 'job2' })
  ]);
  const rot = buildRows(spec, form({ base: 'me', password: 'KEY', country: 'DE' }), fixedRng);
  assert.equal(rot.rows[0].password, app.packetStreamPassword('KEY', { country: 'DE' }));
});

withApp('froxy: the password carries the place and every row takes the next port', () => {
  const spec = PROVIDER_BY_ID.froxy;
  const r = buildRows(spec, form({ base: 'login', password: 'wifi;;;;', country: 'US', state: 'New York', city: 'New York', mode: 'sticky', count: 3 }), fixedRng);
  assert.deepEqual(r.rows.map((x) => x.port), [9000, 9001, 9002]);
  assert.equal(r.rows[0].password, app.froxyPassword('wifi;;;;', { country: 'US', region: 'New York', city: 'New York' }));
  assert.equal(r.rows[0].username, 'login');
});

withApp('catproxies: standard, premium and mobile build what the connector builds', () => {
  const spec = PROVIDER_BY_ID.catproxies;
  const a = buildRows(spec, form({ base: 'cp1', pool: 'residential', country: 'US', state: 'Texas', mode: 'sticky', count: 1, named: 'abc', ttl: '' }), fixedRng);
  assert.equal(a.rows[0].username, app.catProxiesResiUsername('cp1', { country: 'US', state: 'Texas', city: '', session: 'abc', lifetimeMin: 30 }));
  assert.equal(a.rows[0].port, 10000);
  const p = buildRows(spec, form({ base: 'cp1', password: 'pw', pool: 'residential_premium', country: 'GB', city: 'London', mode: 'sticky', count: 1, named: 'abc', ttl: '60', extras: { region: 'eu' } }), fixedRng);
  assert.equal(p.rows[0].password, app.catProxiesPremiumPassword('pw', { country: 'GB', state: '', city: 'London', session: 'abc', lifetimeMin: 60 }));
  assert.equal(p.rows[0].host, 'eu.premium.catproxies.com');
  assert.equal(p.rows[0].port, 6012);
  const m = buildRows(spec, form({ base: 'cp1', pool: 'mobile', country: 'US', mode: 'sticky', count: 1, named: 'abc', ttl: '45' }), fixedRng);
  assert.equal(m.rows[0].username, app.catProxiesMobileUsername('cp1', { country: 'US', region: '', city: '', session: 'abc', ttlMin: 45 }));
  assert.equal(m.rows[0].port, 5000);
  const rot = buildRows(spec, form({ base: 'cp1', pool: 'residential', country: 'US' }), fixedRng);
  assert.equal(rot.rows[0].port, 9000);
  assert.equal(rot.rows[0].username, app.catProxiesResiUsername('cp1', { country: 'US', state: '', city: '', session: '', lifetimeMin: 30 }));
});

// ---- 3. the connectors' own checks ---------------------------------------------------------------

test('every provider has a gateway, a partner slug and notes', () => {
  assert.ok(PROVIDERS.length >= 20);
  const ids = new Set();
  for (const p of PROVIDERS) {
    assert.ok(!ids.has(p.id), `duplicate id ${p.id}`);
    ids.add(p.id);
    assert.match(p.partner, /^[a-z0-9-]+$/);
    const f = normalise(p, form({ pool: p.pools ? p.pools[0].id : '' }));
    const gw = p.gateway(f);
    assert.ok(gw.host && Number.isInteger(gw.port), p.id);
    assert.ok(protocolsOf(p, f).length >= 1, p.id);
    assert.ok(p.notes.length >= 1, p.id);
    assert.ok(p.example && typeof p.example.password === 'string', p.id);
  }
});

test('partner slugs are the ones on the public partners page', () => {
  const live = new Set('2extract airproxy anyip apify arnproxy bright-data buyv6 catproxies coronium databay dataimpulse decodo froxy gonzoproxy gsocks highproxies ip-burger ipfoxy iproxy-online iproyal live-proxies mangoproxy marsproxies massive mobileproxies-org mobileproxy-space mountproxies node4 nodemaven novada oxylabs packetstream proxidize proxies-sx proxmint proxy-bonanza proxy-seller proxy-solutions proxy302 proxy6 proxybrazil proxyempire proxyhat proxyudp rapidproxy resiprox scraperapi simply-proxies simplynode weproxy zokol zyte'.split(' '));
  for (const p of PROVIDERS) assert.ok(live.has(p.partner), `${p.id} -> /partners/${p.partner}`);
});

test('city without a country is refused where the app refuses it', () => {
  for (const id of ['oxylabs', 'decodo', 'bright-data']) {
    const r = buildRows(PROVIDER_BY_ID[id], form({ base: BASES[id], city: 'Paris' }), fixedRng);
    assert.ok(r.errors.includes('cityNeedsCountry'), id);
  }
});

test('state targeting is US only for decodo, bright data and apify', () => {
  assert.ok(buildRows(PROVIDER_BY_ID.decodo, form({ country: 'DE', state: 'Bavaria' }), fixedRng).errors.includes('stateUsOnly'));
  assert.ok(buildRows(PROVIDER_BY_ID['bright-data'], form({ base: BASES['bright-data'], country: 'DE', state: 'ny' }), fixedRng).errors.includes('stateUsOnly'));
  assert.ok(buildRows(PROVIDER_BY_ID.apify, form({ country: 'DE', state: 'CA' }), fixedRng).errors.includes('stateUsOnly'));
  assert.ok(buildRows(PROVIDER_BY_ID.apify, form({ country: 'US', state: 'California' }), fixedRng).errors.includes('usStateCode'));
  assert.deepEqual(buildRows(PROVIDER_BY_ID.apify, form({ country: 'US', state: 'CA' }), fixedRng).errors, []);
});

test('proxyhat and rapidproxy need a region or state before a city', () => {
  assert.ok(buildRows(PROVIDER_BY_ID.proxyhat, form({ base: 'ph-1', country: 'US', city: 'Miami' }), fixedRng).errors.includes('cityNeedsRegion'));
  assert.ok(buildRows(PROVIDER_BY_ID.rapidproxy, form({ country: 'US', city: 'Miami' }), fixedRng).errors.includes('cityNeedsState'));
});

test('countries are required where the connector requires one', () => {
  for (const id of ['live-proxies', 'proxies-sx', 'gonzoproxy']) {
    assert.ok(buildRows(PROVIDER_BY_ID[id], form({ base: BASES[id] }), fixedRng).errors.includes('countryRequired'), id);
  }
});

test('proxies.sx mobile runs in six countries and takes no state or city', () => {
  const spec = PROVIDER_BY_ID['proxies-sx'];
  assert.ok(buildRows(spec, form({ base: 'psx_a', pool: 'mobile', country: 'DE' }), fixedRng).errors.includes('mobileCountries'));
  assert.ok(buildRows(spec, form({ base: 'psx_a', pool: 'mobile', country: 'US', city: 'Miami' }), fixedRng).errors.includes('poolNoGeo'));
  assert.deepEqual(buildRows(spec, form({ base: 'psx_a', pool: 'residential', country: 'DE', city: 'Berlin' }), fixedRng).errors, []);
});

test('scraperapi refuses a sticky session with premium and keeps HTTP only', () => {
  const spec = PROVIDER_BY_ID.scraperapi;
  assert.ok(buildRows(spec, form({ pool: 'premium', mode: 'sticky', count: 2 }), fixedRng).errors.includes('stickyNoPremium'));
  const ok = buildRows(spec, form({ pool: 'standard', country: 'US', mode: 'sticky', count: 2, named: '100' }), fixedRng);
  assert.deepEqual(ok.rows.map((r) => r.username), ['scraperapi.country_code=us.session_number=100', 'scraperapi.country_code=us.session_number=101']);
  assert.deepEqual(protocolsOf(spec, {}), ['http']);
  assert.equal(ok.rows[0].password, 'PW');
});

test('weproxy is rotating only and builds one row', () => {
  const r = buildRows(PROVIDER_BY_ID.weproxy, form({ base: 'u', country: 'DE', city: 'Berlin', mode: 'sticky', count: 5, named: 'x' }), fixedRng);
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].username, 'u-package-residential-country-de-city-berlin');
});

test('databay refuses state and city outside the residential zone', () => {
  const spec = PROVIDER_BY_ID.databay;
  assert.ok(buildRows(spec, form({ pool: 'mobile', country: 'US', city: 'Miami' }), fixedRng).errors.includes('poolNoGeo'));
  assert.deepEqual(buildRows(spec, form({ pool: 'residential', country: 'US', city: 'Miami' }), fixedRng).errors, []);
});

test('massive isp takes no location, residential needs a country for a city', () => {
  const spec = PROVIDER_BY_ID.massive;
  assert.ok(buildRows(spec, form({ pool: 'isp', country: 'US' }), fixedRng).errors.includes('noGeoIsp'));
  assert.ok(buildRows(spec, form({ pool: 'residential', city: 'Miami' }), fixedRng).errors.includes('stateNeedsCountry'));
  const isp = buildRows(spec, form({ pool: 'isp', mode: 'sticky', count: 1 }), fixedRng);
  assert.equal(isp.rows[0].host, 'isp.joinmassive.com');
  assert.equal(isp.rows[0].port, 8000);
});

test('live proxies sticky rows use their own b2b-s servers and digit sessions', () => {
  const spec = PROVIDER_BY_ID['live-proxies'];
  const r = buildRows(spec, form({ base: 'LV00123', country: 'US', mode: 'sticky', count: 3 }), { ...fixedRng, n: 0 });
  assert.deepEqual(r.rows.map((x) => x.host), ['b2b-s1.liveproxies.io', 'b2b-s2.liveproxies.io', 'b2b-s3.liveproxies.io']);
  for (const row of r.rows) assert.match(row.username, /^LV00123-lv_us-\d{6}$/);
  assert.equal(new Set(r.rows.map((x) => x.sid)).size, 3);
  const socks = buildRows(spec, form({ base: 'LV00123', country: 'US', mode: 'sticky', count: 2, protocol: 'socks5' }), fixedRng);
  assert.deepEqual(socks.rows.map((x) => `${x.host}:${x.port}`), ['socks.liveproxies.io:1080', 'socks.liveproxies.io:1080']);
  assert.ok(buildRows(spec, form({ base: 'LV00123', country: 'US', mode: 'sticky', named: 'abc' }), fixedRng).errors.includes('digitsOnly'));
});

test('2extract refuses a country it does not list and a bad base', () => {
  const spec = PROVIDER_BY_ID['2extract'];
  assert.ok(buildRows(spec, form({ base: 'nope' }), fixedRng).errors.includes('baseFormat'));
  assert.ok(buildRows(spec, form({ base: BASES['2extract'], country: 'XX' }), fixedRng).errors.includes('countryNotListed'));
});

// ---- 4. sessions, counts and formats ---------------------------------------------------------------

test('How many makes that many distinct sticky sessions', () => {
  for (const spec of PROVIDERS) {
    if (spec.rotatingOnly || spec.sid.style === 'none' || spec.sid.style === 'ports') continue;
    const base = BASES[spec.id] || 'USER';
    const raw = form({ base, country: 'US', mode: 'sticky', count: 7, pool: spec.pools ? spec.pools[0].id : '' });
    const r = buildRows(spec, raw, undefined); // the real random source
    if (r.errors.length) continue;
    assert.equal(r.rows.length, 7, spec.id);
    assert.equal(new Set(r.rows.map((x) => x.username + '|' + x.password)).size, 7, `${spec.id} made a duplicate session`);
  }
});

test('rotating mode builds one row with no session', () => {
  const r = buildRows(PROVIDER_BY_ID.oxylabs, form({ base: 'u', country: 'US', count: 9 }), fixedRng);
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].username, 'customer-u-cc-US');
  assert.equal(r.rows[0].sid, '');
});

test('the count is clamped to 1 to 500 and to the provider maximum', () => {
  const o = buildRows(PROVIDER_BY_ID.oxylabs, form({ base: 'u', mode: 'sticky', count: 100000 }), fixedRng);
  assert.equal(o.rows.length, 500);
  const sx = buildRows(PROVIDER_BY_ID['proxies-sx'], form({ base: 'psx_a', country: 'US', pool: 'residential', mode: 'sticky', count: 400 }), fixedRng);
  assert.equal(sx.rows.length, 250);
  const z = buildRows(PROVIDER_BY_ID.oxylabs, form({ base: 'u', mode: 'sticky', count: 0 }), fixedRng);
  assert.equal(z.rows.length, 1);
});

test('a named session gets the row number like the app, from 1 or from 0', () => {
  const dat = buildRows(PROVIDER_BY_ID.databay, form({ base: 'u', mode: 'sticky', count: 2, named: 'job' }), fixedRng);
  assert.deepEqual(dat.rows.map((r) => r.sid), ['job1', 'job2']);
  const nm = buildRows(PROVIDER_BY_ID.nodemaven, form({ base: 'u', mode: 'sticky', count: 2, named: 'job' }), fixedRng);
  assert.deepEqual(nm.rows.map((r) => r.sid), ['job0', 'job1']);
  const one = buildRows(PROVIDER_BY_ID.databay, form({ base: 'u', mode: 'sticky', count: 1, named: 'job' }), fixedRng);
  assert.equal(one.rows[0].sid, 'job');
});

test('the output formats', () => {
  const row = { protocol: 'http', host: 'h.example', port: 8000, username: 'a b:c', password: 'p@ss/w' };
  assert.equal(formatRow(row, 'hpup'), 'h.example:8000:a b:c:p@ss/w');
  assert.equal(formatRow(row, 'upat'), 'a b:c:p@ss/w@h.example:8000');
  assert.equal(formatRow(row, 'url'), 'http://a%20b%3Ac:p%40ss%2Fw@h.example:8000');
  assert.equal(formatRow({ ...row, protocol: 'socks5', username: 'u', password: 'p' }, 'url'), 'socks5://u:p@h.example:8000');
});

test('a blank password becomes the word PASSWORD and a gateway override replaces the host and port', () => {
  const r = buildRows(PROVIDER_BY_ID.decodo, { base: 'u', country: 'US', host: 'eu.example.com', port: '7001' }, fixedRng);
  assert.equal(r.rows[0].password, 'PASSWORD');
  assert.equal(r.rows[0].host, 'eu.example.com');
  assert.equal(r.rows[0].port, 7001);
});

test('the protocol follows the provider', () => {
  assert.equal(buildRows(PROVIDER_BY_ID.oxylabs, form({ base: 'u', protocol: 'socks5' }), fixedRng).rows[0].protocol, 'socks5');
  assert.equal(buildRows(PROVIDER_BY_ID['ip-burger'], form({ base: 'u', protocol: 'socks5' }), fixedRng).rows[0].protocol, 'http');
  assert.equal(buildRows(PROVIDER_BY_ID['simply-proxies'], form({ base: 'u' }), fixedRng).rows[0].port, 6890);
  assert.equal(buildRows(PROVIDER_BY_ID.nodemaven, form({ base: 'u', protocol: 'socks5' }), fixedRng).rows[0].port, 1080);
  assert.equal(buildRows(PROVIDER_BY_ID.packetstream, form({ base: 'u', protocol: 'https' }), fixedRng).rows[0].port, 31111);
});

test('the country list is plain two-letter codes', () => {
  for (const c of COUNTRY_CODES) assert.match(c, /^[A-Z]{2}$/);
  assert.equal(new Set(COUNTRY_CODES).size, COUNTRY_CODES.length);
});

test('a missing base username is an error, a missing password is not', () => {
  assert.deepEqual(buildRows(PROVIDER_BY_ID.oxylabs, form({ base: '' }), fixedRng).errors, ['baseRequired']);
  assert.deepEqual(validate(PROVIDER_BY_ID.apify, normalise(PROVIDER_BY_ID.apify, form({ base: '', password: '' }))), []);
});
