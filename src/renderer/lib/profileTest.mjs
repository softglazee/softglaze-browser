// Tools > Test this profile: turns what the running profile reported (main: tools:profile-test) into the
// mismatch checks the website's fingerprint test uses (src/shared/tools/fingerprint-core.mjs), plus the
// settings a "Fix" button would apply. Pure: no DOM, no network, nothing is changed here; the window asks the
// owner before anything is applied.
import {
  runChecks, summarize, evaluateWebrtc, headlessHints, parseUserAgent, tzOffsetMinutes, isPrivateIp
} from '../../shared/tools/fingerprint-core.mjs';
import { lookupCountry, countryLanguageTags, buildAcceptLanguage, isValidZone, canonicalZone } from '../../shared/tools/timezone-matcher.mjs';

// The profile's saved timezone / language mode in plain words, for the "Fix" confirmation.
export function savedMode(profile, field) {
  if (!profile) return { mode: 'ip', value: '' };
  if (field === 'timezone') return profile.timezoneType === 'Custom' ? { mode: 'custom', value: profile.timezoneCustom || '' } : { mode: profile.timezoneType === 'Real' ? 'real' : 'ip', value: '' };
  return profile.languageType === 'Custom' ? { mode: 'custom', value: profile.languageCustom || '' } : { mode: 'ip', value: '' };
}

// The timezone to suggest for an exit: the IP's own zone when the browser knows it, else the first zone of its
// country. Null when neither is known.
export function suggestTimezone(geo, data) {
  if (!geo) return null;
  if (geo.timezone && isValidZone(geo.timezone)) return canonicalZone(data, geo.timezone);
  const c = lookupCountry(data, geo.countryCode);
  return c && c.zones.length ? c.zones[0].tz : null;
}

// The Accept-Language style list for the exit country (its language with the region, the plain one, then English).
export function suggestLanguages(geo, data) {
  const c = lookupCountry(data, geo && geo.countryCode);
  if (!c) return null;
  const tags = countryLanguageTags(c, { addEnglish: true });
  return { tags, header: buildAcceptLanguage(tags) };
}

/**
 * result: the tools:profile-test answer { env, webrtcIps, exit, profile }. data: the timezone-matcher dataset.
 * Returns { geo, checks, summary, fixes, facts }.
 *  checks:  [{ id, status: 'ok' | 'warn' | 'skip', data }] (runChecks: timezone, language, webrtc, os, headless)
 *  fixes:   { timezone?: string, languages?: { tags, header } } only where the matching check is a mismatch
 *  facts:   the plain values shown in the report
 */
export function analyzeProfileTest(result, data, now = new Date()) {
  const env = (result && result.env) || {};
  const exit = (result && result.exit) || null;
  const geo = exit && exit.ip
    ? { ip: String(exit.ip), countryCode: exit.country ? String(exit.country).toUpperCase() : null, timezone: exit.timezone || null, city: exit.city || null, region: exit.region || null, org: exit.org || null }
    : null;
  const languages = Array.isArray(env.languages) ? env.languages : [];
  const ua = String(env.userAgent || '');
  const hints = env.hints || null;
  const candidates = ((result && result.webrtcIps) || []).map((ip) => ({ ip, type: 'srflx', kind: isPrivateIp(ip) ? 'private' : 'public' }));
  const webrtc = candidates.length || geo ? evaluateWebrtc(candidates, geo && geo.ip) : null;
  const isChromium = /Chrome\//.test(ua);
  const headless = headlessHints({ webdriver: env.webdriver, userAgent: ua, languages, pluginsLength: env.pluginsLength, hasChromeObject: env.hasChromeObject, isChromium });
  const checks = runChecks({
    geo: geo ? { countryCode: geo.countryCode, timezone: geo.timezone } : null,
    browserTimeZone: env.timezone || null,
    languages,
    webrtc,
    userAgent: ua,
    platform: env.platform || null,
    hintsPlatform: hints && hints.platform,
    headless,
    now
  });
  const byId = Object.fromEntries(checks.map((c) => [c.id, c]));
  const fixes = {};
  if (byId.timezone && byId.timezone.status === 'warn') {
    const tz = suggestTimezone(geo, data);
    if (tz && tzOffsetMinutes(tz, now) !== tzOffsetMinutes(env.timezone, now)) fixes.timezone = tz;
  }
  if (byId.language && byId.language.status === 'warn') {
    const l = suggestLanguages(geo, data);
    if (l) fixes.languages = l;
  }
  const parsed = parseUserAgent(ua);
  return {
    geo, checks, summary: summarize(checks), fixes,
    facts: { ua: parsed, languages, timezone: env.timezone || null, platform: env.platform || null, hints, webgl: env.webgl || null, screen: env.screen || null, cores: env.hardwareConcurrency ?? null, memory: env.deviceMemory ?? null, webrtcIps: (result && result.webrtcIps) || [], proxyCountry: (result && result.profile && result.profile.proxy && result.profile.proxy.country) || null }
  };
}
