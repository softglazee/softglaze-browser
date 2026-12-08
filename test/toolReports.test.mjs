// node --test test/toolReports.test.mjs
// Tools report builders: redaction, stable JSON schema, footer, AI prompt, and the profile test analysis.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  maskIp, maskName, scrub, buildReport, toMarkdown, toText, toJson, aiPrompt, footerLine, reportFileName, REPORT_SCHEMA, REPORT_SCHEMA_VERSION,
  prepareProfileTest, prepareProxyConverter, prepareCookieConverter, prepareTimezone, prepareProfileCsv, prepareUsernameBuilder, TOOL_IDS
} from '../src/renderer/lib/toolReports.mjs';
import { analyzeProfileTest } from '../src/renderer/lib/profileTest.mjs';

const ctx = { version: '1.0.31', date: new Date('2026-12-09T10:00:00Z') };
const SECRET = 'Sup3rS3cret';

test('maskIp: IPv4, IPv6 and host names', () => {
  assert.equal(maskIp('203.0.113.45'), '203.0.*.*');
  assert.equal(maskIp('2001:db8:1:2::5'), '2001:db8:*');
  assert.match(maskIp('proxy.example.com'), /^p\*+\.com$/);
  assert.equal(maskIp(''), '');
  assert.equal(maskName('alice', false), 'al***');
  assert.equal(maskName('alice', true), 'alice');
});

test('scrub removes URL logins and masks addresses', () => {
  assert.equal(scrub('socks5://bob:hunter2@203.0.113.9:1080'), 'socks5://bo*:[hidden]@203.0.*.*:1080');
  assert.ok(!scrub('x http://u:pw@h.com').includes('pw@'));
});

test('proxy converter report never holds a password and masks hosts by default', () => {
  const input = prepareProxyConverter({
    title: 'T', summary: 's', format: 'host:port:user:pass',
    counts: { total: 3, output: 2, duplicates: 1, skipped: 1, noCredentials: 0 },
    rows: [{ protocol: 'http', host: '203.0.113.10', port: 8080, username: 'alice', password: SECRET }],
    errors: [{ line: 3, text: `bob:${SECRET}@bad`, reason: 'format' }]
  }, { revealIp: false });
  const all = toMarkdown(buildReport(input, ctx)) + toText(buildReport(input, ctx)) + toJson(buildReport(input, ctx));
  assert.ok(!all.includes(SECRET));
  assert.ok(!all.includes('203.0.113.10'));
  assert.ok(all.includes('203.0.*.*'));
  const full = toMarkdown(buildReport(prepareProxyConverter({ title: 'T', summary: '', format: 'x', counts: { total: 1, output: 1, duplicates: 0, skipped: 0, noCredentials: 0 }, rows: [{ protocol: 'http', host: '203.0.113.10', port: 8080, username: 'alice', password: SECRET }], errors: [] }, { revealIp: true }), { ...ctx, revealIp: true }));
  assert.ok(full.includes('203.0.113.10') && full.includes('alice') && !full.includes(SECRET));
});

test('cookie report hides every value but keeps names, domains and the value length', () => {
  const r = buildReport(prepareCookieConverter({
    title: 'C', summary: '', outputFormat: 'json', stats: { inputFormat: 'netscape', output: 1, domains: 1, invalid: 0, expiredKept: 0 },
    cookies: [{ name: 'sid', value: SECRET, domain: '.example.com', path: '/', secure: true, httpOnly: true, sameSite: 'Lax', expires: 1893456000 }], messages: []
  }), ctx);
  const text = toMarkdown(r) + toJson(r);
  assert.ok(!text.includes(SECRET));
  assert.match(text, /sid @ \.example\.com\//);
  assert.match(text, /\[hidden\] \(11 characters\)/);
});

test('profile CSV report hides proxy passwords and account passwords', () => {
  const r = buildReport(prepareProfileCsv({
    title: 'P', summary: '', issues: [{ code: 'x', row: 2, bad: true, text: 'Fix it' }],
    rows: [{ title: 'Shop-01', group: 'Shop', os: 'Windows', browser: 'Chromium', proxy: `203.0.113.10:8080:alice:${SECRET}`, protocol: 'HTTP', url: '', user: 'acct1', pass: SECRET },
      { title: 'Shop-02', proxy: `socks5://bob:${SECRET}@198.51.100.7:1080`, user: '', pass: '' }]
  }, { revealIp: false }), ctx);
  const text = toMarkdown(r) + toText(r) + toJson(r);
  assert.ok(!text.includes(SECRET));
  assert.ok(!text.includes('203.0.113.10') && !text.includes('198.51.100.7'));
  assert.match(text, /\[hidden\]/);
});

test('profile test report: IP masked by default, full behind the toggle, footer line, JSON schema', async () => {
  const data = JSON.parse(readFileSync(new URL('../src/shared/tools/timezone-matcher.data.json', import.meta.url), 'utf8'));
  const result = {
    profile: { title: 'Shop-01', proxy: { country: 'DE' } },
    env: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36', languages: ['en-US'], platform: 'Win32', timezone: 'America/New_York', hints: { platform: 'Windows', brands: [] }, webdriver: false, pluginsLength: 5, hasChromeObject: true },
    webrtcIps: ['203.0.113.77'], exit: { ip: '203.0.113.77', country: 'DE', timezone: 'Europe/Berlin', city: 'Berlin' }
  };
  const a = analyzeProfileTest(result, data, new Date('2026-12-09T10:00:00Z'));
  assert.equal(a.checks.find((c) => c.id === 'timezone').status, 'warn');
  assert.equal(a.fixes.timezone, 'Europe/Berlin');
  assert.ok(a.fixes.languages.header.startsWith('de-DE'));
  const input = (reveal) => prepareProfileTest({ title: 'Test', profileTitle: 'Shop-01', summary: '2 of 5', geo: a.geo, facts: { countryText: 'Germany (DE)', webrtcIps: result.webrtcIps, timezone: 'America/New_York', languages: ['en-US'], platform: 'Win32', hintsText: 'Windows', screenText: '1920 x 1080', cpuText: '8 / 8 GB', webglVendor: 'v', webglRenderer: 'r' }, checks: [{ id: 'timezone', label: 'Timezone', status: 'warn', text: 'mismatch' }], ua: result.env.userAgent }, { revealIp: reveal });
  const masked = toMarkdown(buildReport(input(false), ctx));
  assert.ok(!masked.includes('203.0.113.77') && masked.includes('203.0.*.*'));
  const revealed = toMarkdown(buildReport(input(true), { ...ctx, revealIp: true }));
  assert.ok(revealed.includes('203.0.113.77'));
  const rep = buildReport(input(false), ctx);
  assert.equal(footerLine(rep), 'Generated by SoftGlaze Browser 1.0.31 on 2026-12-09');
  assert.ok(toMarkdown(rep).trimEnd().endsWith('Generated by SoftGlaze Browser 1.0.31 on 2026-12-09'));
  assert.ok(toText(rep).trimEnd().endsWith('Generated by SoftGlaze Browser 1.0.31 on 2026-12-09'));
  const json = JSON.parse(toJson(rep));
  assert.equal(json.schema, REPORT_SCHEMA);
  assert.equal(json.schemaVersion, REPORT_SCHEMA_VERSION);
  assert.deepEqual(Object.keys(json), ['schema', 'schemaVersion', 'tool', 'title', 'generatedBy', 'generatedAt', 'redaction', 'summary', 'groups', 'checks', 'notes', 'footer']);
  assert.deepEqual(json.generatedBy, { app: 'SoftGlaze Browser', version: '1.0.31' });
  assert.equal(json.redaction.fullIps, false);
  assert.equal(json.redaction.passwords, false);
  assert.equal(reportFileName(rep, 'md'), 'softglaze-profile-test-2026-12-09.md');
});

test('AI prompt: tailored per tool, asks for the app language, says secrets are removed, ends with the footer', () => {
  for (const tool of TOOL_IDS) {
    const rep = buildReport({ tool, title: tool, summary: '', groups: [], checks: [] }, ctx);
    const p = aiPrompt(rep, { language: 'German' });
    assert.match(p, /SoftGlaze Browser/);
    assert.match(p, /answer in German/);
    assert.match(p, /do not ask me for passwords/);
    assert.ok(p.trimEnd().endsWith('Generated by SoftGlaze Browser 1.0.31 on 2026-12-09'), tool);
  }
  assert.notEqual(aiPrompt(buildReport({ tool: 'timezone', title: 'x' }, ctx)), aiPrompt(buildReport({ tool: 'profileCsv', title: 'x' }, ctx)));
});

test('timezone report carries the settings', () => {
  const r = buildReport(prepareTimezone({ title: 'Z', summary: '', country: 'Germany', zone: 'Europe/Berlin', header: 'de-DE,de;q=0.9', tags: ['de-DE', 'de'], rows: [['Offset', 'UTC+01:00']] }), ctx);
  assert.match(toMarkdown(r), /Europe\/Berlin/);
});

test('username builder report never holds the password and masks the host and account name', () => {
  const r = buildReport(prepareUsernameBuilder({
    title: 'U', summary: '', template: '{user}-country-{country}', count: 3, sample: ['cust123-country-us', 'cust123-country-de'], format: 'host:port:user:pass',
    host: 'gate.example.com', port: '7000', protocol: 'http', hasPassword: true, codeCase: 'lower', sessionLength: 8, charset: 'alnum', problems: []
  }, { revealIp: false }), ctx);
  const text = toMarkdown(r) + toJson(r);
  assert.ok(!text.includes('cust123') && !text.includes('gate.example.com'));
  assert.match(text, /\[hidden\]/);
  assert.match(text, /\{user\}-country-\{country\}/);
});
