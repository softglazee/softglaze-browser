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
      font('JetBrains Mono', 700, 'jetbrains-mono-latin-700-normal.woff2'),
      // Inter Black, only for the exit IP (the heaviest cut of the other families is 800).
      font('Inter', 900, 'inter-latin-900-normal.woff2')
    ].join(''),
    logoWhite: b64('softglaze-browser-logo-white.png'),
    logoInk: b64('softglaze-browser-logo-ink.png'),
    // Land dots as a flat [x0, y0, x1, y1, ...] list in map units, drawn and animated on a canvas.
    mapPts: JSON.stringify(dots.reduce((out, [lon, lat]) => { out.push(Math.round(mapX(lon) * 10) / 10, Math.round(mapY(lat) * 10) / 10); return out; }, []))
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
.hero svg,.hero canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
.hero canvas{touch-action:pan-y}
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
.ip{font:900 clamp(34px,7vw,64px)/1.04 "Inter",var(--sans);font-variant-numeric:tabular-nums;letter-spacing:-.035em;margin:12px 0 8px;word-break:break-all}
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
.state[hidden],.rd-p[hidden]{display:none}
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
.rd-sum{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.rd-sum .state{height:24px}
.rd-copy{display:inline-flex;align-items:center;height:24px;padding:0 10px;border-radius:4px;border:1px solid var(--line-strong);background:var(--elevated);color:var(--ink);font:500 12px var(--sans);cursor:pointer}
.rd-copy:hover{border-color:var(--brand)}
.rd-copy:focus-visible{outline:2px solid var(--brand);outline-offset:2px}
.rd-head{display:none}
.rd-g{border-bottom:1px solid var(--line)}
.rd-g:last-child{border-bottom:0}
.rd-g h3{display:flex;justify-content:space-between;gap:8px;padding:10px 16px;font-size:13px;font-weight:600;background:var(--elevated);border-bottom:1px solid var(--line)}
.rd-g h3 small{color:var(--dim);font:400 12px var(--sans)}
.rd-row{display:grid;grid-template-columns:minmax(0,1fr) auto;grid-template-areas:"l s" "v v" "p p";gap:2px 12px;padding:9px 16px;border-bottom:1px solid var(--line);min-width:0}
.rd-row:last-child{border-bottom:0}
.rd-row:hover{background:color-mix(in srgb,var(--elevated) 55%,transparent)}
.rd-l{grid-area:l;color:var(--dim);font-size:13px}
.rd-v{grid-area:v;font-size:13px;overflow-wrap:anywhere;min-width:0}
.rd-v.mono,.rd-p.mono{font:400 12px/1.6 var(--mono)}
.rd-p{grid-area:p;color:var(--muted);font-size:12px;overflow-wrap:anywhere;min-width:0}
.rd-p::before{content:"Profile: ";color:var(--dim)}
.rd-row .state{grid-area:s;justify-self:end;align-self:start}
.rd.noset .rd-p,.rd.noset .rd-head .hp{display:none}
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
  .rd-head,.rd-row{grid-template-columns:170px minmax(0,1.25fr) minmax(0,1fr) 92px;grid-template-areas:"l v p s";align-items:start}
  .rd.noset .rd-head,.rd.noset .rd-row{grid-template-columns:170px minmax(0,1fr) 92px;grid-template-areas:"l v s"}
  .rd-head{display:grid;gap:12px;padding:8px 16px;border-bottom:1px solid var(--line);color:var(--dim);font-size:12px}
  .rd-head span:last-child{text-align:right}
  .rd-p::before{content:none}
}
@media (min-width:1100px){.fp div{grid-template-columns:140px 1fr}.tools{grid-template-columns:repeat(5,1fr)}}
`;

// Runs in the page. Reads what websites can read and compares it with the IP the profile goes out from.
function pageScript(seed, map, prof) {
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
      try { document.dispatchEvent(new Event('sgtheme')); } catch (e) {}
    };
    set(saved);
    var bs = document.querySelectorAll('.theme button');
    for (var i = 0; i < bs.length; i++) bs[i].addEventListener('click', function () { set(this.getAttribute('data-t')); });
  })();

  var tz = ''; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {}
  var lang = navigator.language || '';

  // ---- What websites can read: every value a site can read, next to what the profile is set to ----
  var hash = function (s) { var h = 0x811c9dc5; s = String(s); for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return ('0000000' + h.toString(16)).slice(-8); };
  var S = function (v) { return v == null ? '' : String(v); };
  var norm = function (v) { return S(v).toLowerCase().replace(/\s+/g, ' ').trim(); };
  var mq = function (q) { try { return window.matchMedia(q).matches; } catch (e) { return false; } };
  var RD = (function () {
    var rows = [], byKey = {}, built = false;
    var GROUPS = ['Browser and system', 'Language and time', 'Screen and display', 'Hardware and graphics', 'Audio, video and devices', 'Fingerprint surfaces', 'Privacy and automation', 'Network'];
    // want: undefined = nothing to compare; null = the profile uses this computer's own value.
    function add(g, k, l, v, want, opt) {
      var r = { g: g, k: k, l: l, v: S(v), want: want, pt: opt && opt.pt, st: opt && opt.st, mono: opt && opt.mono, eq: opt && opt.eq };
      rows.push(r); byKey[k] = r; return r;
    }
    function status(r) {
      if (r.st) return r.st;
      if (r.v === 'Reading') return ['', 'Reading'];
      var P = window.__sgProf;
      if (!P || r.want === undefined) return ['', ''];
      if (r.want === null) return ['', 'Real device'];
      return (r.eq ? r.eq(r.v, r.want) : norm(r.v) === norm(r.want)) ? ['ok', 'Match'] : ['bad', 'Differs'];
    }
    function profText(r) {
      if (r.pt != null) return r.pt;
      if (r.want === undefined) return '';
      return r.want === null ? 'This computer\'s own value' : S(r.want);
    }
    function paint(r) {
      if (!r.el) return;
      var st = status(r);
      r.el.v.textContent = r.v || 'Not reported';
      var p = profText(r); r.el.p.textContent = p; r.el.p.hidden = !p;
      r.el.s.className = 'state' + (st[0] ? ' ' + st[0] : ''); r.el.s.textContent = st[1]; r.el.s.hidden = !st[1];
      r.el.p.className = 'rd-p' + (r.mono && r.pt == null ? ' mono' : '');
    }
    function summary() {
      var ok = 0, bad = 0;
      for (var i = 0; i < rows.length; i++) { var s = status(rows[i])[0]; if (s === 'ok') ok++; else if (s === 'bad') bad++; }
      setText('rd-n', rows.length + ' values');
      var o = $('rd-ok'), b = $('rd-bad');
      if (o) { o.hidden = !ok; o.textContent = ok + ' match'; }
      if (b) { b.hidden = !bad; b.textContent = bad + (bad === 1 ? ' differs' : ' differ'); }
    }
    function build() {
      var host = $('rd-groups'); if (!host) return;
      host.textContent = '';
      for (var gi = 0; gi < GROUPS.length; gi++) {
        var list = rows.filter(function (r) { return r.g === gi; }); if (!list.length) continue;
        var sec = document.createElement('div'); sec.className = 'rd-g';
        var h = document.createElement('h3'); h.textContent = GROUPS[gi] + ' ';
        var sm = document.createElement('small'); sm.textContent = list.length + (list.length === 1 ? ' value' : ' values'); h.appendChild(sm); sec.appendChild(h);
        for (var ri = 0; ri < list.length; ri++) {
          var r = list[ri], row = document.createElement('div'); row.className = 'rd-row';
          var l = document.createElement('span'); l.className = 'rd-l'; l.textContent = r.l;
          var v = document.createElement('span'); v.className = 'rd-v' + (r.mono ? ' mono' : '');
          var p = document.createElement('span'); p.className = 'rd-p' + (r.mono ? ' mono' : '');
          var s = document.createElement('span'); s.className = 'state';
          row.appendChild(l); row.appendChild(v); row.appendChild(p); row.appendChild(s); sec.appendChild(row);
          r.el = { v: v, p: p, s: s }; paint(r);
        }
        host.appendChild(sec);
      }
      built = true; summary();
    }
    function set(k, v, st) { var r = byKey[k]; if (!r) return; r.v = S(v); if (st !== undefined) r.st = st; if (built) { paint(r); summary(); } }
    function text() {
      var out = [], P = window.__sgProf;
      for (var gi = 0; gi < GROUPS.length; gi++) {
        var list = rows.filter(function (r) { return r.g === gi; }); if (!list.length) continue;
        out.push('', GROUPS[gi]);
        for (var i = 0; i < list.length; i++) { var r = list[i], p = P ? profText(r) : ''; var st = status(r)[1]; out.push(r.l + ': ' + (r.v || 'Not reported') + (p ? ' | profile: ' + p : '') + (st ? ' | ' + st : '')); }
      }
      return out.join('\n').trim();
    }
    return { add: add, set: set, build: build, text: text };
  })();

  function collect(P) {
    P = P || {};
    var ch = P.ch || {};
    var nav = navigator, uad = nav.userAgentData;
    var brandList = function (list) { return (list || []).map(function (b) { return b.brand + ' ' + b.version; }).sort().join(', '); };
    var has = function (k) { return Object.prototype.hasOwnProperty.call(P, k); };
    var pick = function (k) { return has(k) ? P[k] : undefined; };
    // Browser and system
    RD.add(0, 'ua', 'User agent', nav.userAgent, pick('ua'), { mono: true });
    RD.add(0, 'appv', 'App version', nav.appVersion, undefined, { mono: true });
    RD.add(0, 'vendor', 'Vendor', nav.vendor);
    RD.add(0, 'pf', 'Platform', nav.platform, pick('pf'));
    // The profile's OS name (Windows, macOS, Linux, Android, iOS) against the Client Hints platform.
    var osKey = function (v) { v = norm(v).replace(/[^a-z]/g, ''); return /mac|osx/.test(v) ? 'mac' : /win/.test(v) ? 'win' : /android/.test(v) ? 'android' : /ios|iphone|ipad/.test(v) ? 'ios' : /linux|ubuntu|chrome ?os|cros/.test(v) ? 'linux' : v; };
    RD.add(0, 'os', 'Operating system', uad ? uad.platform : 'Not reported (no Client Hints)', P.os ? P.os : undefined, { eq: function (a, b) { return osKey(a) === osKey(b); } });
    RD.add(0, 'brands', 'Client Hints brands', uad ? brandList(uad.brands) : 'Not reported', ch.brands ? brandList(ch.brands) : undefined, { mono: true });
    RD.add(0, 'mobile', 'Mobile device', uad ? (uad.mobile ? 'Yes' : 'No') : 'Not reported', ch.mobile != null ? (ch.mobile ? 'Yes' : 'No') : undefined);
    RD.add(0, 'pver', 'Platform version', 'Reading', ch.platformVersion != null ? ch.platformVersion : undefined);
    RD.add(0, 'arch', 'Architecture', 'Reading', ch.architecture != null ? ch.architecture : undefined);
    RD.add(0, 'bits', 'Bitness', 'Reading', ch.bitness != null ? ch.bitness : undefined);
    RD.add(0, 'model', 'Device model', 'Reading', ch.model != null ? (ch.model || 'None') : undefined);
    RD.add(0, 'full', 'Full version list', 'Reading', ch.fullVersionList ? brandList(ch.fullVersionList) : undefined, { mono: true });
    RD.add(0, 'engine', 'Browser engine', (/Chrome\/([0-9]+)/.exec(nav.userAgent) || [])[1] ? 'Chromium ' + /Chrome\/([0-9]+)/.exec(nav.userAgent)[1] : (/Firefox\/([0-9.]+)/.exec(nav.userAgent) ? 'Firefox ' + /Firefox\/([0-9.]+)/.exec(nav.userAgent)[1] : 'Unknown'), undefined, { pt: P.en || undefined });
    if (uad && uad.getHighEntropyValues) {
      uad.getHighEntropyValues(['platformVersion', 'architecture', 'bitness', 'model', 'fullVersionList', 'wow64']).then(function (h) {
        RD.set('pver', h.platformVersion); RD.set('arch', h.architecture); RD.set('bits', h.bitness);
        RD.set('model', h.model || 'None'); RD.set('full', brandList(h.fullVersionList));
      }).catch(function () { ['pver', 'arch', 'bits', 'model', 'full'].forEach(function (k) { RD.set(k, 'Not reported'); }); });
    } else ['pver', 'arch', 'bits', 'model', 'full'].forEach(function (k) { RD.set(k, 'Not reported'); });

    // Language and time
    var ro = {}; try { ro = Intl.DateTimeFormat().resolvedOptions(); } catch (e) {}
    var off = -new Date().getTimezoneOffset(), oa = Math.abs(off);
    RD.add(1, 'langs', 'Languages', (nav.languages || [lang]).join(', '), P.lg ? P.lg.join(', ') : undefined);
    RD.add(1, 'lang', 'Main language', lang, P.lg && P.lg.length ? P.lg[0] : undefined);
    RD.add(1, 'locale', 'Format locale', ro.locale || '', undefined, { pt: P.ui ? 'Browser language ' + P.ui : undefined });
    RD.add(1, 'tz', 'Time zone', tz, has('tz') ? (P.tz || null) : undefined);
    RD.add(1, 'off', 'UTC offset', 'UTC' + (off >= 0 ? '+' : '-') + ('0' + Math.floor(oa / 60)).slice(-2) + ':' + ('0' + (oa % 60)).slice(-2));
    var nowTxt = ''; try { nowTxt = new Date().toLocaleString(); } catch (e) {}
    RD.add(1, 'now', 'Date and time format', nowTxt);
    var numTxt = ''; try { numTxt = (1234567.891).toLocaleString(); } catch (e) {}
    RD.add(1, 'num', 'Number format', numTxt);
    RD.add(1, 'cal', 'Calendar and digits', [ro.calendar, ro.numberingSystem].filter(Boolean).join(', '));

    // Screen and display
    var sc = screen;
    RD.add(2, 'scr', 'Screen size', sc.width + ' x ' + sc.height, has('sc') ? (P.sc ? P.sc[0] + ' x ' + P.sc[1] : null) : undefined);
    RD.add(2, 'avail', 'Available area', sc.availWidth + ' x ' + sc.availHeight, has('av') ? (P.av ? P.av[0] + ' x ' + P.av[1] : null) : undefined);
    RD.add(2, 'win', 'Window', 'inner ' + innerWidth + ' x ' + innerHeight + ', outer ' + outerWidth + ' x ' + outerHeight);
    RD.add(2, 'dpr', 'Pixel ratio', String(window.devicePixelRatio || 1));
    RD.add(2, 'depth', 'Colour depth', sc.colorDepth + ' bit (pixel depth ' + sc.pixelDepth + ')');
    RD.add(2, 'orient', 'Orientation', sc.orientation && sc.orientation.type ? sc.orientation.type : 'Not reported');
    RD.add(2, 'gamut', 'Colour gamut', mq('(color-gamut: rec2020)') ? 'rec2020' : mq('(color-gamut: p3)') ? 'p3' : mq('(color-gamut: srgb)') ? 'srgb' : 'Not reported');
    RD.add(2, 'hdr', 'HDR screen', mq('(dynamic-range: high)') ? 'Yes' : 'No');
    RD.add(2, 'scheme', 'Colour scheme', mq('(prefers-color-scheme: dark)') ? 'Dark' : 'Light');
    RD.add(2, 'ptr', 'Pointer and touch', (mq('(pointer: coarse)') ? 'Touch' : 'Mouse') + ', ' + (nav.maxTouchPoints || 0) + ' touch points');

    // Hardware and graphics
    RD.add(3, 'cpu', 'CPU threads', nav.hardwareConcurrency ? String(nav.hardwareConcurrency) : 'Not reported', has('cpu') ? (P.cpu == null ? null : String(P.cpu)) : undefined);
    RD.add(3, 'mem', 'Device memory', nav.deviceMemory ? nav.deviceMemory + ' GB' : 'Not reported', has('mem') ? (P.mem == null ? null : P.mem + ' GB') : undefined);
    var gl = null, gl2 = false, dbg = null;
    try { var c0 = document.createElement('canvas'); gl = c0.getContext('webgl') || c0.getContext('experimental-webgl'); dbg = gl && gl.getExtension('WEBGL_debug_renderer_info'); } catch (e) { gl = null; }
    try { gl2 = Boolean(document.createElement('canvas').getContext('webgl2')); } catch (e) { gl2 = false; }
    var native = P.gn ? { pt: 'Set by the engine from the profile seed' } : null;
    RD.add(3, 'glv', 'WebGL vendor', gl && dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : 'Not available', native ? undefined : (P.gv || undefined), native || undefined);
    RD.add(3, 'glr', 'WebGL renderer', gl && dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'Not available', native ? undefined : (P.gr || undefined), native ? { pt: native.pt, mono: true } : { mono: true });
    RD.add(3, 'glver', 'WebGL version', gl ? gl.getParameter(gl.VERSION) + ', ' + gl.getParameter(gl.SHADING_LANGUAGE_VERSION) : 'Not available', undefined, { mono: true });
    RD.add(3, 'gl2', 'WebGL 2', gl2 ? 'Yes' : 'No');
    RD.add(3, 'tex', 'Max texture size', gl ? String(gl.getParameter(gl.MAX_TEXTURE_SIZE)) : 'Not available');
    RD.add(3, 'glext', 'WebGL extensions', gl ? String((gl.getSupportedExtensions() || []).length) : 'Not available');
    RD.add(3, 'gpu', 'WebGPU', nav.gpu ? 'Reading' : 'Not available', undefined, { pt: P.gpu === 'off' ? 'Disabled' : P.gpu === 'on' ? 'Enabled' : undefined });
    if (nav.gpu && nav.gpu.requestAdapter) {
      nav.gpu.requestAdapter().then(function (ad) {
        if (!ad) { RD.set('gpu', 'No adapter', P.gpu === 'off' ? ['ok', 'Match'] : undefined); return; }
        var inf = ad.info || {};
        RD.set('gpu', [inf.vendor, inf.architecture, inf.description].filter(Boolean).join(', ') || 'Adapter without details', P.gpu === 'off' ? ['bad', 'Differs'] : undefined);
      }).catch(function () { RD.set('gpu', 'No adapter'); });
    }
    RD.add(3, 'bat', 'Battery', nav.getBattery ? 'Reading' : 'Not available');
    if (nav.getBattery) nav.getBattery().then(function (b) { RD.set('bat', Math.round(b.level * 100) + '%' + (b.charging ? ', charging' : ', not charging')); }).catch(function () { RD.set('bat', 'Not available'); });
    var cn = nav.connection;
    RD.add(3, 'net', 'Connection type', cn ? [cn.effectiveType, cn.downlink != null ? cn.downlink + ' Mb/s' : '', cn.rtt != null ? cn.rtt + ' ms' : '', cn.saveData ? 'data saver' : ''].filter(Boolean).join(', ') : 'Not reported');

    // Audio, video and devices
    var md = P.md || null;
    RD.add(4, 'mic', 'Microphones', 'Reading', has('md') ? (md ? String(md.mic) : null) : undefined);
    RD.add(4, 'spk', 'Speakers', 'Reading', has('md') ? (md ? String(md.spk) : null) : undefined);
    RD.add(4, 'cam', 'Cameras', 'Reading', has('md') ? (md ? String(md.cam) : null) : undefined);
    if (nav.mediaDevices && nav.mediaDevices.enumerateDevices) {
      nav.mediaDevices.enumerateDevices().then(function (list) {
        var n = { audioinput: 0, audiooutput: 0, videoinput: 0 };
        for (var i = 0; i < list.length; i++) if (n[list[i].kind] != null) n[list[i].kind]++;
        RD.set('mic', String(n.audioinput)); RD.set('spk', String(n.audiooutput)); RD.set('cam', String(n.videoinput));
      }).catch(function () { ['mic', 'spk', 'cam'].forEach(function (k) { RD.set(k, 'Not available'); }); });
    } else ['mic', 'spk', 'cam'].forEach(function (k) { RD.set(k, 'Not available'); });
    RD.add(4, 'voices', 'Speech voices', 'Reading', undefined, { pt: P.sv === true ? 'Matched to the profile' : P.sv === false ? 'This computer\'s own' : undefined });
    var readVoices = function () {
      try {
        var vs = window.speechSynthesis ? speechSynthesis.getVoices() : [];
        if (!vs.length) return false;
        RD.set('voices', vs.length + ': ' + vs.slice(0, 3).map(function (v) { return v.name; }).join(', ') + (vs.length > 3 ? ' and more' : ''));
        return true;
      } catch (e) { return false; }
    };
    if (!readVoices()) { try { speechSynthesis.addEventListener('voiceschanged', readVoices); } catch (e) {} setTimeout(function () { if (!readVoices()) RD.set('voices', 'None'); }, 3000); }
    var sr = 'Not available';
    try { var AC = window.AudioContext || window.webkitAudioContext; if (AC) { var ac = new AC(); sr = ac.sampleRate + ' Hz, ' + ac.destination.maxChannelCount + ' channels'; if (ac.close) ac.close(); } } catch (e) {}
    RD.add(4, 'sr', 'Audio output', sr);

    // Fingerprint surfaces
    var nz = P.nz || {};
    var noiseSt = function (on) { return on === true ? ['ok', 'Protected'] : on === false ? ['', 'Real device'] : undefined; };
    var noisePt = function (on) { return on === true ? 'Noise on' : on === false ? 'Noise off' : undefined; };
    var cvs = 'Not available';
    try {
      var cc = document.createElement('canvas'); cc.width = 240; cc.height = 60; var cx = cc.getContext('2d');
      cx.textBaseline = 'top'; cx.font = '16px Arial'; cx.fillStyle = '#f60'; cx.fillRect(100, 1, 62, 20);
      cx.fillStyle = '#069'; cx.fillText('SoftGlaze Browser ☺ 0123', 2, 15); cx.fillStyle = 'rgba(102,204,0,.7)'; cx.fillText('SoftGlaze Browser ☺ 0123', 4, 17);
      cvs = hash(cc.toDataURL());
    } catch (e) {}
    RD.add(5, 'cvs', 'Canvas hash', cvs, undefined, { mono: true, pt: noisePt(nz.cv), st: noiseSt(nz.cv) });
    var wgi = 'Not available';
    try {
      var c1 = document.createElement('canvas'); c1.width = 64; c1.height = 64; var g1 = c1.getContext('webgl', { preserveDrawingBuffer: true });
      if (g1) {
        var vs = g1.createShader(g1.VERTEX_SHADER); g1.shaderSource(vs, 'attribute vec2 p;varying vec2 v;void main(){v=p;gl_Position=vec4(p,0,1);}'); g1.compileShader(vs);
        var fs = g1.createShader(g1.FRAGMENT_SHADER); g1.shaderSource(fs, 'precision mediump float;varying vec2 v;void main(){gl_FragColor=vec4(v*.5+.5,sin(v.x*v.y*9.0),1);}'); g1.compileShader(fs);
        var pr = g1.createProgram(); g1.attachShader(pr, vs); g1.attachShader(pr, fs); g1.linkProgram(pr); g1.useProgram(pr);
        var bf = g1.createBuffer(); g1.bindBuffer(g1.ARRAY_BUFFER, bf); g1.bufferData(g1.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, 0, 1]), g1.STATIC_DRAW);
        var loc = g1.getAttribLocation(pr, 'p'); g1.enableVertexAttribArray(loc); g1.vertexAttribPointer(loc, 2, g1.FLOAT, false, 0, 0); g1.drawArrays(g1.TRIANGLES, 0, 3);
        var px = new Uint8Array(64 * 64 * 4); g1.readPixels(0, 0, 64, 64, g1.RGBA, g1.UNSIGNED_BYTE, px);
        var acc = ''; for (var q = 0; q < px.length; q += 7) acc += px[q] + ','; wgi = hash(acc);
      }
    } catch (e) {}
    RD.add(5, 'wgi', 'WebGL image hash', wgi, undefined, { mono: true, pt: noisePt(nz.wg), st: noiseSt(nz.wg) });
    RD.add(5, 'aud', 'Audio hash', 'Reading', undefined, { mono: true, pt: noisePt(nz.au), st: noiseSt(nz.au) });
    try {
      var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      if (!OAC) RD.set('aud', 'Not available');
      else {
        var oc = new OAC(1, 5000, 44100), osc = oc.createOscillator(), cmp = oc.createDynamicsCompressor();
        osc.type = 'triangle'; osc.frequency.value = 10000; osc.connect(cmp); cmp.connect(oc.destination); osc.start(0);
        oc.startRendering().then(function (buf) { var d = buf.getChannelData(0), sum = 0; for (var i = 4500; i < 5000; i++) sum += Math.abs(d[i]); RD.set('aud', hash(sum.toString()) + ' (sum ' + sum.toFixed(6) + ')'); }).catch(function () { RD.set('aud', 'Not available'); });
      }
    } catch (e) { RD.set('aud', 'Not available'); }
    var rects = 'Not available';
    try {
      var sp = document.createElement('span'); sp.style.cssText = 'position:absolute;left:-9999px;top:0;font:15.3px Arial;white-space:nowrap';
      sp.textContent = 'SoftGlaze ClientRects éß 0.123'; document.body.appendChild(sp);
      var rs = sp.getClientRects(), bb = sp.getBoundingClientRect(), t = '';
      for (var ri = 0; ri < rs.length; ri++) t += rs[ri].width + ',' + rs[ri].height + ';';
      rects = hash(t + bb.width + bb.height) + ' (' + bb.width.toFixed(3) + ' px)'; document.body.removeChild(sp);
    } catch (e) {}
    RD.add(5, 'rect', 'ClientRects hash', rects, undefined, { mono: true, pt: noisePt(nz.cr), st: noiseSt(nz.cr) });
    var FONTS = ['Arial', 'Arial Black', 'Bahnschrift', 'Calibri', 'Cambria', 'Candara', 'Comic Sans MS', 'Consolas', 'Constantia', 'Corbel', 'Courier New', 'Ebrima', 'Franklin Gothic Medium', 'Gabriola', 'Georgia', 'Impact', 'Lucida Console', 'Lucida Sans Unicode', 'Malgun Gothic', 'Microsoft YaHei', 'MS Gothic', 'Palatino Linotype', 'Segoe Print', 'Segoe UI', 'Sylfaen', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana', 'Yu Gothic',
      'Helvetica', 'Helvetica Neue', 'Avenir', 'Futura', 'Geneva', 'Gill Sans', 'Menlo', 'Monaco', 'Optima', 'Baskerville',
      'Ubuntu', 'DejaVu Sans', 'Liberation Sans', 'Noto Sans', 'Cantarell', 'Roboto', 'Open Sans', 'Fira Sans', 'Source Sans Pro', 'Droid Sans'];
    var found = [];
    try {
      var fc = document.createElement('canvas').getContext('2d'), base = {}, bases = ['monospace', 'serif', 'sans-serif'], word = 'mmmmmmmmmmlli1WQ@#';
      for (var bi = 0; bi < bases.length; bi++) { fc.font = '72px ' + bases[bi]; base[bases[bi]] = fc.measureText(word).width; }
      for (var fi = 0; fi < FONTS.length; fi++) {
        for (var bj = 0; bj < bases.length; bj++) { fc.font = '72px "' + FONTS[fi] + '",' + bases[bj]; if (fc.measureText(word).width !== base[bases[bj]]) { found.push(FONTS[fi]); break; } }
      }
    } catch (e) {}
    RD.add(5, 'fonts', 'Fonts found', found.length + ' of ' + FONTS.length + ' tested' + (found.length ? ': ' + found.join(', ') : ''), undefined, { pt: P.ft ? (/^real$/i.test(P.ft) ? 'This computer\'s own fonts' : P.ft) : undefined });

    // Privacy and automation
    RD.add(6, 'wd', 'Automation flag', nav.webdriver ? 'Visible (navigator.webdriver is true)' : 'Hidden', undefined, { st: nav.webdriver ? ['bad', 'Visible'] : ['ok', 'Hidden'] });
    RD.add(6, 'ck', 'Cookies', nav.cookieEnabled ? 'Enabled' : 'Blocked');
    var dntTxt = function (v) { return v === '1' ? 'On' : v === '0' ? 'Off' : 'Not set'; };
    RD.add(6, 'dnt', 'Do Not Track', dntTxt(nav.doNotTrack), has('dnt') ? (P.dnt == null ? null : dntTxt(P.dnt)) : undefined);
    RD.add(6, 'gpc', 'Global Privacy Control', 'globalPrivacyControl' in nav ? (nav.globalPrivacyControl ? 'On' : 'Off') : 'Not sent', has('gpc') ? (P.gpc ? 'On' : 'Not sent') : undefined);
    RD.add(6, 'pdf', 'PDF viewer', nav.pdfViewerEnabled ? 'Built in' : 'None');
    var plugs = []; try { for (var pi = 0; pi < nav.plugins.length; pi++) plugs.push(nav.plugins[pi].name); } catch (e) {}
    RD.add(6, 'plug', 'Plugins', plugs.length ? plugs.length + ': ' + plugs.join(', ') : 'None');
    RD.add(6, 'store', 'Storage quota', nav.storage && nav.storage.estimate ? 'Reading' : 'Not reported');
    if (nav.storage && nav.storage.estimate) nav.storage.estimate().then(function (e) { RD.set('store', (e.quota / 1073741824).toFixed(1) + ' GB, ' + (e.usage / 1048576).toFixed(1) + ' MB used'); }).catch(function () { RD.set('store', 'Not reported'); });
    RD.add(6, 'perm', 'Permissions', nav.permissions ? 'Reading' : 'Not reported');
    if (nav.permissions && nav.permissions.query) {
      var names = ['notifications', 'geolocation', 'camera', 'microphone'];
      Promise.all(names.map(function (nm) { return nav.permissions.query({ name: nm }).then(function (r) { return nm + ' ' + r.state; }, function () { return nm + ' n/a'; }); }))
        .then(function (list) { RD.set('perm', list.join(', ')); });
    }
    RD.add(6, 'ps', 'Port scan protection', 'Not readable by websites', undefined, { pt: P.ps === true ? 'On' : P.ps === false ? 'Off' : undefined });

    // Network
    RD.add(7, 'ip', 'Exit IP', ipInfo.ip || 'Checking', undefined, { mono: true });
    RD.add(7, 'rtc', 'WebRTC addresses', 'Probing', undefined, { pt: P.rtc ? P.rtc + (P.rip ? ', ' + P.rip : '') : undefined });
  }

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
      RD.set('rtc', list.length ? list.join(', ') : 'No address exposed');
      window.__sgRtc = list; compare();
      try { pc.close(); } catch (e) {}
    }, 2500);
  } catch (e) { RD.set('rtc', 'WebRTC off'); window.__sgRtc = []; } }

  // ---- World map: land dots in every colour, glowing, pulled toward the pointer like water ----
  var FX = (function () {
    var cv = $('sg-dots'), hero = cv && cv.parentNode;
    if (!cv || !cv.getContext || !map.pts || !map.pts.length) return null;
    var ctx = cv.getContext('2d'), pts = map.pts, n = pts.length / 2;
    var ox = new Float32Array(n), oy = new Float32Array(n), vx = new Float32Array(n), vy = new Float32Array(n), glow = new Float32Array(n);
    var BUCKETS = 48, hue = new Uint8Array(n);
    for (var i = 0; i < n; i++) {
      // Hue runs once round the colour wheel from west to east, shifted a little by latitude and per dot.
      var h = (pts[2 * i] / map.w) * 360 + (pts[2 * i + 1] / map.h) * 40 + ((i * 37) % 23) - 11;
      hue[i] = Math.floor((((h % 360) + 360) % 360) / (360 / BUCKETS));
    }
    var still = mq('(prefers-reduced-motion: reduce)');
    var view = null, W = 0, H = 0, dpr = 1, sprites = [], dark = true, raf = 0, ptr = null, ripples = [];
    var isDark = function () {
      var t = document.documentElement.getAttribute('data-theme');
      return t ? t === 'dark' : mq('(prefers-color-scheme: dark)');
    };
    function makeSprites() {
      dark = isDark(); sprites = [];
      for (var b = 0; b < BUCKETS; b++) {
        var s = document.createElement('canvas'); s.width = s.height = 48; var c = s.getContext('2d');
        var hh = Math.round(b * (360 / BUCKETS)), g = c.createRadialGradient(24, 24, 0, 24, 24, 24);
        if (dark) {
          g.addColorStop(0, 'hsla(' + hh + ',100%,82%,1)'); g.addColorStop(0.16, 'hsla(' + hh + ',95%,64%,.95)');
          g.addColorStop(0.3, 'hsla(' + hh + ',95%,58%,.32)'); g.addColorStop(1, 'hsla(' + hh + ',95%,55%,0)');
        } else {
          g.addColorStop(0, 'hsla(' + hh + ',85%,46%,1)'); g.addColorStop(0.17, 'hsla(' + hh + ',85%,48%,.9)');
          g.addColorStop(0.3, 'hsla(' + hh + ',85%,55%,.18)'); g.addColorStop(1, 'hsla(' + hh + ',85%,60%,0)');
        }
        c.fillStyle = g; c.fillRect(0, 0, 48, 48); sprites.push(s);
      }
    }
    function size() {
      dpr = Math.min(2, window.devicePixelRatio || 1); W = hero.clientWidth; H = hero.clientHeight;
      cv.width = Math.max(1, Math.round(W * dpr)); cv.height = Math.max(1, Math.round(H * dpr));
      if (!view) { var sc = Math.max(W / map.w, H / map.h), vw = W / sc, vh = H / sc; view = { x: (map.w - vw) / 2, y: (map.h - vh) / 2, w: vw, h: vh }; }
    }
    function draw() {
      if (!view) return;
      var s = (W / view.w) * dpr, base = 2.5 * s;
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.globalCompositeOperation = dark ? 'lighter' : 'source-over';
      if (ptr && dark) {
        var hx = (ptr.x - view.x) * s, hy = (ptr.y - view.y) * s, rg = ctx.createRadialGradient(hx, hy, 0, hx, hy, 140 * dpr);
        rg.addColorStop(0, 'rgba(120,160,255,.10)'); rg.addColorStop(1, 'rgba(120,160,255,0)'); ctx.fillStyle = rg; ctx.fillRect(hx - 140 * dpr, hy - 140 * dpr, 280 * dpr, 280 * dpr);
      }
      for (var i = 0; i < n; i++) {
        var x = (pts[2 * i] + ox[i] - view.x) * s, y = (pts[2 * i + 1] + oy[i] - view.y) * s;
        if (x < -30 || y < -30 || x > cv.width + 30 || y > cv.height + 30) continue;
        var g = glow[i], r = base * (2.3 + g * 2.4);
        ctx.globalAlpha = dark ? 0.42 + g * 0.58 : 0.5 + g * 0.5;
        ctx.drawImage(sprites[hue[i]], x - r, y - r, r * 2, r * 2);
      }
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    }
    function step() {
      var R = view.w * 0.12, R2 = R * R, core = R * 0.16, moving = false, now = performance.now();
      ripples = ripples.filter(function (rp) { return now - rp.t0 < rp.life; });
      for (var i = 0; i < n; i++) {
        var hx = pts[2 * i], hy = pts[2 * i + 1], px = hx + ox[i], py = hy + oy[i], g = 0;
        if (ptr) {
          var dx = ptr.x - px, dy = ptr.y - py, d2 = dx * dx + dy * dy;
          if (d2 < R2) {
            var d = Math.sqrt(d2) || 1, f = 1 - d / R, pull = f * f * (d > core ? 0.9 : -0.7) * (R / 110);
            vx[i] += dx / d * pull; vy[i] += dy / d * pull; g = f;
          }
        }
        for (var k = 0; k < ripples.length; k++) {
          var rp = ripples[k], age = (now - rp.t0) / rp.life, rad = age * rp.reach, ex = hx - rp.x, ey = hy - rp.y;
          var dd = Math.sqrt(ex * ex + ey * ey) || 1, w = dd - rad, band = rp.reach * 0.07;
          if (w > -band && w < band) {
            var amp = Math.cos(w / band * Math.PI / 2) * (1 - age) * rp.amp;
            vx[i] += ex / dd * amp; vy[i] += ey / dd * amp; if (amp > g) g = Math.min(1, amp * 1.4);
          }
        }
        vx[i] = (vx[i] - ox[i] * 0.05) * 0.87; vy[i] = (vy[i] - oy[i] * 0.05) * 0.87;
        ox[i] += vx[i]; oy[i] += vy[i];
        glow[i] += (g - glow[i]) * 0.16;
        if (!moving && (glow[i] > 0.004 || vx[i] * vx[i] + vy[i] * vy[i] > 0.0004 || ox[i] * ox[i] + oy[i] * oy[i] > 0.01)) moving = true;
      }
      return moving || ripples.length > 0 || Boolean(ptr);
    }
    function loop() { raf = 0; var more = step(); draw(); if (more) raf = requestAnimationFrame(loop); }
    function kick() { if (still) { draw(); return; } if (!raf) raf = requestAnimationFrame(loop); }
    var toMap = function (e) { var r = cv.getBoundingClientRect(); return { x: view.x + (e.clientX - r.left) / Math.max(1, r.width) * view.w, y: view.y + (e.clientY - r.top) / Math.max(1, r.height) * view.h }; };
    if (!still) {
      hero.addEventListener('pointermove', function (e) { if (!view) return; ptr = toMap(e); kick(); });
      hero.addEventListener('pointerleave', function () { ptr = null; kick(); });
      hero.addEventListener('pointerdown', function (e) { if (!view) return; var p = toMap(e); ripples.push({ x: p.x, y: p.y, t0: performance.now(), life: 1600, reach: view.w * 0.45, amp: 1.6 }); kick(); });
    }
    document.addEventListener('sgtheme', function () { makeSprites(); draw(); });
    try { window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () { makeSprites(); draw(); }); } catch (e) {}
    window.addEventListener('resize', function () { size(); draw(); });
    makeSprites(); size(); draw();
    return {
      view: function (x, y, w, h) { view = { x: x, y: y, w: w, h: h }; size(); draw(); },
      ripple: function (x, y) { if (still || !view) return; ripples.push({ x: x, y: y, t0: performance.now(), life: 2200, reach: view.w * 0.6, amp: 1.1 }); kick(); }
    };
  })();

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
      if (hd.f && typeof hd.f === 'object') prof = hd.f;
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
  window.__sgProf = prof && typeof prof === 'object' ? prof : null;
  var rdSec = $('rd'); if (rdSec) rdSec.className = 'panel rd' + (window.__sgProf ? '' : ' noset');
  try { collect(window.__sgProf); } catch (e) { /* a value that cannot be read stays out */ }
  RD.build();
  probeRtc();
  var cp = $('rd-copy');
  if (cp) cp.addEventListener('click', function () {
    var txt = RD.text(), ok = function () { cp.textContent = 'Copied'; setTimeout(function () { cp.textContent = 'Copy all'; }, 1800); };
    var old = function () { try { var ta = document.createElement('textarea'); ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta); ok(); } catch (e) {} };
    try { navigator.clipboard.writeText(txt).then(ok, old); } catch (e) { old(); }
  });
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
    if (FX) FX.view(vx, vy, vw, vh);
  }
  window.addEventListener('resize', function () { frameMap(); });
  function render() {
    if (ipInfo.ip) { setText('ip', ipInfo.ip); RD.set('ip', ipInfo.ip); }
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
      if (!window.__sgRtc.length) { setState('c-rtc', 'ok', 'No leak', 'WebRTC shows no address'); RD.set('rtc', 'No address exposed', ['ok', 'No leak']); }
      else if (!leak.length) { setState('c-rtc', 'ok', 'Proxy IP', 'WebRTC shows only the proxy address'); RD.set('rtc', window.__sgRtc.join(', '), ['ok', 'Proxy IP']); }
      else { setState('c-rtc', 'bad', 'Leak', 'WebRTC shows ' + leak.join(', ')); RD.set('rtc', window.__sgRtc.join(', '), ['bad', 'Leak']); }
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
    if (FX && lastPin) FX.ripple(lastPin[0], lastPin[1]);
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
  const mapJson = `{"w":${MAP_W},"h":${MAP_H},"top":${LAT_TOP},"bottom":${LAT_BOTTOM},"pts":${a.mapPts}}`;
  // What the profile is set to, for the "Set in this profile" column (null: the column is left out).
  const fpJson = profileData.fp && typeof profileData.fp === 'object' ? JSON.stringify(profileData.fp).replace(/</g, '\\u003c') : 'null';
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
  <canvas id="sg-dots" aria-hidden="true"></canvas>
  <svg id="sg-map" viewBox="0 0 ${MAP_W} ${MAP_H}" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
    <defs><filter id="sgBlur" x="-200%" y="-200%" width="500%" height="500%"><feGaussianBlur stdDeviation="10"/></filter></defs>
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
  <section class="panel rd${fpJson === 'null' ? ' noset' : ''}" id="rd" aria-labelledby="fp-h">
    <div class="panel-h"><h2 id="fp-h">What websites can read</h2><div class="rd-sum"><span class="state" id="rd-n">Reading</span><span class="state ok" id="rd-ok" hidden></span><span class="state bad" id="rd-bad" hidden></span><button type="button" class="rd-copy" id="rd-copy">Copy all</button></div></div>
    <div class="rd-head" aria-hidden="true"><span>Item</span><span>What websites see</span><span class="hp">Set in this profile</span><span>Result</span></div>
    <div id="rd-groups"><p class="rd-g" style="padding:12px 16px;color:var(--dim);font-size:13px">Reading this browser's values</p></div>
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
<script>(${pageScript.toString()})(${seedJson}, ${mapJson}, ${fpJson});</script>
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
  if (profileData.fp && typeof profileData.fp === 'object') data.f = profileData.fp;
  const b64 = Buffer.from(JSON.stringify(data), 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${HOSTED_START_URL}#d=${b64}`;
}

// What the profile is set to, in the short shape the page reads (the "Set in this profile" column).
// cfg is the launch's fingerprint config (buildFingerprintConfig), extra.ua its user agent bundle. A key
// left out means "nothing to compare"; null means the profile keeps this computer's own value. The
// profile's seed, proxy login and font lists are never included.
function profileSummary(cfg = {}, extra = {}) {
  const c = cfg || {};
  const ua = extra.ua || {};
  const meta = ua.userAgentMetadata || null;
  const media = c.mediaDevices && c.mediaSet
    ? { mic: (c.mediaSet.mics || []).length, spk: (c.mediaSet.spks || []).length, cam: (c.mediaSet.cams || []).length }
    : null;
  const out = {
    os: extra.os ? String(extra.os) : '',
    en: extra.engine ? String(extra.engine) : '',
    ua: ua.userAgent ? String(ua.userAgent) : undefined,
    pf: c.navPlatform ? String(c.navPlatform) : undefined,
    lg: Array.isArray(c.langs) && c.langs.length ? c.langs.map(String) : undefined,
    ui: c.uiLocale ? String(c.uiLocale) : '',
    tz: c.timezone ? String(c.timezone) : null,
    cpu: c.cores == null ? null : Number(c.cores),
    mem: c.nativeEngine ? (c.memNative == null ? null : Number(c.memNative)) : (c.mem == null ? null : Number(c.mem)),
    sc: c.screenW && c.screenH ? [Number(c.screenW), Number(c.screenH)] : null,
    av: c.availW && c.availH ? [Number(c.availW), Number(c.availH)] : null,
    gn: c.nativeEngine ? 1 : 0,
    gv: c.webglVendor ? String(c.webglVendor) : '',
    gr: c.webglRenderer ? String(c.webglRenderer) : '',
    gpu: c.webgpuDisabled ? 'off' : 'on',
    rtc: c.webrtcMode ? String(c.webrtcMode) : '',
    rip: c.webrtcReplaceIp ? String(c.webrtcReplaceIp) : '',
    dnt: c.dnt == null ? null : String(c.dnt),
    gpc: Boolean(c.gpc),
    md: media,
    sv: c.speechVoices !== false,
    ft: extra.fonts ? String(extra.fonts) : '',
    ps: Boolean(c.portScan),
    nz: c.noise ? { cv: c.noise.canvas !== false, wg: c.noise.webgl !== false, au: c.noise.audio !== false, cr: c.noise.clientRects !== false } : undefined
  };
  if (meta) {
    const brands = (list) => (Array.isArray(list) ? list.map((b) => ({ brand: String(b.brand), version: String(b.version) })) : undefined);
    out.ch = {
      platform: meta.platform || '', platformVersion: meta.platformVersion || '', architecture: meta.architecture || '',
      bitness: meta.bitness || '', model: meta.model || '', mobile: Boolean(meta.mobile),
      brands: brands(meta.brands), fullVersionList: brands(meta.fullVersionList)
    };
  }
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

module.exports = { renderStartPage, hostedStartUrl, profileSummary, HOSTED_START_URL, FREE_TOOLS, CHECKERS, escapeHtml };
