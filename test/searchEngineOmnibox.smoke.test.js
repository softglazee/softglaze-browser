'use strict';
// CDP smoke: a real Chromium launched on a throwaway user-data dir with the profile extension that
// writeFingerprintExtension generates. The omnibox's own decision is read from chrome://omnibox (the
// debug page runs the same autocomplete the address bar does), so no OS input or screen capture is
// used. Skipped when no Chromium binary is available (CI). Set SG_SMOKE_CHROMIUM to a chrome.exe to
// force one; otherwise the dev checkout's ungoogled-chromium and Chrome for Testing are tried.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { resolveSearchEngine, chromiumSearchProvider } = require('../src/main/searchEngines');
const engine = require('../src/main/browserEngine');

function findBinaries() {
  const out = [];
  const forced = process.env.SG_SMOKE_CHROMIUM;
  if (forced) return fs.existsSync(forced) ? [{ label: 'forced', exe: forced, ungoogled: /ungoogled/i.test(forced) }] : [];
  const roots = [path.resolve(__dirname, '..'), 'G:/softglaze-browser/softglaze-browser'];
  for (const r of roots) {
    const fp = path.join(r, 'fp-chromium');
    try {
      for (const d of fs.readdirSync(fp)) {
        const exe = path.join(fp, d, 'chrome.exe');
        if (fs.existsSync(exe)) { out.push({ label: 'ungoogled-chromium', exe, ungoogled: true }); break; }
      }
    } catch (e) { /* none */ }
    const cft = path.join(r, 'chrome', 'chrome-win', 'chrome.exe');
    if (fs.existsSync(cft)) out.push({ label: 'chrome-for-testing', exe: cft, ungoogled: false });
    if (out.length) break;
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withBrowser(exe, userDataDir, extDir, fn) {
  const puppeteer = require('puppeteer-core');
  const args = [`--user-data-dir=${userDataDir}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
    '--test-type', `--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`, 'about:blank'];
  // A previous launch of the same profile leaves its port file behind: never read that one.
  try { fs.unlinkSync(path.join(userDataDir, 'DevToolsActivePort')); } catch (e) { /* none */ }
  const proc = spawn(exe, args, { stdio: 'ignore' });
  try {
    let port = '';
    for (let i = 0; i < 80 && !port; i++) {
      await sleep(500);
      try { port = fs.readFileSync(path.join(userDataDir, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch (e) { /* not yet */ }
    }
    assert.ok(port, 'browser did not start');
    const browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${port}`, defaultViewport: null });
    try { return await fn(browser); } finally { browser.disconnect(); }
  } finally {
    // The process tree can outlive the spawned pid on Windows, so end everything that was started on
    // this throwaway profile by its command line.
    spawnSync('powershell', ['-NoProfile', '-Command',
      `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(path.dirname(userDataDir))}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`]);
    spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F']);
    // Relaunching the same profile before every helper process is gone would hand off to the dying
    // instance: wait until Chromium's lockfile can be removed.
    for (let i = 0; i < 40; i++) {
      try { fs.unlinkSync(path.join(userDataDir, 'lockfile')); break; } catch (e) { if (e.code === 'ENOENT') break; await sleep(500); }
    }
  }
}

// Default match of the address bar's autocomplete for each input, via chrome://omnibox.
async function omniboxDestinations(browser, inputs) {
  const page = await browser.newPage();
  await page.goto('chrome://chrome-urls/', { waitUntil: 'load' });
  await sleep(800);
  await page.evaluate(() => {
    const r = document.querySelector('chrome-urls-app').shadowRoot;
    [...r.querySelectorAll('cr-button')].forEach((b) => { if (/enable/i.test(b.innerText)) b.click(); });
  });
  await sleep(800);
  await page.goto('chrome://omnibox/', { waitUntil: 'load' });
  await sleep(1500);
  const out = {};
  for (const q of inputs) {
    out[q] = await page.evaluate(async (query) => {
      const find = (root, sel) => {
        const r = root.querySelector(sel); if (r) return r;
        for (const e of root.querySelectorAll('*')) if (e.shadowRoot) { const x = find(e.shadowRoot, sel); if (x) return x; }
        return null;
      };
      const input = find(document, 'input[type=text]') || find(document, 'input');
      input.focus(); input.value = query;
      input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      await new Promise((r) => setTimeout(r, 2500));
      const rows = [];
      const walk = (root) => {
        for (const e of root.querySelectorAll('*')) if (e.shadowRoot) walk(e.shadowRoot);
        root.querySelectorAll('tr').forEach((t) => rows.push(t.innerText.replace(/\s+/g, ' ')));
      };
      walk(document);
      return rows.filter((r) => /https?:\/\//.test(r)).slice(0, 8);
    }, q);
  }
  await page.close();
  return out;
}

const bins = findBinaries();
let puppeteerOk = true;
try { require.resolve('puppeteer-core'); } catch (e) { puppeteerOk = false; }
const skip = process.platform !== 'win32' || !bins.length || !puppeteerOk
  ? 'no Windows Chromium binary / puppeteer-core available' : false;

for (const bin of bins) {
  test(`${bin.label}: phrases search with Google, domains open as sites, and relaunch keeps it`, { skip, timeout: 240000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-omni-'));
    const udd = path.join(dir, 'profile');
    fs.mkdirSync(udd);
    try {
      const fp = { nativeEngine: true };
      const google = resolveSearchEngine(undefined);
      const extDir = await engine.writeFingerprintExtension(udd, fp, { searchProvider: chromiumSearchProvider(google) });
      // Launch 1 (new profile) and launch 2 (same profile again = an existing profile on its next launch).
      for (const launch of [1, 2]) {
        const res = await withBrowser(bin.exe, udd, extDir, (b) => omniboxDestinations(b, ['test keyword', 'example.com']));
        const phrase = res['test keyword'][0] || '';
        assert.match(phrase, /https:\/\/www\.google\.com\/search\?q=test\+keyword/, `launch ${launch}: ${phrase}`);
        assert.doesNotMatch(phrase, /nosearch|http:\/\/test/i, `launch ${launch}`);
        const domain = res['example.com'].join('\n');
        assert.match(domain, /http:\/\/example\.com\//, `launch ${launch}: a typed domain is offered as a site\n${domain}`);
      }
      // The same existing profile switched to Bing in the editor takes effect on the next launch.
      const bing = resolveSearchEngine('bing');
      const extDir2 = await engine.writeFingerprintExtension(udd, fp, { searchProvider: chromiumSearchProvider(bing) });
      const res = await withBrowser(bin.exe, udd, extDir2, (b) => omniboxDestinations(b, ['test keyword']));
      assert.match(res['test keyword'][0] || '', /https:\/\/www\.bing\.com\/search\?q=test(\+|%20)keyword/);
    } finally {
      // Chromium helpers can hold files for a moment after the kill; a leftover temp dir is harmless.
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); } catch (e) { /* ignore */ }
    }
  });
}

if (!bins.length || skip) test('omnibox smoke (skipped: no Chromium binary available)', { skip: skip || 'no binary' }, () => {});
