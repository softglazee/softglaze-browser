'use strict';
// The page a profile opens on (Settings > On startup > "detection"). Laid out like the start pages of
// AdsPower / GoLogin profiles: a world-map hero with the exit IP and its full area address, outside
// checkers right under it, then consistency checks, connection details, what websites can read and the
// SoftGlaze free tools. Look and type follow browser.softglaze.com (brand blue #2b7fff, IBM Plex Sans /
// Sora / JetBrains Mono, 4-10 px corners), in light, dark or the device's own theme (switch in the header).
//
// The page is a local file and must not load anything from the network for itself: fonts, logos and the
// map are inlined (every request from a profile goes through its proxy and is visible to the exit). The
// only network calls are the IP lookups, which are the point of the page. The map marks only where the
// proxy exits, never where the computer is.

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

// Map: equirectangular, latitude 78 N to 58 S (Natural Earth 110m land, public domain, as a dot grid).
const MAP_W = 1440;
const MAP_H = 520;
const LAT_TOP = 78;
const LAT_BOTTOM = -58;
const mapX = (lon) => (Number(lon) + 180) / 360 * MAP_W;
const mapY = (lat) => (LAT_TOP - Number(lat)) / (LAT_TOP - LAT_BOTTOM) * MAP_H;

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

let assetCache = null;
function assets() {
  if (assetCache) return assetCache;
  const read = (name) => { try { return fs.readFileSync(path.join(ASSET_DIR, name)); } catch (e) { return null; } };
  const b64 = (name) => { const b = read(name); return b ? b.toString('base64') : ''; };
  const font = (family, weight, file) => {
    const data = b64(file);
    return data ? `@font-face{font-family:"${family}";font-style:normal;font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${data}) format("woff2")}` : '';
  };
  let dots = [];
  try { dots = JSON.parse(String(read('world-dots.json') || '[]')); } catch (e) { dots = []; }
  assetCache = {
    fonts: [
      font('IBM Plex Sans', 400, 'ibm-plex-sans-latin-400-normal.woff2'),
      font('IBM Plex Sans', 500, 'ibm-plex-sans-latin-500-normal.woff2'),
      font('IBM Plex Sans', 600, 'ibm-plex-sans-latin-600-normal.woff2'),
      font('Sora', 600, 'sora-latin-600-normal.woff2'),
      font('Sora', 700, 'sora-latin-700-normal.woff2'),
      font('JetBrains Mono', 400, 'jetbrains-mono-latin-400-normal.woff2'),
      font('JetBrains Mono', 700, 'jetbrains-mono-latin-700-normal.woff2')
    ].join(''),
    logoWhite: b64('softglaze-browser-logo-white.png'),
    logoInk: b64('softglaze-browser-logo-ink.png'),
    mapDots: dots.map(([lon, lat]) => `<circle cx="${mapX(lon).toFixed(1)}" cy="${mapY(lat).toFixed(1)}" r="2.6"/>`).join('')
  };
  return assetCache;
}

const CSS = `
:root{color-scheme:light dark}
:root[data-theme=light]{color-scheme:light}
:root[data-theme=dark]{color-scheme:dark}
:root{--ground:light-dark(#f5f7fb,#07090f);--tint:light-dark(#eef3fb,#060a14);--panel:light-dark(#ffffff,#0f1320);--elevated:light-dark(#eef2f8,#151a28);
--ink:light-dark(#0b1324,#e9edf5);--muted:light-dark(#475366,#a3acbf);--dim:light-dark(#5a6679,#8b95a9);
--line:light-dark(rgb(11 19 36/.1),rgb(255 255 255/.08));--line-strong:light-dark(rgb(11 19 36/.18),rgb(255 255 255/.15));
--brand:#2b7fff;--signal:light-dark(#155dfc,#5c9bff);--action:#155dfc;
--live:light-dark(#047857,#34d399);--live-soft:light-dark(rgb(4 120 87/.08),rgb(52 211 153/.12));
--warn:light-dark(#a14a06,#fbbf24);--warn-soft:light-dark(rgb(180 83 9/.08),rgb(251 191 36/.12));
--fault:light-dark(#b91c1c,#f87171);--fault-soft:light-dark(rgb(185 28 28/.07),rgb(248 113 113/.12));
--sans:"IBM Plex Sans",ui-sans-serif,system-ui,"Segoe UI",sans-serif;--display:"Sora","IBM Plex Sans",ui-sans-serif,system-ui,sans-serif;
--mono:"JetBrains Mono",ui-monospace,"Cascadia Mono",monospace}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--ground);color:var(--ink);font:400 15px/1.6 var(--sans)}
a{color:inherit;text-decoration:none}
h1,h2,h3{font-family:var(--display);margin:0;letter-spacing:-.01em}
p{margin:0;text-wrap:pretty}
.wrap{width:100%;max-width:1200px;margin:0 auto;padding-inline:16px}
.top{border-bottom:1px solid var(--line);background:var(--panel)}
.top .wrap{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:58px;flex-wrap:wrap;padding-block:8px}
.logo{display:flex;align-items:center;gap:12px;min-width:0}
.logo img{height:24px;width:auto;display:block}
.logo .ink{display:none}
:root[data-theme=light] .logo .white{display:none}:root[data-theme=light] .logo .ink{display:block}
@media (prefers-color-scheme:light){:root:not([data-theme=dark]) .logo .white{display:none}:root:not([data-theme=dark]) .logo .ink{display:block}}
.logo span{color:var(--dim);font-size:13px;padding-left:12px;border-left:1px solid var(--line);white-space:nowrap}
.who{display:flex;align-items:center;gap:8px 10px;flex-wrap:wrap;font-size:13px}
.who b{font:600 14px var(--display)}
.tag{display:inline-flex;align-items:center;height:24px;padding:0 8px;border-radius:4px;border:1px solid var(--line-strong);color:var(--muted);font:400 12px var(--mono)}
.theme{display:inline-flex;border:1px solid var(--line-strong);border-radius:6px;overflow:hidden}
.theme button{font:500 12px var(--sans);background:none;border:0;color:var(--muted);padding:4px 10px;cursor:pointer}
.theme button[aria-pressed=true]{background:var(--elevated);color:var(--ink);font-weight:600}
.hero{position:relative;overflow:hidden;background:var(--tint);border-bottom:1px solid var(--line)}
.hero svg{position:absolute;inset:0;width:100%;height:100%}
.hero .dots circle{fill:light-dark(rgb(11 19 36/.16),rgb(160 180 220/.22))}
.hero .glow{fill:var(--brand);filter:url(#sgBlur)}
.hero .pin{fill:#fff;stroke:var(--brand);stroke-width:3}
.hero .ring{fill:none;stroke:var(--brand)}
.hero::after{content:"";position:absolute;inset:0;background:radial-gradient(ellipse 30% 42% at 50% 50%,light-dark(rgb(238 243 251/.86),rgb(6 10 20/.78)) 30%,transparent 80%);pointer-events:none}
.hero-in{position:relative;z-index:1;text-align:center;padding:28px 16px 44px;max-width:960px;margin:0 auto}
.pchip{display:inline-flex;align-items:center;gap:8px;max-width:100%;min-height:30px;padding:4px 12px;border-radius:4px;border:1px solid var(--line-strong);background:color-mix(in srgb,var(--panel) 85%,transparent);font:700 13px var(--mono);overflow-wrap:anywhere}
.pchip i{width:7px;height:7px;border-radius:50%;background:var(--live);flex-shrink:0}
.pchip.off i{background:var(--fault)}
.pline{display:flex;align-items:center;justify-content:center;gap:8px;flex-wrap:wrap}
.recheck{display:inline-grid;place-items:center;width:30px;height:30px;border-radius:4px;border:1px solid var(--line-strong);background:color-mix(in srgb,var(--panel) 85%,transparent);color:var(--ink);cursor:pointer;padding:0}
.recheck:hover{border-color:var(--brand);color:var(--signal)}
.recheck:focus-visible{outline:2px solid var(--brand);outline-offset:2px}
.recheck svg{width:15px;height:15px;position:static}
.recheck.busy svg{animation:sgspin .8s linear infinite}
@keyframes sgspin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.recheck.busy svg{animation:none}}
.checked{display:block;margin-top:6px;color:var(--dim);font-size:12px}
.ip.changed{color:var(--signal)}
.ip{font:400 clamp(32px,6.5vw,58px)/1.05 var(--mono);letter-spacing:-.02em;margin:12px 0 8px;word-break:break-all}
.loc{font:600 clamp(16px,2.4vw,20px)/1.4 var(--display)}
.cc{display:inline-block;font:700 12px var(--mono);padding:1px 6px;border:1px solid var(--line-strong);border-radius:4px;margin-right:8px;vertical-align:2px}
.addr{margin-top:6px;color:var(--muted);font-size:14px}
.meta{display:flex;flex-wrap:wrap;justify-content:center;gap:4px 18px;margin-top:10px;color:var(--muted);font-size:13px}
.meta b{color:var(--ink);font-weight:500}
.under{position:relative;z-index:2;margin-top:-22px}
.cells{display:grid;grid-template-columns:1fr;gap:1px;background:var(--line);border:1px solid var(--line);border-radius:8px;overflow:hidden}
.cell{display:flex;flex-direction:column;gap:2px;background:var(--panel);padding:12px 16px;min-width:0}
.cell:hover{background:var(--elevated)}
.cell b{font:600 14px var(--display);display:flex;justify-content:space-between;gap:8px}
.cell b span{color:var(--signal);font-family:var(--sans);font-weight:500}
.cell span{color:var(--muted);font-size:12px;overflow-wrap:anywhere}
.main{padding-top:16px;padding-bottom:8px;display:grid;gap:16px}
.two{display:grid;gap:16px}
.panel{background:var(--panel);border:1px solid var(--line);border-radius:8px;overflow:hidden}
.panel-h{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 12px;padding:14px 16px;border-bottom:1px solid var(--line)}
.panel-h h2{font-size:15px;font-weight:600}
.panel-h small{color:var(--dim);font-size:12px}
.state{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 8px;border-radius:4px;font-size:12px;font-weight:500;background:var(--elevated);color:var(--muted);flex-shrink:0}
.state::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
.state.ok{background:var(--live-soft);color:var(--live)}
.state.warn{background:var(--warn-soft);color:var(--warn)}
.state.bad{background:var(--fault-soft);color:var(--fault)}
.checks{list-style:none;margin:0;padding:0}
.checks li{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:11px 16px;border-bottom:1px solid var(--line)}
.checks li:last-child{border-bottom:0}
.checks .t{font-size:14px}
.checks .d{display:block;color:var(--dim);font-size:12px;margin-top:2px;overflow-wrap:anywhere}
.fp{display:grid;grid-template-columns:1fr;margin:0}
.fp div{display:grid;grid-template-columns:120px 1fr;gap:12px;padding:10px 16px;border-bottom:1px solid var(--line);min-width:0}
.fp dt{color:var(--dim);font-size:13px}
.fp dd{margin:0;font-size:13px;overflow-wrap:anywhere}
.fp dd.mono{font:400 12px/1.6 var(--mono);color:var(--muted)}
.fp.one div:last-child{border-bottom:0}
.tools{display:grid;grid-template-columns:1fr;gap:1px;background:var(--line)}
.tool{display:block;background:var(--panel);padding:14px 16px}
.tool:hover{background:var(--elevated)}
.tool h3{font-size:14px;font-weight:600;display:flex;justify-content:space-between;gap:8px}
.tool h3 span{color:var(--signal);font-family:var(--sans);font-weight:500}
.tool p{color:var(--muted);font-size:13px;margin-top:4px}
.btn{display:inline-flex;align-items:center;gap:8px;height:32px;padding:0 12px;border-radius:6px;border:1px solid var(--line-strong);background:var(--elevated);font-size:13px;font-weight:500}
.foot{border-top:1px solid var(--line);margin-top:16px}
.foot .wrap{display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px 24px;padding-block:16px;color:var(--dim);font-size:12px}
.foot a{color:var(--muted)}
@media (min-width:768px){
  .wrap{padding-inline:24px}
  .hero-in{padding:40px 24px 56px}
  .cells{grid-template-columns:repeat(5,1fr)}
  .two{grid-template-columns:1fr 1fr}
  .fp{grid-template-columns:1fr 1fr}
  .fp.one{grid-template-columns:1fr}
  .fp:not(.one) div:nth-child(odd){border-right:1px solid var(--line)}
  .tools{grid-template-columns:1fr 1fr}
}
@media (min-width:1100px){.fp div{grid-template-columns:140px 1fr}.tools{grid-template-columns:repeat(5,1fr)}}
`;

// Runs in the page. Reads what websites can read and compares it with the IP the profile goes out from.
function pageScript(seed, map) {
  /* eslint-disable no-var */
  var $ = function (id) { return document.getElementById(id); };
  var setText = function (id, v) { var el = $(id); if (el && v != null && v !== '') el.textContent = v; };
  var setState = function (id, cls, label, detail) {
    var el = $(id); if (!el) return;
    el.className = 'state ' + cls; el.textContent = label;
    var d = $(id + '-d'); if (d && detail != null) d.textContent = detail;
  };

  // Theme: Auto (device), Light or Dark, remembered for this profile.
  (function () {
    var key = 'sg-start-theme', root = document.documentElement, saved = 'auto';
    try { saved = localStorage.getItem(key) || 'auto'; } catch (e) {}
    var set = function (v) {
      if (v === 'light' || v === 'dark') root.setAttribute('data-theme', v); else { v = 'auto'; root.removeAttribute('data-theme'); }
      try { localStorage.setItem(key, v); } catch (e) {}
      var bs = document.querySelectorAll('.theme button');
      for (var i = 0; i < bs.length; i++) bs[i].setAttribute('aria-pressed', String(bs[i].getAttribute('data-t') === v));
    };
    set(saved);
    var bs = document.querySelectorAll('.theme button');
    for (var i = 0; i < bs.length; i++) bs[i].addEventListener('click', function () { set(this.getAttribute('data-t')); });
  })();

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

  if (navigator.webdriver) setState('c-auto', 'bad', 'Visible', 'navigator.webdriver is true');
  else setState('c-auto', 'ok', 'Hidden', 'navigator.webdriver is false, as in a normal browser');

  function probeRtc() { try {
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
  } catch (e) { setText('f-rtc', 'WebRTC off'); window.__sgRtc = []; } }
  probeRtc();

  // Hosted copy (start.softglaze.net): the profile's details travel after the # of the address, which a
  // browser never sends to the server. Same shape as the local page's server-side values.
  try {
    var hm = /[#&]d=([^&]+)/.exec(location.hash || '');
    if (hm) {
      var b = hm[1].replace(/-/g, '+').replace(/_/g, '/'); while (b.length % 4) b += '=';
      var hd = JSON.parse(decodeURIComponent(escape(atob(b))));
      if (hd.t) { setText('p-title', hd.t); document.title = hd.t + ' - SoftGlaze Browser'; }
      if (hd.i != null) setText('p-id', 'ID ' + hd.i);
      if (hd.p) { setText('p-proxy', hd.p); setText('p-proxy2', hd.p); }
      if (hd.v) setText('p-ver', ' ' + hd.v);
      if (hd.g && typeof hd.g === 'object') { for (var gk in hd.g) { if (Object.prototype.hasOwnProperty.call(hd.g, gk)) seed[gk] = hd.g[gk]; } }
      if (hd.l && hd.l.length) {
        var nav = $('my-links'), sec = $('my-sec');
        for (var li = 0; li < hd.l.length && li < 20; li++) {
          var L = hd.l[li]; if (!L || !/^https?:\/\//i.test(String(L.u || ''))) continue;
          var host = String(L.u); try { host = new URL(L.u).hostname; } catch (e) {}
          var a = document.createElement('a'); a.className = 'cell'; a.href = L.u; a.setAttribute('data-open', ''); a.rel = 'noreferrer noopener';
          var bb = document.createElement('b'); bb.textContent = (L.n || host) + ' '; var ar = document.createElement('span'); ar.setAttribute('aria-hidden', 'true'); ar.textContent = '\u2197'; bb.appendChild(ar);
          var sp = document.createElement('span'); sp.textContent = host; a.appendChild(bb); a.appendChild(sp); nav.appendChild(a);
        }
        if (nav && nav.children.length && sec) sec.hidden = false;
      }
    }
  } catch (e) { /* a broken fragment leaves the page generic */ }
  var ipInfo = seed;
  var placePin = function () {
    var g = $('sg-pin'); if (!g) return;
    if (ipInfo.lat == null || ipInfo.lon == null || isNaN(ipInfo.lat) || isNaN(ipInfo.lon)) { g.setAttribute('visibility', 'hidden'); return; }
    var x = (Number(ipInfo.lon) + 180) / 360 * map.w, y = (map.top - Number(ipInfo.lat)) / (map.top - map.bottom) * map.h;
    g.setAttribute('transform', 'translate(' + x.toFixed(1) + ' ' + y.toFixed(1) + ')'); g.setAttribute('visibility', 'visible');
    frameMap(x, y);
  };
  // Show the part of the map around the exit city, whatever the hero's size: the visible window keeps the
  // hero's proportions and is moved (within the map) so the pin sits beside the text.
  var lastPin = null;
  function frameMap(px, py) {
    var svg = $('sg-map'), hero = svg && svg.parentNode; if (!svg || !hero) return;
    if (px == null) { if (!lastPin) return; px = lastPin[0]; py = lastPin[1]; } else lastPin = [px, py];
    // Zoomed in about 1.7x: the exit's region reads better and the window has room to move.
    var ratio = hero.clientHeight / Math.max(1, hero.clientWidth), vw = map.w / 1.7, vh = vw * ratio;
    if (vh > map.h) { vh = map.h; vw = map.h / ratio; }
    var clamp = function (v, lo, hi) { return Math.max(lo, Math.min(hi, v)); };
    // Beside the text, not behind it: right of centre on wide heroes, low right corner on phones.
    var wide = hero.clientWidth >= 768, ax = wide ? 0.8 : 0.86, ay = wide ? 0.46 : 0.86;
    var vx = clamp(px - vw * ax, 0, map.w - vw), vy = clamp(py - vh * ay, 0, map.h - vh);
    svg.setAttribute('viewBox', vx.toFixed(1) + ' ' + vy.toFixed(1) + ' ' + vw.toFixed(1) + ' ' + vh.toFixed(1));
  }
  window.addEventListener('resize', function () { frameMap(); });
  function render() {
    if (ipInfo.ip) setText('ip', ipInfo.ip);
    setText('loc', [ipInfo.city, ipInfo.region, ipInfo.country].filter(Boolean).join(', ') || 'Location unknown');
    setText('cc', ipInfo.cc || '--');
    var addr = [ipInfo.city, ipInfo.region, ipInfo.zip, ipInfo.country].filter(Boolean).join(', ');
    setText('addr', addr ? 'Area address: ' + addr + (ipInfo.lat != null && ipInfo.lon != null ? ' (' + Number(ipInfo.lat).toFixed(4) + ', ' + Number(ipInfo.lon).toFixed(4) + ')' : '') : '');
    setText('x-isp', ipInfo.isp || 'Unknown'); setText('m-isp', ipInfo.isp || 'Unknown');
    setText('x-tz', ipInfo.tz || 'Unknown'); setText('m-tz', ipInfo.tz || 'Unknown');
    setText('x-zip', ipInfo.zip || 'Not reported'); setText('m-zip', ipInfo.zip || 'Not reported');
    setText('x-region', [ipInfo.region, ipInfo.city].filter(Boolean).join(', ') || 'Unknown');
    setText('x-geo', ipInfo.lat != null && ipInfo.lon != null ? Number(ipInfo.lat).toFixed(4) + ', ' + Number(ipInfo.lon).toFixed(4) : 'Unknown');
    placePin(); compare();
  }
  function compare() {
    if (ipInfo.failed) setState('c-proxy', 'bad', 'Failed', 'The IP lookup did not answer. Check the proxy.');
    else if (ipInfo.ip) setState('c-proxy', 'ok', 'Connected', 'Exit IP ' + ipInfo.ip + (ipInfo.cc ? ' (' + ipInfo.cc + ')' : ''));
    if (ipInfo.tz) {
      if (tz === ipInfo.tz) setState('c-tz', 'ok', 'Matches', 'Browser ' + tz + ', IP ' + ipInfo.tz);
      else setState('c-tz', 'warn', 'Differs', 'Browser ' + tz + ', IP ' + ipInfo.tz);
    }
    if (ipInfo.cc) {
      var region = (lang.split('-')[1] || '').toUpperCase();
      if (region === String(ipInfo.cc).toUpperCase()) setState('c-lang', 'ok', 'Matches', lang + ' fits an IP in ' + ipInfo.cc);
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
  var btn = $('recheck'), chip = $('pchip');
  var stamp = function (text) { var t = new Date(); var hh = ('0' + t.getHours()).slice(-2) + ':' + ('0' + t.getMinutes()).slice(-2) + ':' + ('0' + t.getSeconds()).slice(-2); setText('checked', text + ' ' + hh); };
  var busy = function (on) { if (!btn) return; btn.className = on ? 'recheck busy' : 'recheck'; btn.disabled = on; if (on) setText('checked', 'Checking the proxy'); };
  var fail = function () {
    ipInfo.failed = true;
    if (chip) chip.className = 'pchip off';
    setText('ip', 'No connection');
    setState('c-proxy', 'bad', 'Failed', 'The IP lookup did not answer. Check the proxy.');
    stamp('No answer from the proxy at');
  };
  var done = function (prevIp) {
    if (chip) chip.className = 'pchip';
    var ipEl = $('ip');
    if (ipEl && prevIp && ipInfo.ip && prevIp !== ipInfo.ip) { ipEl.className = 'ip changed'; setTimeout(function () { ipEl.className = 'ip'; }, 2500); stamp('New IP, checked at'); }
    else stamp('Checked at');
  };
  // ip-api.com answers over http only, which an https page may not call: the hosted copy starts at ipwho.is.
  var viaHttp = location.protocol !== 'https:';
  // Each lookup gets 6 seconds, so a slow or refusing service hands over to the next one quickly.
  var getJson = function (url) {
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctl) ctl.abort(); }, 6000);
    return fetch(url, { cache: 'no-store', signal: ctl ? ctl.signal : undefined })
      .then(function (r) { clearTimeout(timer); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); },
        function (e) { clearTimeout(timer); throw e; });
  };
  function lookup() {
    var prevIp = ipInfo.ip; busy(true);
    return (viaHttp ? getJson('http://ip-api.com/json/?fields=status,country,countryCode,regionName,city,zip,lat,lon,isp,timezone,query') : Promise.reject(new Error('https page')))
    .then(function (d) {
      if (!d || d.status !== 'success') throw new Error('lookup');
      ipInfo = { ip: d.query, country: d.country, cc: d.countryCode, region: d.regionName, city: d.city, zip: d.zip, lat: d.lat, lon: d.lon, isp: d.isp, tz: d.timezone };
      render(); done(prevIp);
    })
    .catch(function () {
      return getJson('https://ipwho.is/').then(function (d) {
        if (!d || d.success === false) throw new Error('lookup');
        ipInfo = { ip: d.ip, country: d.country, cc: d.country_code, region: d.region, city: d.city, zip: d.postal, lat: d.latitude, lon: d.longitude, isp: d.connection && d.connection.isp, tz: d.timezone && d.timezone.id };
        render(); done(prevIp);
      });
    })
    .catch(function () {
      return getJson('https://get.geojs.io/v1/ip/geo.json').then(function (d) {
        if (!d || !d.ip) throw new Error('lookup');
        ipInfo = { ip: d.ip, country: d.country, cc: d.country_code, region: d.region, city: d.city, zip: ipInfo.zip && ipInfo.ip === d.ip ? ipInfo.zip : '', lat: d.latitude, lon: d.longitude, isp: d.organization_name, tz: d.timezone };
        render(); done(prevIp);
      });
    })
    .catch(fail)
    .then(function () { busy(false); });
  }
  lookup();
  if (btn) btn.addEventListener('click', function () { window.__sgRtc = null; probeRtc(); lookup(); });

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

const cell = (url, name, note) => `<a class="cell" data-open rel="noreferrer noopener" href="${escapeHtml(url)}"><b>${escapeHtml(name)} <span aria-hidden="true">&#8599;</span></b>${note ? `<span>${escapeHtml(note)}</span>` : ''}</a>`;

// profileData: { title, profileId, proxyLabel, geo (ip-api shape or null), startPageLinks, appVersion }
function renderStartPage(profileData = {}) {
  const a = assets();
  const title = escapeHtml(profileData.title || 'Profile');
  const profileId = escapeHtml(profileData.profileId == null ? '' : profileData.profileId);
  const proxyLabel = escapeHtml(profileData.proxyLabel || 'No proxy');
  const geo = profileData.geo || null;
  const num = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
  const seed = {
    ip: geo && geo.query ? String(geo.query) : '',
    country: geo && geo.country ? String(geo.country) : '',
    cc: geo && geo.countryCode ? String(geo.countryCode) : '',
    region: geo && geo.regionName ? String(geo.regionName) : '',
    city: geo && geo.city ? String(geo.city) : '',
    zip: geo && geo.zip ? String(geo.zip) : '',
    lat: geo ? num(geo.lat) : null,
    lon: geo ? num(geo.lon) : null,
    isp: geo && geo.isp ? String(geo.isp) : '',
    tz: geo && geo.timezone ? String(geo.timezone) : ''
  };
  const startedText = escapeHtml(new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC');
  const version = profileData.appVersion ? ` ${escapeHtml(profileData.appVersion)}` : '';
  const custom = (Array.isArray(profileData.startPageLinks) ? profileData.startPageLinks : [])
    .filter((l) => l && /^https?:\/\//i.test(String(l.url || '').trim()))
    .map((l) => {
      const u = String(l.url).trim(); let host = u;
      try { host = new URL(u).hostname; } catch (e) { /* keep */ }
      return cell(u, (l.label && String(l.label)) || host, host);
    }).join('');
  const tools = FREE_TOOLS.map((t) => `<a class="tool" data-open rel="noopener" href="${SITE}/tools/${t.slug}/"><h3>${escapeHtml(t.name)} <span aria-hidden="true">&#8599;</span></h3><p>${escapeHtml(t.desc)}</p></a>`).join('');
  const checkers = CHECKERS.map((c) => cell(c.url, c.name, c.note)).join('');
  const seedLoc = escapeHtml([seed.city, seed.region, seed.country].filter(Boolean).join(', '));
  const seedJson = JSON.stringify(seed).replace(/</g, '\\u003c');
  const mapJson = JSON.stringify({ w: MAP_W, h: MAP_H, top: LAT_TOP, bottom: LAT_BOTTOM });
  const logo = `${a.logoWhite ? `<img class="white" src="data:image/png;base64,${a.logoWhite}" alt="SoftGlaze" width="122" height="24">` : ''}${a.logoInk ? `<img class="ink" src="data:image/png;base64,${a.logoInk}" alt="SoftGlaze" width="122" height="24">` : ''}`;

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><meta name="robots" content="noindex, nofollow, noarchive">
<title>${title} - SoftGlaze Browser</title>
<style>${a.fonts}${CSS}</style></head>
<body>
<header class="top"><div class="wrap">
  <div class="logo">${logo || '<b>SoftGlaze</b>'}<span>Profile start page</span></div>
  <div class="who"><b id="p-title">${title}</b><span class="tag" id="p-id">ID ${profileId}</span>
    <div class="theme" role="group" aria-label="Page theme"><button type="button" data-t="auto">Auto</button><button type="button" data-t="light">Light</button><button type="button" data-t="dark">Dark</button></div></div>
</div></header>
<section class="hero" aria-label="Exit IP and location">
  <svg id="sg-map" viewBox="0 0 ${MAP_W} ${MAP_H}" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
    <defs><filter id="sgBlur" x="-200%" y="-200%" width="500%" height="500%"><feGaussianBlur stdDeviation="10"/></filter></defs>
    <g class="dots">${a.mapDots}</g>
    <g id="sg-pin" visibility="hidden"><circle class="ring" r="58" stroke-opacity=".18"/><circle class="ring" r="34" stroke-opacity=".35"/><circle class="glow" r="22"/><circle class="pin" r="7"/></g>
  </svg>
  <div class="hero-in">
    <div class="pline"><span class="pchip" id="pchip"><i></i><span id="p-proxy">${proxyLabel}</span></span><button type="button" class="recheck" id="recheck" title="Check the proxy again" aria-label="Check the proxy again"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg></button></div>
    <span class="checked" id="checked" aria-live="polite">Checking the proxy</span>
    <h1 class="ip" id="ip">${escapeHtml(seed.ip) || 'Checking IP'}</h1>
    <p class="loc"><span class="cc" id="cc">${escapeHtml(seed.cc) || '--'}</span><span id="loc">${seedLoc || 'Looking up the location'}</span></p>
    <p class="addr" id="addr"></p>
    <p class="meta"><span>ISP <b id="m-isp">${escapeHtml(seed.isp) || 'Checking'}</b></span><span>Time zone <b id="m-tz">${escapeHtml(seed.tz) || 'Checking'}</b></span><span>Postcode <b id="m-zip">${escapeHtml(seed.zip) || 'Checking'}</b></span></p>
  </div>
</section>
<div class="wrap under"><nav class="cells" aria-label="Outside checkers">${checkers}</nav></div>
<main class="wrap main">
  <div class="two">
    <section class="panel" aria-labelledby="ck-h">
      <div class="panel-h"><h2 id="ck-h">Consistency checks</h2><small>Started ${startedText}</small></div>
      <ul class="checks">
        <li><span><span class="t">Proxy connection</span><span class="d" id="c-proxy-d">Waiting for the IP lookup</span></span><span class="state" id="c-proxy">Checking</span></li>
        <li><span><span class="t">Time zone fits the IP</span><span class="d" id="c-tz-d">Compared once the IP is known</span></span><span class="state" id="c-tz">Checking</span></li>
        <li><span><span class="t">Language fits the IP country</span><span class="d" id="c-lang-d">Compared once the IP is known</span></span><span class="state" id="c-lang">Checking</span></li>
        <li><span><span class="t">WebRTC address</span><span class="d" id="c-rtc-d">Probing</span></span><span class="state" id="c-rtc">Checking</span></li>
        <li><span><span class="t">Automation flag</span><span class="d" id="c-auto-d">Reading</span></span><span class="state" id="c-auto">Checking</span></li>
      </ul>
    </section>
    <section class="panel" aria-labelledby="cn-h">
      <div class="panel-h"><h2 id="cn-h">Connection details</h2><small>Read through this profile's proxy</small></div>
      <dl class="fp one">
        <div><dt>Proxy</dt><dd class="mono" id="p-proxy2">${proxyLabel}</dd></div>
        <div><dt>ISP</dt><dd id="x-isp">${escapeHtml(seed.isp) || 'Checking'}</dd></div>
        <div><dt>Region, city</dt><dd id="x-region">${escapeHtml([seed.region, seed.city].filter(Boolean).join(', ')) || 'Checking'}</dd></div>
        <div><dt>Postcode</dt><dd id="x-zip">${escapeHtml(seed.zip) || 'Checking'}</dd></div>
        <div><dt>Coordinates</dt><dd id="x-geo">Checking</dd></div>
        <div><dt>IP time zone</dt><dd id="x-tz">${escapeHtml(seed.tz) || 'Checking'}</dd></div>
      </dl>
    </section>
  </div>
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
  <section class="panel" id="my-sec" aria-labelledby="my-h"${custom ? '' : ' hidden'}><div class="panel-h"><h2 id="my-h">Your start links</h2></div><nav class="cells" id="my-links" style="border:0;border-radius:0" aria-label="Your start links">${custom}</nav></section>
  <section class="panel" aria-labelledby="tl-h">
    <div class="panel-h"><h2 id="tl-h">Free tools</h2><a class="btn" data-open href="${SITE}/tools/">All tools <span aria-hidden="true">&#8599;</span></a></div>
    <nav class="tools" aria-label="SoftGlaze free tools">${tools}</nav>
  </section>
</main>
<footer class="foot"><div class="wrap">
  <span>SoftGlaze Browser<span id="p-ver">${version}</span>. Developed by SoftGlaze LLC and Azhar Ali.</span>
  <span><a data-open href="${SITE}/">browser.softglaze.com</a></span>
</div></footer>
<script>(${pageScript.toString()})(${seedJson}, ${mapJson});</script>
</body></html>`;
}

// The hosted copy of this page. Everything about the profile goes after the # (never sent to the server).
const HOSTED_START_URL = 'https://start.softglaze.net/';
function hostedStartUrl(profileData = {}) {
  const g = profileData.geo || null;
  const geo = g ? {
    ip: g.query || '', country: g.country || '', cc: g.countryCode || '', region: g.regionName || '', city: g.city || '',
    zip: g.zip || '', lat: g.lat == null ? null : Number(g.lat), lon: g.lon == null ? null : Number(g.lon), isp: g.isp || '', tz: g.timezone || ''
  } : null;
  const links = (Array.isArray(profileData.startPageLinks) ? profileData.startPageLinks : [])
    .filter((l) => l && /^https?:\/\//i.test(String(l.url || '').trim())).slice(0, 20)
    .map((l) => ({ u: String(l.url).trim(), n: l.label ? String(l.label) : '' }));
  const data = { t: String(profileData.title || ''), i: profileData.profileId == null ? '' : profileData.profileId, p: String(profileData.proxyLabel || ''), v: String(profileData.appVersion || ''), g: geo, l: links };
  const b64 = Buffer.from(JSON.stringify(data), 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${HOSTED_START_URL}#d=${b64}`;
}

module.exports = { renderStartPage, hostedStartUrl, HOSTED_START_URL, FREE_TOOLS, CHECKERS, escapeHtml };
