import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertCookies } from '../src/shared/tools/cookie-converter.mjs';

// Cookie files exported from the competitor apps are imported into a profile with Tools > Cookie
// Converter (file picker, auto-detected JSON or Netscape, profile picker). These are the shapes the
// vendors document for their exports; each must convert without errors to what the app's importer reads.
const here = path.dirname(fileURLToPath(import.meta.url));
const read = (...p) => fs.readFileSync(path.join(here, '..', ...p), 'utf8');
const T = (...f) => f.join('\t');
const convert = (text) => convertCookies(text, { input: 'auto', output: 'softglaze' });

test('Octo Browser JSON export (domain, expirationDate, hostOnly, httpOnly, name, path, sameSite, secure, value)', () => {
  const r = convert(JSON.stringify([{ domain: '.example.com', expirationDate: 1900000000, hostOnly: false, httpOnly: true, name: 'sid', path: '/', sameSite: 'no_restriction', secure: true, value: 'abc' }]));
  assert.equal(r.errors.length, 0);
  assert.equal(r.inputFormat, 'json');
  assert.deepEqual(JSON.parse(r.output), [{ name: 'sid', value: 'abc', domain: '.example.com', path: '/', secure: true, httpOnly: true, sameSite: 'None', expires: 1900000000 }]);
});

test('Incogniton and Dolphin JSON exports (session flag, hostOnly, fractional expiry)', () => {
  const r = convert(JSON.stringify([
    { path: '/', session: false, domain: 'host.example.com', hostOnly: true, sameSite: 'lax', name: 'a', httpOnly: false, secure: true, value: '1', expirationDate: 1900000000.5 },
    { path: '/', session: true, domain: '.example.com', hostOnly: false, sameSite: 'unspecified', name: 'b', httpOnly: false, secure: false, value: '2' }
  ]));
  assert.equal(r.errors.length, 0);
  const out = JSON.parse(r.output);
  assert.equal(out[0].domain, 'host.example.com');
  assert.equal(out[0].sameSite, 'Lax');
  assert.equal(out[0].expires, 1900000000);
  assert.equal(out[1].expires, undefined);
});

test('GoLogin and Kameleo JSON exports (url instead of domain, storeId)', () => {
  const r = convert(JSON.stringify([
    { url: 'https://www.example.com/', domain: '.example.com', name: 'n', value: 'v', hostOnly: false, path: '/', secure: true, sameSite: 'strict', httpOnly: true, session: false, expirationDate: 1900000000 },
    { domain: '.k.example.com', hostOnly: false, httpOnly: true, name: 'k', path: '/', sameSite: 'lax', secure: true, value: 'v', expirationDate: 1900000000, storeId: '0' }
  ]));
  assert.equal(r.errors.length, 0);
  assert.equal(r.cookies.length, 2);
});

test('AdsPower style: expires and sameSite unspecified', () => {
  const r = convert(JSON.stringify([{ name: 'a', value: '1', domain: '.ads.com', path: '/', httpOnly: true, secure: true, session: false, expires: 1900000000, sameSite: 'unspecified' }]));
  assert.equal(r.errors.length, 0);
  assert.equal(JSON.parse(r.output)[0].expires, 1900000000);
});

test('Netscape cookies.txt (Octo, Undetectable.io and browser extensions), HttpOnly prefix included', () => {
  const txt = ['# Netscape HTTP Cookie File', T('.example.com', 'TRUE', '/', 'TRUE', '1900000000', 'sid', 'abc'), '#HttpOnly_' + T('.example.com', 'TRUE', '/', 'TRUE', '1900000000', 'auth', 'x')].join('\r\n');
  const r = convert(txt);
  assert.equal(r.errors.length, 0);
  assert.equal(r.inputFormat, 'netscape');
  assert.deepEqual(JSON.parse(r.output).map((c) => c.httpOnly), [false, true]);
});

test('a file with no cookies in it says so instead of importing nothing', () => {
  const r = convert('this is not a cookie file');
  assert.equal(r.cookies.length, 0);
  assert.ok(r.errors.length > 0);
});

test('the migration page points to the Cookie Converter, and that tool imports into a chosen profile', () => {
  const ui = read('src', 'renderer', 'components', 'MigrationSettings.jsx');
  assert.match(ui, /to="\/tools\/cookie-converter"/);
  assert.match(ui, /migration\.cookieFileHint/);
  const app = read('src', 'renderer', 'App.jsx');
  assert.match(app, /path="\/tools\/cookie-converter"/);
  const page = read('src', 'renderer', 'pages', 'tools', 'CookieConverterPage.jsx');
  assert.match(page, /softglazeApi\.profiles\.importCookies\(Number\(profileId\)/);
  assert.match(page, /ProfilePicker/);
});

test('the hint is translated in every language', () => {
  const dir = path.join(here, '..', 'src', 'renderer', 'i18n', 'locales');
  const en = JSON.parse(fs.readFileSync(path.join(dir, 'en', 'cmpSettingsA.json'), 'utf8')).migration.cookieFileHint;
  assert.equal(typeof en, 'string');
  for (const lang of fs.readdirSync(dir)) {
    const v = JSON.parse(fs.readFileSync(path.join(dir, lang, 'cmpSettingsA.json'), 'utf8')).migration.cookieFileHint;
    assert.equal(typeof v, 'string', lang);
    if (lang !== 'en') assert.notEqual(v, en, `${lang} is translated`);
  }
});
