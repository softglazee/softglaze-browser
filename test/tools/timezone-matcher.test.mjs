// node --test test/tools/timezone-matcher.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  lookupCountry, canonicalZone, countriesOfZone, isValidZone, formatOffset, offsetMinutes, zoneInfo, countryLanguageTags,
  buildAcceptLanguage, keyboardHint, formatCoords, localeFormats, settingsJson, compareBrowser
} from '../../src/shared/tools/timezone-matcher.mjs';

const data = JSON.parse(readFileSync(new URL('../../src/shared/tools/timezone-matcher.data.json', import.meta.url), 'utf8'));

test('dataset: every country has zones with valid coordinates and a zone the browser knows', () => {
  const codes = Object.keys(data.c);
  assert.ok(codes.length > 200);
  for (const [cc, c] of Object.entries(data.c)) {
    assert.match(cc, /^[A-Z]{2}$/);
    assert.ok(c.z.length > 0, cc);
    for (const [tz, lat, lon] of c.z) {
      assert.ok(lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180, `${cc} ${tz}`);
      assert.ok(isValidZone(tz), `${cc} ${tz} is not known to Intl`);
    }
  }
});

test('dataset: the file stays small', () => {
  assert.ok(readFileSync(new URL('../../src/shared/tools/timezone-matcher.data.json', import.meta.url)).length < 60 * 1024);
});

test('lookupCountry', () => {
  const de = lookupCountry(data, 'de');
  assert.equal(de.cc, 'DE');
  assert.equal(de.languages[0], 'de');
  assert.equal(de.currency, 'EUR');
  assert.equal(de.zones[0].tz, 'Europe/Berlin');
  assert.equal(lookupCountry(data, 'US').zones.length > 10, true);
  assert.equal(lookupCountry(data, 'ZZ'), null);
  assert.equal(lookupCountry(data, 'DEU'), null);
  assert.equal(lookupCountry(data, ''), null);
  assert.equal(lookupCountry(data, null), null);
});

test('canonicalZone and countriesOfZone', () => {
  assert.equal(canonicalZone(data, 'Asia/Calcutta'), 'Asia/Kolkata');
  assert.equal(canonicalZone(data, 'Europe/Paris'), 'Europe/Paris');
  assert.deepEqual(countriesOfZone(data, 'Asia/Calcutta'), ['IN']);
  assert.deepEqual(countriesOfZone(data, 'America/Sao_Paulo'), ['BR']);
  assert.deepEqual(countriesOfZone(data, 'UTC'), []);
  assert.deepEqual(countriesOfZone(data, 'Etc/GMT+5'), []);
});

test('isValidZone', () => {
  assert.equal(isValidZone('Europe/Berlin'), true);
  assert.equal(isValidZone(' Asia/Tokyo '), true);
  assert.equal(isValidZone('Mars/Olympus'), false);
  assert.equal(isValidZone(''), false);
  assert.equal(isValidZone(undefined), false);
});

test('formatOffset', () => {
  assert.equal(formatOffset(0), '+00:00');
  assert.equal(formatOffset(330), '+05:30');
  assert.equal(formatOffset(-210), '-03:30');
  assert.equal(formatOffset(765), '+12:45');
});

test('offsets and daylight saving', () => {
  const winter = new Date('2026-01-15T12:00:00Z');
  const summer = new Date('2026-07-15T12:00:00Z');
  assert.equal(offsetMinutes('Asia/Kolkata', winter), 330);
  assert.equal(offsetMinutes('UTC', winter), 0);
  assert.equal(offsetMinutes('America/New_York', winter), -300);
  assert.equal(offsetMinutes('America/New_York', summer), -240);
  const ny = zoneInfo('America/New_York', summer);
  assert.deepEqual([ny.offsetText, ny.observesDst, ny.dstOn, ny.standardText, ny.summerText], ['-04:00', true, true, '-05:00', '-04:00']);
  assert.equal(zoneInfo('America/New_York', winter).dstOn, false);
  // Southern hemisphere: summer is in January.
  assert.equal(zoneInfo('Australia/Sydney', winter).dstOn, true);
  assert.equal(zoneInfo('Australia/Sydney', summer).dstOn, false);
  const tokyo = zoneInfo('Asia/Tokyo', summer);
  assert.equal(tokyo.observesDst, false);
  assert.equal(tokyo.dstOn, false);
  assert.equal(zoneInfo('Asia/Kathmandu', winter).offsetText, '+05:45');
});

test('countryLanguageTags', () => {
  assert.deepEqual(countryLanguageTags({ cc: 'DE', languages: ['de', 'en'] }), ['de-DE', 'de', 'en']);
  assert.deepEqual(countryLanguageTags({ cc: 'DE', languages: ['de'] }, { addEnglish: true }), ['de-DE', 'de', 'en-US', 'en']);
  assert.deepEqual(countryLanguageTags({ cc: 'US', languages: ['en'] }, { addEnglish: true }), ['en-US', 'en']);
  assert.deepEqual(countryLanguageTags({ cc: 'TW', languages: ['zh-Hant'] }), ['zh-TW', 'zh']);
  assert.deepEqual(countryLanguageTags({ cc: 'AQ', languages: [] }), ['en-AQ', 'en']);
  assert.deepEqual(countryLanguageTags(null), []);
});

test('buildAcceptLanguage', () => {
  assert.equal(buildAcceptLanguage(['en-US', 'en']), 'en-US,en;q=0.9');
  assert.equal(buildAcceptLanguage(['de-CH', 'de', 'en-US', 'en']), 'de-CH,de;q=0.9,en-US;q=0.8,en;q=0.7');
  assert.equal(buildAcceptLanguage(['de']), 'de');
  assert.equal(buildAcceptLanguage([]), '');
  assert.equal(buildAcceptLanguage(undefined), '');
  // repeats (any case) and bad tags are dropped
  assert.equal(buildAcceptLanguage(['fr-FR', 'FR-fr', 'x', '', 'fr', 'e n']), 'fr-FR,fr;q=0.9');
  assert.equal(buildAcceptLanguage(['pt_BR', 'pt']), 'pt-BR,pt;q=0.9');
  // the q value never goes below 0.1
  const many = buildAcceptLanguage(['aa', 'bb', 'cc', 'dd', 'ee', 'ff', 'gg', 'hh', 'ii', 'jj', 'kk', 'll']);
  assert.ok(many.endsWith('ll;q=0.1'));
  assert.ok(!many.includes('q=0;') && !many.includes('q=0.0'));
});

test('a real country through lookup and builder', () => {
  const ch = lookupCountry(data, 'CH');
  assert.equal(buildAcceptLanguage(countryLanguageTags(ch)), 'de-CH,de;q=0.9,en;q=0.8,fr;q=0.7,it;q=0.6');
  assert.equal(buildAcceptLanguage(countryLanguageTags(lookupCountry(data, 'BR'), { addEnglish: true })), 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7');
});

test('keyboardHint and formatCoords', () => {
  assert.equal(keyboardHint('fr'), 'French AZERTY');
  assert.equal(keyboardHint('DE'), 'German QWERTZ');
  assert.equal(keyboardHint('XX'), undefined);
  assert.equal(formatCoords(52.5, 13.4), '52.50, 13.40');
  assert.equal(formatCoords(-33.8688, 151.2093), '-33.87, 151.21');
});

test('localeFormats', () => {
  const d = new Date('2026-03-04T15:30:00Z');
  const de = localeFormats('de-DE', { tz: 'Europe/Berlin', currency: 'EUR', date: d });
  assert.equal(de.dateShort, '04.03.26');
  assert.equal(de.time, '16:30');
  assert.equal(de.hour12, false);
  assert.match(de.number, /^1\.234\.567,89$/);
  assert.match(de.currency, /^1\.234,50\s€$/);
  assert.equal(de.weekStart, 'Monday');
  assert.equal(de.firstDay, 1);
  const us = localeFormats('en-US', { tz: 'America/New_York', currency: 'USD', date: d });
  assert.equal(us.dateShort, '3/4/26');
  assert.equal(us.hour12, true);
  assert.equal(us.currency, '$1,234.50');
  assert.equal(us.weekStart, 'Sunday');
  // A bad locale does not throw.
  assert.doesNotThrow(() => localeFormats('xx-INVALID-LOCALE-!!', { tz: 'UTC' }));
});

test('settingsJson', () => {
  const j = JSON.parse(settingsJson({ tz: 'Europe/Paris', locale: 'fr-FR', acceptLanguage: 'fr-FR,fr;q=0.9', lat: 48.87, lon: 2.33 }));
  assert.equal(j.timezoneId, 'Europe/Paris');
  assert.equal(j.locale, 'fr-FR');
  assert.equal(j.extraHTTPHeaders['Accept-Language'], 'fr-FR,fr;q=0.9');
  assert.deepEqual(j.geolocation, { latitude: 48.87, longitude: 2.33 });
  assert.equal('geolocation' in JSON.parse(settingsJson({ tz: 'UTC', locale: 'en-US', acceptLanguage: 'en-US' })), false);
});

test('compareBrowser: a match and mismatches', () => {
  const want = { zones: ['Europe/Berlin', 'Europe/Busingen'], offsets: [60], languages: ['de', 'en'] };
  const ok = compareBrowser({ tz: 'Europe/Berlin', languages: ['de-DE', 'de', 'en'], offset: 60 }, want);
  assert.ok(ok.every((r) => r.ok));
  const bad = compareBrowser({ tz: 'America/New_York', languages: ['ja-JP', 'ja'], offset: -300 }, want);
  assert.deepEqual(bad.map((r) => [r.key, r.ok]), [['zone', false], ['offset', false], ['primary', false], ['list', false]]);
  // same offset, other zone name: zone differs, offset matches
  const near = compareBrowser({ tz: 'Europe/Paris', languages: ['de'], offset: 60 }, want);
  assert.deepEqual(near.map((r) => r.ok), [false, true, true, true]);
  // no languages at all
  assert.equal(compareBrowser({ tz: 'UTC', languages: [], offset: 0 }, want)[2].ok, false);
});
