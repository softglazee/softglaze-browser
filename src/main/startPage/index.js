'use strict';
// The page a profile opens on (Settings > On startup > "detection"). Laid out like the start pages of
// AdsPower / GoLogin profiles: who this profile is, the IP it goes out from, whether the browser agrees
// with that IP (time zone, language, WebRTC), what websites can read, outside checkers, and the
// SoftGlaze free tools. Look and type follow browser.softglaze.com (ground #07090f, brand blue #2b7fff,
// IBM Plex Sans / Sora / JetBrains Mono, 4-10 px corners).
//
// The page is a local file and must not load anything from the network for itself: fonts and the logo
// are inlined (every request from a profile goes through its proxy and is visible to the exit). The only
// network calls are the IP lookups, which are the point of the page.

const fs = require('node:fs');
const path = require('node:path');

const ASSET_DIR = path.join(__dirname, 'assets');
const SITE = 'https://browser.softglaze.com';

// Same order, names and one-line texts as the site's /tools hub (src/data/free-tools.ts + en.json).
const FREE_TOOLS = [
  { slug: 'fingerprint-check', name: 'Browser fingerprint test', desc: 'See what a website can read from your browser: IP, time zone, WebRTC, screen and more.' },
  { slug: 'proxy-converter', name: 'Proxy list converter', desc: 'Turn any mix of proxy formats into one clean list in the format you need.' },
  { slug: 'proxy-username-builder', name: 'Proxy username builder', desc: 'Build the exact login for gateway proxy providers: country, city and sticky session.' },
  { slug: 'cookie-converter', name: 'Cookie converter', desc: 'Convert cookies between Netscape cookies.txt and JSON, and filter by domain.' },
  { slug: 'mcp-config', name: 'MCP config generator', desc: 'Copy the exact MCP server config for Cursor, Claude Code, VS Code and more.' },
  { slug: '2fa', name: '2FA code generator', desc: 'Get live TOTP codes from a secret key or otpauth link, with a countdown.' },
  { slug: 'user-agent', name: 'User agent parser', desc: 'Read the user agent and Client Hints, and see where they disagree.' },
  { slug: 'proxy-cost', name: 'Proxy cost calculator', desc: 'Work out the monthly proxy traffic of your profiles and what it costs per GB.' },
  { slug: 'timezone-matcher', name: 'Timezone and language matcher', desc: 'See the timezone, languages and formats a browser in any country should report.' },
  { slug: 'profile-csv', name: 'Bulk profile CSV builder', desc: 'Build a CSV to import browser profiles in bulk into SoftGlaze Browser.' }
];

const CHECKERS = [
  { name: 'BrowserScan', url: 'https://www.browserscan.net/', note: 'Authenticity score and bot test' },
  { name: 'Pixelscan', url: 'https://pixelscan.net/fingerprint-check', note: 'Consistency and masking check' },
  { name: 'BrowserLeaks', url: 'https://browserleaks.com/', note: 'IP, WebRTC, DNS and canvas leaks' },
  { name: 'CreepJS', url: 'https://abrahamjuliot.github.io/creepjs/', note: 'Lies and headless signals' },
  { name: 'Whoer', url: 'https://whoer.net/', note: 'IP anonymity and DNS' }
];

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

let assetCache = null;
function assets() {
  if (assetCache) return assetCache;
  const b64 = (name) => {
    try { return fs.readFileSync(path.join(ASSET_DIR, name)).toString('base64'); } catch (e) { return ''; }
  };
  const font = (family, weight, file) => {
    const data = b64(file);
    return data ? `@font-face{font-family:"${family}";font-style:normal;font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${data}) format("woff2")}` : '';
  };
  assetCache = {
    fonts: [
      font('IBM Plex Sans', 400, 'ibm-plex-sans-latin-400-normal.woff2'),
      font('IBM Plex Sans', 500, 'ibm-plex-sans-latin-500-normal.woff2'),
      font('IBM Plex Sans', 600, 'ibm-plex-sans-latin-600-normal.woff2'),
      font('Sora', 600, 'sora-latin-600-normal.woff2'),
      font('Sora', 700, 'sora-latin-700-normal.woff2'),
      font('JetBrains Mono', 400, 'jetbrains-mono-latin-400-normal.woff2')
    ].join(''),
    logo: b64('softglaze-browser-logo-white.png')
  };
  return assetCache;
}

const CSS = `
:root{color-scheme:dark;--ground:#07090f;--tint:#0b0e17;--panel:#0f1320;--elevated:#151a28;--ink:#e9edf5;--muted:#a3acbf;--dim:#8b95a9;
--line:rgb(255 255 255/.08);--line-strong:rgb(255 255 255/.15);--brand:#2b7fff;--signal:#5c9bff;--action:#155dfc;--brand-soft:rgb(43 127 255/.16);
--live:#34d399;--live-soft:rgb(52 211 153/.12);--warn:#fbbf24;--warn-soft:rgb(251 191 36/.12);--fault:#f87171;--fault-soft:rgb(248 113 113/.12);
--sans:"IBM Plex Sans",ui-sans-serif,system-ui,"Segoe UI",sans-serif;--display:"Sora","IBM Plex Sans",ui-sans-serif,system-ui,sans-serif;
--mono:"JetBrains Mono",ui-monospace,"Cascadia Mono",monospace}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--ground);color:var(--ink);font:400 15px/1.6 var(--sans)}
a{color:inherit;text-decoration:none}
h1,h2,h3{font-family:var(--display);margin:0;letter-spacing:-.01em}
p{margin:0;text-wrap:pretty}
.wrap{width:100%;max-width:1200px;margin:0 auto;padding-inline:16px}
.top{border-bottom:1px solid var(--line);background:var(--tint)}
.top .wrap{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:60px;flex-wrap:wrap;padding-block:10px}
.logo{display:flex;align-items:center;gap:12px;min-width:0}
.logo img{height:26px;width:auto;display:block}
.logo span{color:var(--dim);font-size:13px;padding-left:12px;border-left:1px solid var(--line);white-space:nowrap}
.who{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px}
.who b{font:600 14px var(--display);color:var(--ink)}
.tag{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 8px;border-radius:4px;border:1px solid var(--line-strong);color:var(--muted);font:400 12px var(--mono)}
.main{padding-top:20px;padding-bottom:8px;display:grid;gap:16px}
.panel{background:var(--panel);border:1px solid var(--line);border-radius:8px;display:flex;flex-direction:column}
.panel-h{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 12px;padding:14px 16px;border-bottom:1px solid var(--line)}
.panel-h h2{font-size:15px;font-weight:600}
.panel-h small{color:var(--dim);font-size:12px}
.panel-b{padding:16px}
.hero{display:grid;gap:16px}
.ip{font:400 clamp(26px,5vw,38px)/1.15 var(--mono);color:var(--ink);word-break:break-all;margin:2px 0 6px}
.place{color:var(--muted);font-size:15px}
.facts{display:grid;grid-template-columns:1fr 1fr;margin:16px 0 0;border:1px solid var(--line);border-radius:6px}
.fact{padding:10px 12px;border-bottom:1px solid var(--line);min-width:0}
.fact:nth-child(odd){border-right:1px solid var(--line)}
.fact.wide{grid-column:1/-1;border-right:0;border-bottom:0}
.fact.wide dd{font:400 13px/1.5 var(--mono);color:var(--muted);word-break:break-all}
.fact dt{color:var(--dim);font-size:12px}
.fact dd{margin:2px 0 0;font-size:14px;overflow-wrap:anywhere}
.state{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 8px;border-radius:4px;font-size:12px;font-weight:500;background:var(--elevated);color:var(--muted)}
.state::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
.state.ok{background:var(--live-soft);color:var(--live)}
.state.warn{background:var(--warn-soft);color:var(--warn)}
.state.bad{background:var(--fault-soft);color:var(--fault)}
.checks{list-style:none;margin:0;padding:0}
.checks li{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:11px 16px;border-bottom:1px solid var(--line)}
.checks li:last-child{border-bottom:0}
.checks .t{font-size:14px}
.checks .d{display:block;color:var(--dim);font-size:12px;margin-top:2px;overflow-wrap:anywhere}
.checks .state{flex-shrink:0}
.fp{display:grid;grid-template-columns:1fr;margin:0}
.fp div{display:grid;grid-template-columns:120px 1fr;gap:12px;padding:10px 16px;border-bottom:1px solid var(--line);min-width:0}
.fp dt{color:var(--dim);font-size:13px}
.fp dd{margin:0;font-size:13px;overflow-wrap:anywhere}
.fp dd.mono{font:400 12px/1.6 var(--mono);color:var(--muted)}
.links{display:flex;flex-wrap:wrap;gap:8px}
.btn{display:inline-flex;align-items:center;gap:8px;height:36px;padding:0 14px;border-radius:6px;border:1px solid var(--line-strong);background:var(--elevated);color:var(--ink);font-size:13px;font-weight:500}
.btn:hover{border-color:var(--brand);color:#fff}
.btn .arr{color:var(--dim)}
.cells{display:grid;grid-template-columns:1fr;gap:1px;background:var(--line)}
.cell{display:flex;flex-direction:column;gap:2px;background:var(--panel);padding:12px 16px;min-width:0}
.cell:hover{background:var(--elevated)}
.cell b{font:600 14px var(--display);display:flex;justify-content:space-between;gap:8px}
.cell b span{color:var(--signal);font-family:var(--sans);font-weight:500}
.cell span{color:var(--muted);font-size:12px;overflow-wrap:anywhere}
.panel>.cells:last-child,.panel>.tools:last-child{border-radius:0 0 8px 8px;overflow:hidden}
.tools{display:grid;grid-template-columns:1fr;gap:1px;background:var(--line);border-top:1px solid var(--line)}
.tool{display:block;background:var(--panel);padding:14px 16px}
.tool:hover{background:var(--elevated)}
.tool h3{font-size:14px;font-weight:600;display:flex;justify-content:space-between;gap:8px}
.tool h3 span{color:var(--signal);font-family:var(--sans);font-weight:500}
.tool p{color:var(--muted);font-size:13px;margin-top:4px}
.foot{border-top:1px solid var(--line);margin-top:16px}
.foot .wrap{display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px 24px;padding-block:16px;color:var(--dim);font-size:12px}
.foot a{color:var(--muted)}
.foot a:hover{color:var(--ink)}
@media (min-width:768px){
  .wrap{padding-inline:24px}
  .hero{grid-template-columns:1.15fr 1fr}
  .facts{grid-template-columns:repeat(3,1fr)}
  .fact:nth-child(odd){border-right:0}
  .fact:not(.wide):not(:nth-child(3n)){border-right:1px solid var(--line)}
  .fp{grid-template-columns:1fr 1fr}
  .fp div:nth-child(odd){border-right:1px solid var(--line)}
  .tools{grid-template-columns:1fr 1fr}
  .cells{grid-template-columns:repeat(auto-fit,minmax(180px,1fr))}
}
@media (min-width:1100px){.fp div{grid-template-columns:140px 1fr}}
`;

// Runs in the page. Reads what websites can read and compares it with the IP the profile goes out from.
function pageScript(seed) {
  /* eslint-disable no-var */
  var $ = function (id) { return document.getElementById(id); };
  var setText = function (id, v) { var el = $(id); if (el && v != null && v !== '') el.textContent = v; };
  var setState = function (id, cls, label, detail) {
    var el = $(id); if (!el) return;
    el.className = 'state ' + cls; el.textContent = label;
    var d = $(id + '-d'); if (d && detail != null) d.textContent = detail;
  };
  var tz = ''; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {}
  var lang = navigator.language || '';
  setText('f-ua', navigator.userAgent);
  setText('f-platform', navigator.platform);
  setText('f-lang', (navigator.languages || [lang]).join(', '));
  setText('f-tz', tz);
  setText('f-cpu', navigator.hardwareConcurrency ? navigator.hardwareConcurrency + ' threads' : 'n/a');
  setText('f-mem', navigator.deviceMemory ? navigator.deviceMemory + ' GB' : 'n/a');
  setText('f-screen', screen.width + ' x ' + screen.height + ', available ' + screen.availWidth + ' x ' + screen.availHeight + ', ratio ' + (window.devicePixelRatio || 1));
  setText('f-dnt', navigator.doNotTrack === '1' ? 'On' : 'Off');
  try {
    var c = document.createElement('canvas'); var gl = c.getContext('webgl') || c.getContext('experimental-webgl');
    var dbg = gl && gl.getExtension('WEBGL_debug_renderer_info');
    setText('f-glv', dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : 'n/a');
    setText('f-gpu', dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'n/a');
  } catch (e) { setText('f-gpu', 'n/a'); }
  try {
    var cc = document.createElement('canvas'); cc.width = 220; cc.height = 40; var cx = cc.getContext('2d');
    cx.textBaseline = 'top'; cx.font = '14px Arial'; cx.fillStyle = '#069'; cx.fillText('SoftGlaze Browser 0123', 2, 2);
    var data = cc.toDataURL(), h = 0; for (var i = 0; i < data.length; i++) { h = (h * 31 + data.charCodeAt(i)) >>> 0; }
    setText('f-canvas', ('0000000' + h.toString(16)).slice(-8));
  } catch (e) { setText('f-canvas', 'n/a'); }

  // Automation flag: a real browser reports false.
  if (navigator.webdriver) setState('c-auto', 'bad', 'Visible', 'navigator.webdriver is true');
  else setState('c-auto', 'ok', 'Hidden', 'navigator.webdriver is false, as in a normal browser');

  // WebRTC must not reveal an address other than the proxy's.
  try {
    var pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }), ips = {};
    pc.onicecandidate = function (e) {
      if (e && e.candidate && e.candidate.candidate) { var m = /([0-9]{1,3}(?:\.[0-9]{1,3}){3})/.exec(e.candidate.candidate); if (m) ips[m[1]] = 1; }
    };
    pc.createDataChannel('x'); pc.createOffer().then(function (o) { return pc.setLocalDescription(o); }).catch(function () {});
    setTimeout(function () {
      var list = Object.keys(ips);
      setText('f-rtc', list.length ? list.join(', ') : 'No address exposed');
      window.__sgRtc = list; compare();
      try { pc.close(); } catch (e) {}
    }, 2500);
  } catch (e) { setText('f-rtc', 'WebRTC off'); window.__sgRtc = []; }

  var ipInfo = { ip: seed.ip, country: seed.country, cc: seed.cc, region: seed.region, city: seed.city, isp: seed.isp, tz: seed.tz };
  function render() {
    if (ipInfo.ip) { setText('ip', ipInfo.ip); }
    setText('place', [ipInfo.country, ipInfo.region, ipInfo.city].filter(Boolean).join(', ') || 'Location unknown');
    setText('x-isp', ipInfo.isp || 'Unknown');
    setText('x-tz', ipInfo.tz || 'Unknown');
    setText('x-country', ipInfo.country || 'Unknown');
    setText('x-region', ipInfo.region || 'Unknown');
    setText('x-city', ipInfo.city || 'Unknown');
    setText('x-cc', ipInfo.cc || 'Unknown');
    compare();
  }
  function compare() {
    if (ipInfo.ip) setState('c-proxy', 'ok', 'Connected', 'Exit IP ' + ipInfo.ip + (ipInfo.cc ? ' (' + ipInfo.cc + ')' : ''));
    if (ipInfo.tz) {
      if (tz === ipInfo.tz) setState('c-tz', 'ok', 'Matches', 'Browser ' + tz + ', IP ' + ipInfo.tz);
      else setState('c-tz', 'warn', 'Differs', 'Browser ' + tz + ', IP ' + ipInfo.tz);
    }
    if (ipInfo.cc) {
      var region = (lang.split('-')[1] || '').toUpperCase();
      if (region === ipInfo.cc.toUpperCase()) setState('c-lang', 'ok', 'Matches', lang + ' fits an IP in ' + ipInfo.cc);
      else setState('c-lang', 'warn', 'Check', lang + ' with an IP in ' + ipInfo.cc);
    }
    if (window.__sgRtc) {
      var leak = window.__sgRtc.filter(function (a) { return a !== ipInfo.ip && !/^0\./.test(a); });
      if (!window.__sgRtc.length) setState('c-rtc', 'ok', 'No leak', 'WebRTC shows no address');
      else if (!leak.length) setState('c-rtc', 'ok', 'Proxy IP', 'WebRTC shows only the proxy address');
      else setState('c-rtc', 'bad', 'Leak', 'WebRTC shows ' + leak.join(', '));
    }
  }
  render();
  var fail = function () {
    if (!ipInfo.ip) { setText('ip', 'No connection'); setState('c-proxy', 'bad', 'Failed', 'The IP lookup did not answer. Check the proxy.'); }
  };
  fetch('http://ip-api.com/json/?fields=status,country,countryCode,regionName,city,isp,timezone,query', { cache: 'no-store' })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (!d || d.status !== 'success') throw new Error('lookup');
      ipInfo = { ip: d.query, country: d.country, cc: d.countryCode, region: d.regionName, city: d.city, isp: d.isp, tz: d.timezone };
      render();
    })
    .catch(function () {
      return fetch('https://ipwho.is/', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) {
        if (!d || d.success === false) throw new Error('lookup');
        ipInfo = { ip: d.ip, country: d.country, cc: d.country_code, region: d.region, city: d.city, isp: d.connection && d.connection.isp, tz: d.timezone && d.timezone.id };
        render();
      });
    })
    .catch(fail);

  // Links open in a new tab through the app (proxy login set before the first request); fingerprint-
  // chromium strips the CDP binding, so fall back to a plain new tab, then to this tab.
  var as = document.querySelectorAll('a[data-open]');
  for (var k = 0; k < as.length; k++) {
    as[k].addEventListener('click', function (e) {
      var href = this.href; if (!href) return;
      var plain = function () { try { if (window.open(href, '_blank')) return; } catch (_) {} try { location.href = href; } catch (_) {} };
      if (typeof window.__sgBridge !== 'function') return;
      try { var p = window.__sgBridge('__sgzOpenTab', href); e.preventDefault(); if (p && typeof p.catch === 'function') p.catch(plain); }
      catch (_) { e.preventDefault(); plain(); }
    });
  }
  /* eslint-enable no-var */
}


// profileData: { title, profileId, proxyLabel, geo (ip-api shape or null), startPageLinks, appVersion }
function renderStartPage(profileData = {}) {
  const a = assets();
  const title = escapeHtml(profileData.title || 'Profile');
  const profileId = escapeHtml(profileData.profileId == null ? '' : profileData.profileId);
  const proxyLabel = escapeHtml(profileData.proxyLabel || 'No proxy');
  const geo = profileData.geo || null;
  const seed = {
    ip: geo && geo.query ? String(geo.query) : '',
    country: geo && geo.country ? String(geo.country) : '',
    cc: geo && geo.countryCode ? String(geo.countryCode) : '',
    region: geo && geo.regionName ? String(geo.regionName) : '',
    city: geo && geo.city ? String(geo.city) : '',
    isp: geo && geo.isp ? String(geo.isp) : '',
    tz: geo && geo.timezone ? String(geo.timezone) : ''
  };
  const started = new Date();
  const startedText = escapeHtml(started.toISOString().replace('T', ' ').slice(0, 16) + ' UTC');
  const version = profileData.appVersion ? ` ${escapeHtml(profileData.appVersion)}` : '';
  const custom = (Array.isArray(profileData.startPageLinks) ? profileData.startPageLinks : [])
    .filter((l) => l && /^https?:\/\//i.test(String(l.url || '').trim()))
    .map((l) => { const u = String(l.url).trim(); let host = u; try { host = new URL(u).hostname; } catch (e) { /* keep */ } return `<a class="cell" data-open href="${escapeHtml(u)}"><b>${escapeHtml((l.label && String(l.label)) || host)} <span aria-hidden="true">&#8599;</span></b><span>${escapeHtml(host)}</span></a>`; })
    .join('');
  const tools = FREE_TOOLS.map((t) => `<a class="tool" data-open href="${SITE}/tools/${t.slug}/"><h3>${escapeHtml(t.name)} <span aria-hidden="true">&#8599;</span></h3><p>${escapeHtml(t.desc)}</p></a>`).join('');
  const cell = (url, name, note) => `<a class="cell" data-open href="${escapeHtml(url)}"><b>${escapeHtml(name)} <span aria-hidden="true">&#8599;</span></b>${note ? `<span>${escapeHtml(note)}</span>` : ''}</a>`;
  const checkers = CHECKERS.map((c) => cell(c.url, c.name, c.note)).join('');
  const seedPlace = escapeHtml([seed.country, seed.region, seed.city].filter(Boolean).join(', '));
  // JSON in a script tag: escape < so a value can never close the tag.
  const seedJson = JSON.stringify(seed).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} - SoftGlaze Browser</title>
<style>${a.fonts}${CSS}</style></head>
<body>
<header class="top"><div class="wrap">
  <div class="logo">${a.logo ? `<img src="data:image/png;base64,${a.logo}" alt="SoftGlaze" width="134" height="26">` : '<b>SoftGlaze</b>'}<span>Profile start page</span></div>
  <div class="who"><b>${title}</b><span class="tag">ID ${profileId}</span><span class="tag">${proxyLabel}</span></div>
</div></header>
<main class="wrap main">
  <section class="hero" aria-label="Connection">
    <div class="panel">
      <div class="panel-h"><h2>Connection</h2><small>Read through this profile's proxy</small></div>
      <div class="panel-b">
        <p class="ip" id="ip">${escapeHtml(seed.ip) || 'Checking IP'}</p>
        <p class="place" id="place">${seedPlace || 'Looking up the location'}</p>
        <dl class="facts">
          <div class="fact"><dt>Country</dt><dd id="x-country">${escapeHtml(seed.country) || 'Checking'}</dd></div>
          <div class="fact"><dt>Region</dt><dd id="x-region">${escapeHtml(seed.region) || 'Checking'}</dd></div>
          <div class="fact"><dt>City</dt><dd id="x-city">${escapeHtml(seed.city) || 'Checking'}</dd></div>
          <div class="fact"><dt>ISP</dt><dd id="x-isp">${escapeHtml(seed.isp) || 'Checking'}</dd></div>
          <div class="fact"><dt>IP time zone</dt><dd id="x-tz">${escapeHtml(seed.tz) || 'Checking'}</dd></div>
          <div class="fact"><dt>Country code</dt><dd id="x-cc">${escapeHtml(seed.cc) || 'Checking'}</dd></div>
          <div class="fact wide"><dt>Proxy</dt><dd>${proxyLabel}</dd></div>
        </dl>
      </div>
    </div>
    <div class="panel">
      <div class="panel-h"><h2>Consistency checks</h2><small>Started ${startedText}</small></div>
      <ul class="checks">
        <li><span><span class="t">Proxy connection</span><span class="d" id="c-proxy-d">Waiting for the IP lookup</span></span><span class="state" id="c-proxy">Checking</span></li>
        <li><span><span class="t">Time zone fits the IP</span><span class="d" id="c-tz-d">Compared once the IP is known</span></span><span class="state" id="c-tz">Checking</span></li>
        <li><span><span class="t">Language fits the IP country</span><span class="d" id="c-lang-d">Compared once the IP is known</span></span><span class="state" id="c-lang">Checking</span></li>
        <li><span><span class="t">WebRTC address</span><span class="d" id="c-rtc-d">Probing</span></span><span class="state" id="c-rtc">Checking</span></li>
        <li><span><span class="t">Automation flag</span><span class="d" id="c-auto-d">Reading</span></span><span class="state" id="c-auto">Checking</span></li>
      </ul>
    </div>
  </section>
  <section class="panel" aria-labelledby="fp-h">
    <div class="panel-h"><h2 id="fp-h">What websites can read</h2><small>Live values from this browser</small></div>
    <dl class="fp">
      <div><dt>User agent</dt><dd class="mono" id="f-ua"></dd></div>
      <div><dt>Platform</dt><dd id="f-platform"></dd></div>
      <div><dt>Languages</dt><dd id="f-lang"></dd></div>
      <div><dt>Time zone</dt><dd id="f-tz"></dd></div>
      <div><dt>CPU</dt><dd id="f-cpu"></dd></div>
      <div><dt>Memory</dt><dd id="f-mem"></dd></div>
      <div><dt>Screen</dt><dd id="f-screen"></dd></div>
      <div><dt>Do Not Track</dt><dd id="f-dnt"></dd></div>
      <div><dt>WebGL vendor</dt><dd id="f-glv"></dd></div>
      <div><dt>WebGL renderer</dt><dd class="mono" id="f-gpu"></dd></div>
      <div><dt>Canvas hash</dt><dd class="mono" id="f-canvas"></dd></div>
      <div><dt>WebRTC</dt><dd id="f-rtc">Probing</dd></div>
    </dl>
  </section>
  <section class="panel" aria-labelledby="ck-h">
    <div class="panel-h"><h2 id="ck-h">Check this profile on outside sites</h2><small>Each opens in a new tab</small></div>
    <nav class="cells" aria-label="Outside checkers">${checkers}</nav>
  </section>
  ${custom ? `<section class="panel" aria-labelledby="my-h"><div class="panel-h"><h2 id="my-h">Your start links</h2></div><nav class="cells" aria-label="Your start links">${custom}</nav></section>` : ''}
  <section class="panel" aria-labelledby="tl-h">
    <div class="panel-h"><h2 id="tl-h">Free tools</h2><a class="btn" data-open href="${SITE}/tools/">All tools <span class="arr" aria-hidden="true">&#8599;</span></a></div>
    <nav class="tools" aria-label="SoftGlaze free tools">${tools}</nav>
  </section>
</main>
<footer class="foot"><div class="wrap">
  <span>SoftGlaze Browser${version}. Developed by SoftGlaze LLC and Azhar Ali.</span>
  <span><a data-open href="${SITE}/">browser.softglaze.com</a></span>
</div></footer>
<script>(${pageScript.toString()})(${seedJson});</script>
</body></html>`;
}

module.exports = { renderStartPage, FREE_TOOLS, CHECKERS, escapeHtml };
