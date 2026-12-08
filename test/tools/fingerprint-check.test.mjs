import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  tzOffsetMinutes, baseLang, parseAcceptLanguage, languageFitsCountry, parseUserAgent, hintsOs, platformMatchesOs,
  osConsistency, headlessHints, isPrivateIp, parseCandidate, evaluateWebrtc, runChecks, summarize, shortHash,
  formatReport, clockOffsetSeconds
} from '../../src/shared/tools/fingerprint-core.mjs';

const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15';
const AND = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

test('time zone offsets compare by clock, not by name', () => {
  const d = new Date('2026-12-08T12:00:00Z');
  assert.equal(tzOffsetMinutes('UTC', d), 0);
  assert.equal(tzOffsetMinutes('Asia/Kolkata', d), 330);
  assert.equal(tzOffsetMinutes('Asia/Calcutta', d), tzOffsetMinutes('Asia/Kolkata', d));
  assert.equal(tzOffsetMinutes('America/New_York', d), -300);
  assert.equal(tzOffsetMinutes('Not/AZone', d), null);
});

test('languages', () => {
  assert.equal(baseLang('pt-BR'), 'pt');
  assert.equal(baseLang('zh_Hant'), 'zh');
  assert.deepEqual(parseAcceptLanguage('de-DE,de;q=0.9,en;q=0.8,*;q=0.1'), ['de-DE', 'de', 'en']);
  assert.deepEqual(parseAcceptLanguage(''), []);
  assert.equal(languageFitsCountry(['en-US', 'en'], 'DE'), false);
  assert.equal(languageFitsCountry(['en-US', 'de'], 'DE'), true);
  assert.equal(languageFitsCountry(['en-US'], 'ZZ'), null);
  assert.equal(languageFitsCountry([], 'DE'), null);
});

test('user agent parsing', () => {
  assert.deepEqual(parseUserAgent(WIN), { os: 'Windows', browser: 'Chrome', major: 131, headless: false });
  assert.equal(parseUserAgent(MAC).os, 'macOS');
  assert.equal(parseUserAgent(MAC).browser, 'Safari');
  assert.equal(parseUserAgent(AND).os, 'Android');
  assert.equal(parseUserAgent(WIN + ' Edg/131.0').browser, 'Edge');
  assert.equal(parseUserAgent('HeadlessChrome/120 Linux').headless, true);
});

test('OS consistency', () => {
  assert.equal(platformMatchesOs('Windows', 'Win32'), true);
  assert.equal(platformMatchesOs('Windows', 'MacIntel'), false);
  assert.equal(platformMatchesOs('Android', 'Linux armv81'), true);
  assert.equal(hintsOs('macOS'), 'macOS');
  assert.equal(osConsistency({ userAgent: WIN, platform: 'Win32', hintsPlatform: 'Windows' }).ok, true);
  const bad = osConsistency({ userAgent: WIN, platform: 'MacIntel', hintsPlatform: 'macOS' });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.reasons, ['platform', 'hints']);
  assert.equal(osConsistency({ userAgent: 'curl/8', platform: '', hintsPlatform: '' }).ok, null);
});

test('headless hints', () => {
  assert.deepEqual(headlessHints({ webdriver: false, userAgent: WIN, languages: ['en'], pluginsLength: 5, hasChromeObject: true, isChromium: true }), []);
  const h = headlessHints({ webdriver: true, userAgent: 'HeadlessChrome/120', languages: [], pluginsLength: 0, hasChromeObject: false, isChromium: true });
  assert.deepEqual(h, ['webdriver', 'headless-ua', 'no-languages', 'no-chrome-object', 'no-plugins']);
  // a phone has no plugins and that is normal
  assert.deepEqual(headlessHints({ webdriver: false, userAgent: AND, languages: ['en'], pluginsLength: 0, hasChromeObject: true, isChromium: true }), []);
});

test('private addresses', () => {
  for (const ip of ['10.0.0.4', '192.168.1.5', '172.16.0.1', '172.31.9.9', '127.0.0.1', '169.254.1.1', '100.64.0.1', '::1', 'fe80::1', 'fd12::1']) assert.equal(isPrivateIp(ip), true, ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2001:4860:4860::8888']) assert.equal(isPrivateIp(ip), false, ip);
});

test('ICE candidates', () => {
  assert.deepEqual(parseCandidate('candidate:1 1 udp 2113937151 192.168.1.5 54321 typ host generation 0'), { ip: '192.168.1.5', type: 'host', kind: 'private' });
  assert.deepEqual(parseCandidate('candidate:2 1 udp 1677729535 203.0.113.9 40000 typ srflx raddr 0.0.0.0 rport 0'), { ip: '203.0.113.9', type: 'srflx', kind: 'public' });
  assert.deepEqual(parseCandidate('candidate:3 1 udp 2113937151 4b1c2d3e-aaaa-bbbb-cccc-0123456789ab.local 50000 typ host'), { ip: '4b1c2d3e-aaaa-bbbb-cccc-0123456789ab.local', type: 'host', kind: 'mdns' });
  assert.equal(parseCandidate(''), null);
  assert.equal(parseCandidate('not a candidate'), null);
});

test('WebRTC verdict', () => {
  const c = (l) => parseCandidate(l);
  const host = c('candidate:1 1 udp 2113937151 192.168.1.5 54321 typ host');
  const same = c('candidate:2 1 udp 1677729535 203.0.113.9 40000 typ srflx raddr 0.0.0.0 rport 0');
  const other = c('candidate:3 1 udp 1677729535 198.51.100.7 40001 typ srflx raddr 0.0.0.0 rport 0');
  assert.equal(evaluateWebrtc([], '203.0.113.9').ok, null);
  const a = evaluateWebrtc([host, same], '203.0.113.9');
  assert.equal(a.ok, true);
  assert.deepEqual(a.localIps, ['192.168.1.5']);
  const b = evaluateWebrtc([host, same, other], '203.0.113.9');
  assert.equal(b.ok, false);
  assert.deepEqual(b.different, ['198.51.100.7']);
  assert.equal(evaluateWebrtc([same], null).ok, null);
});

test('the five checks and the summary', () => {
  const now = new Date('2026-12-08T12:00:00Z');
  const base = { geo: { countryCode: 'DE', timezone: 'Europe/Berlin' }, browserTimeZone: 'Europe/Berlin', languages: ['de-DE'], webrtc: { ok: true, different: [] }, userAgent: WIN, platform: 'Win32', hintsPlatform: 'Windows', headless: [], now };
  let r = runChecks(base);
  assert.deepEqual(r.map((x) => x.id), ['timezone', 'language', 'webrtc', 'os', 'headless']);
  assert.ok(r.every((x) => x.status === 'ok'));
  assert.deepEqual(summarize(r), { warn: 0, judged: 5, skipped: 0 });

  r = runChecks({ ...base, browserTimeZone: 'Asia/Karachi', languages: ['en-US'], webrtc: { ok: false, different: ['1.2.3.4'] }, headless: ['webdriver'] });
  assert.deepEqual(r.map((x) => x.status), ['warn', 'warn', 'warn', 'ok', 'warn']);
  assert.equal(summarize(r).warn, 4);

  r = runChecks({ ...base, geo: null, webrtc: null });
  assert.deepEqual(r.map((x) => x.status), ['skip', 'skip', 'skip', 'ok', 'ok']);
  assert.deepEqual(summarize(r), { warn: 0, judged: 2, skipped: 3 });
});

test('hash is short, stable and not the input', async () => {
  const a = await shortHash('canvas-data');
  assert.match(a, /^[0-9a-f]{12}$/);
  assert.equal(a, await shortHash('canvas-data'));
  assert.notEqual(a, await shortHash('canvas-data2'));
});

test('report text', () => {
  const t = formatReport({
    title: 'Browser fingerprint report', stamp: '2026-12-08', summary: '1 mismatch found.',
    groups: [{ title: 'Locale', rows: [['Time zone', 'Europe/Berlin'], ['Languages', 'de-DE']] }],
    checks: [{ mark: '!', label: 'WebRTC', text: 'A different public IP shows.' }]
  });
  assert.equal(t, 'Browser fingerprint report\n2026-12-08\n\n1 mismatch found.\n\n[!] WebRTC: A different public IP shows.\n\nLOCALE\nTime zone: Europe/Berlin\nLanguages: de-DE\n');
});

test('clock offset', () => {
  assert.equal(clockOffsetSeconds(10_000, 4_000, 0), 6);
  assert.equal(clockOffsetSeconds(10_000, 10_000, 200), 0);
  assert.equal(clockOffsetSeconds(1_000, 4_000, 0), -3);
});
