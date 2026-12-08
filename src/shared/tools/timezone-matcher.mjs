// Core logic of /tools/timezone-matcher. Plain ES module with no imports, so the page script and
// tests/tools/timezone-matcher.test.mjs run the same code.
//
// Data: public/data/timezone-matcher.json, built by tools/timezone-matcher/build-data.mjs from
//   - the IANA tz database (zone.tab, backward): public domain, https://github.com/eggert/tz
//   - Unicode CLDR supplemental data (territoryInfo, currencyData): Unicode License v3,
//     https://github.com/unicode-org/cldr-json
// Everything else (offsets, daylight saving, number and date formats, country and language names) is read
// from the browser's own Intl, so it is as current as the visitor's browser.

/** Typical keyboard layout by country. A hint from common usage, not a standard. */
const KEYBOARDS = {
  US: 'US QWERTY', CA: 'US QWERTY (Canadian French: CSA)', GB: 'UK QWERTY', IE: 'Irish QWERTY', AU: 'US QWERTY', NZ: 'US QWERTY',
  DE: 'German QWERTZ', AT: 'German QWERTZ', CH: 'Swiss QWERTZ', LI: 'Swiss QWERTZ', CZ: 'Czech QWERTZ', SK: 'Slovak QWERTZ',
  HU: 'Hungarian QWERTZ', SI: 'Slovenian QWERTZ', HR: 'Croatian QWERTZ', RS: 'Serbian QWERTZ', BA: 'Bosnian QWERTZ',
  FR: 'French AZERTY', BE: 'Belgian AZERTY', LU: 'Swiss or French AZERTY', ES: 'Spanish QWERTY', MX: 'Latin American QWERTY',
  AR: 'Latin American QWERTY', CL: 'Latin American QWERTY', CO: 'Latin American QWERTY', PE: 'Latin American QWERTY',
  PT: 'Portuguese QWERTY', BR: 'Brazilian ABNT2 QWERTY', IT: 'Italian QWERTY', NL: 'US-International QWERTY',
  SE: 'Swedish QWERTY', NO: 'Norwegian QWERTY', DK: 'Danish QWERTY', FI: 'Finnish QWERTY', IS: 'Icelandic QWERTY',
  PL: 'Polish Programmers QWERTY', RO: 'Romanian QWERTY', BG: 'Bulgarian phonetic or BDS', GR: 'Greek QWERTY',
  TR: 'Turkish Q', RU: 'Russian JCUKEN', BY: 'Russian JCUKEN', UA: 'Ukrainian JCUKEN', KZ: 'Russian JCUKEN',
  IL: 'Hebrew QWERTY', SA: 'Arabic 101', AE: 'Arabic 101 or US QWERTY', EG: 'Arabic 101', IQ: 'Arabic 101', MA: 'French AZERTY or Arabic',
  DZ: 'French AZERTY or Arabic', TN: 'French AZERTY or Arabic', IR: 'Persian QWERTY', PK: 'US QWERTY (Urdu input on top)',
  IN: 'US QWERTY (Hindi: InScript on top)', BD: 'US QWERTY (Bangla on top)', LK: 'US QWERTY', ID: 'US QWERTY', MY: 'US QWERTY',
  SG: 'US QWERTY', PH: 'US QWERTY', VN: 'US QWERTY (Vietnamese Telex on top)', TH: 'Thai Kedmanee', JP: 'Japanese JIS',
  KR: 'Korean 2-set', CN: 'US QWERTY (Pinyin on top)', HK: 'US QWERTY (Chinese on top)', TW: 'US QWERTY (Zhuyin on top)',
  ZA: 'US QWERTY', NG: 'US QWERTY', KE: 'US QWERTY', GH: 'US QWERTY'
};

const CODE = /^[A-Za-z]{2}$/;

/**
 * Looks up a country in the dataset.
 * @returns {{ cc: string, languages: string[], currency: string|undefined, zones: {tz:string, lat:number, lon:number}[] } | null}
 */
export function lookupCountry(data, cc) {
  if (typeof cc !== 'string' || !CODE.test(cc.trim())) return null;
  const code = cc.trim().toUpperCase();
  const c = data?.c?.[code];
  if (!c) return null;
  return { cc: code, languages: c.l ?? [], currency: c.u, zones: c.z.map(([tz, lat, lon]) => ({ tz, lat, lon })) };
}

/** Old and alternative zone names to the name zone.tab uses (Asia/Calcutta -> Asia/Kolkata). */
export function canonicalZone(data, tz) {
  const t = String(tz ?? '').trim();
  return data?.a?.[t] ?? t;
}

/**
 * The countries whose zone list holds this IANA zone, after old names are mapped.
 * An empty list means UTC, an Etc/ zone or a name the data does not know.
 */
export function countriesOfZone(data, tz) {
  const z = canonicalZone(data, tz);
  const out = [];
  for (const [cc, c] of Object.entries(data?.c ?? {})) if (c.z.some((row) => row[0] === z)) out.push(cc);
  return out;
}

/** True when the browser accepts the name as a time zone. Never throws. */
export function isValidZone(tz) {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz.trim() });
    return true;
  } catch {
    return false;
  }
}

/** "+05:30" or "-03:00" from minutes east of UTC. */
export function formatOffset(minutes) {
  const sign = minutes < 0 ? '-' : '+';
  const a = Math.abs(minutes);
  return `${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

/** Minutes east of UTC that a zone has at a moment, read from Intl ("GMT+5:30" -> 330). */
export function offsetMinutes(tz, date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(date);
  const name = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';
  const m = /^GMT(?:([+-])(\d{1,2})(?::(\d{2}))?)?$/.exec(name.replace('−', '-'));
  if (!m) return 0;
  if (!m[1]) return 0;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
}

/**
 * Offset and daylight saving of a zone. DST counts as observed when the offset in January and July of the
 * year differ; it is "on" when the offset now is the larger of the two.
 */
export function zoneInfo(tz, date = new Date()) {
  const y = date.getUTCFullYear();
  const jan = offsetMinutes(tz, new Date(Date.UTC(y, 0, 1, 12)));
  const jul = offsetMinutes(tz, new Date(Date.UTC(y, 6, 1, 12)));
  const now = offsetMinutes(tz, date);
  const observesDst = jan !== jul;
  const standard = Math.min(jan, jul);
  const summer = Math.max(jan, jul);
  return {
    tz,
    offset: now,
    offsetText: formatOffset(now),
    observesDst,
    dstOn: observesDst && now === summer,
    standardText: formatOffset(standard),
    summerText: formatOffset(summer)
  };
}

/** One language code with a country: "de" + "CH" -> "de-CH"; "zh-Hant" + "TW" -> "zh-TW". */
export function regionTag(lang, cc) {
  const base = String(lang).split('-')[0];
  return `${base}-${cc}`;
}

/**
 * The language list a browser in this country normally carries, most likely first.
 * The first language gets its regional tag (de-CH) then the plain one (de); the others the plain one.
 * addEnglish appends en-US and en when English is not there yet, as many browsers have it as a second choice.
 */
export function countryLanguageTags(country, { addEnglish = false } = {}) {
  if (!country) return [];
  const langs = country.languages.length ? country.languages : ['en'];
  const tags = [];
  langs.forEach((l, i) => {
    const base = l.split('-')[0];
    if (i === 0) tags.push(regionTag(l, country.cc));
    tags.push(base);
  });
  if (addEnglish && !tags.some((t) => t.split('-')[0] === 'en')) tags.push('en-US', 'en');
  return [...new Set(tags)];
}

/**
 * An Accept-Language header from language tags, in the style browsers send:
 * ["de-CH","de","en-US","en"] -> "de-CH,de;q=0.9,en-US;q=0.8,en;q=0.7". The first has no q. The step is 0.1
 * and stops at 0.1. Bad tags are dropped, repeats are dropped (case does not matter).
 */
export function buildAcceptLanguage(tags) {
  const seen = new Set();
  const clean = [];
  for (const raw of tags ?? []) {
    const t = String(raw ?? '').trim().replace(/_/g, '-');
    if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(t)) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push(t);
  }
  return clean
    .map((t, i) => {
      if (i === 0) return t;
      const q = Math.max(1, 10 - i) / 10;
      return `${t};q=${q}`;
    })
    .join(',');
}

/** The keyboard layout hint of a country, or undefined. */
export function keyboardHint(cc) {
  return KEYBOARDS[String(cc ?? '').toUpperCase()];
}

/** "37.77, -122.42" for a pair of coordinates. */
export function formatCoords(lat, lon) {
  return `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
}

/**
 * How the country's people see dates, numbers and money, from Intl.
 * @param {string} locale  a BCP 47 tag such as "de-CH"
 */
export function localeFormats(locale, { tz = 'UTC', currency, date = new Date() } = {}) {
  const out = {};
  const safe = (fn) => {
    try { return fn(); } catch { return undefined; }
  };
  out.date = safe(() => new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: tz }).format(date));
  out.dateShort = safe(() => new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeZone: tz }).format(date));
  out.time = safe(() => new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone: tz }).format(date));
  out.hour12 = safe(() => new Intl.DateTimeFormat(locale, { hour: 'numeric', timeZone: tz }).resolvedOptions().hour12);
  out.number = safe(() => new Intl.NumberFormat(locale).format(1234567.89));
  out.currency = currency ? safe(() => new Intl.NumberFormat(locale, { style: 'currency', currency }).format(1234.5)) : undefined;
  // 1 = Monday ... 7 = Sunday (Intl.Locale week info).
  out.firstDay = safe(() => {
    const l = new Intl.Locale(locale);
    const info = typeof l.getWeekInfo === 'function' ? l.getWeekInfo() : l.weekInfo;
    return info ? info.firstDay : undefined;
  });
  out.weekStart = out.firstDay ? ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][out.firstDay] : undefined;
  return out;
}

/** The settings as JSON, with the names Playwright and Puppeteer use for a browser context. */
export function settingsJson({ tz, locale, acceptLanguage, lat, lon }) {
  const o = { timezoneId: tz, locale, extraHTTPHeaders: { 'Accept-Language': acceptLanguage } };
  if (typeof lat === 'number' && typeof lon === 'number') o.geolocation = { latitude: lat, longitude: lon };
  return JSON.stringify(o, null, 2);
}

/**
 * Compares a visitor's browser with the settings a country normally has.
 * @param {{tz:string, languages:string[], offset:number}} mine  what the visitor's browser reports
 * @param {{zones:string[], offsets:number[], languages:string[]}} want  zones of the country and its language bases
 * @returns {{key:string, ok:boolean, mine:string, want:string}[]}
 */
export function compareBrowser(mine, want) {
  const rows = [];
  const wantZones = want.zones.map((z) => z);
  const zoneOk = wantZones.includes(mine.tz);
  const offsetOk = want.offsets.includes(mine.offset);
  rows.push({ key: 'zone', ok: zoneOk, mine: mine.tz, want: wantZones.slice(0, 4).join(', ') + (wantZones.length > 4 ? ', ...' : '') });
  rows.push({ key: 'offset', ok: offsetOk, mine: formatOffset(mine.offset), want: [...new Set(want.offsets)].map(formatOffset).join(', ') });
  const myBases = (mine.languages ?? []).map((l) => String(l).split('-')[0].toLowerCase());
  const wantBases = want.languages.map((l) => l.split('-')[0].toLowerCase());
  rows.push({ key: 'primary', ok: myBases.length > 0 && wantBases.includes(myBases[0]), mine: myBases[0] ?? '', want: wantBases.join(', ') });
  const missing = wantBases.slice(0, 1).filter((b) => !myBases.includes(b));
  rows.push({ key: 'list', ok: missing.length === 0, mine: (mine.languages ?? []).join(', '), want: wantBases.slice(0, 1).join(', ') });
  return rows;
}
