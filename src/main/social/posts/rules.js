'use strict';
// Social Publisher post rules: per-platform limits, option schemas (what the composer shows), content
// resolution (post + per-platform overrides), validation and daily caps. Pure: no Electron, DB or clock
// (callers pass `now`). The renderer gets the schemas through the `social:posts-meta` channel, so the
// composer and the checks here never drift apart.
//
// Sources (checked 15 Dec 2026): YouTube videos.insert / thumbnails.set (developers.google.com/youtube/v3),
// X docs "counting characters" (weights from twitter-text v3 config), TikTok Content Posting API
// "Content Sharing Guidelines", Instagram Content Publishing (Reels caption 2200, 30 hashtags),
// LinkedIn Posts API (commentary, visibility), Facebook Pages video publishing (Graph API Page videos edge; Pages only,
// Meta has no API for personal profiles).

const PLATFORMS = Object.freeze(['instagram', 'tiktok', 'youtube', 'facebook', 'x', 'linkedin']);

const LIMITS = Object.freeze({
  youtube: { title: 100, description: 5000, tagsChars: 500 },
  x: { weighted: 280, urlWeight: 23 },
  instagram: { caption: 2200, hashtags: 30 },
  tiktok: { title: 2200 },
  linkedin: { commentary: 3000 },
  // Meta publishes no hard video-title limit; 255 is a conservative cap. The description shares the 63,206 character
  // limit of a Page post.
  facebook: { title: 255, description: 63206 }
});

// Posts per account per local day. YouTube: 100 for the whole SoftGlaze Google project (accounts connected with
// SoftGlaze's own client share it); an account on the customer's own Google client has no cap here. X: none.
const DAILY_CAPS = Object.freeze({ instagram: 50, tiktok: 15, youtube: 100, facebook: null, x: null, linkedin: 100 });

// What the composer shows per platform and what is checked. `kind`: select | toggle | text | consent.
// TikTok follows the Content Sharing Guidelines: the creator's nickname is shown, privacy has NO default and is
// picked from the creator's own privacy_level_options, comment/duet/stitch start unchecked, music-usage consent
// is a checkbox, commercial content disclosure is explicit, and a preview is shown.
const OPTION_SCHEMAS = Object.freeze({
  youtube: {
    privacy: { required: true, default: 'private', values: ['public', 'unlisted', 'private'] },
    fields: [
      { key: 'letYouTubePublish', kind: 'toggle', default: false },
      { key: 'madeForKids', kind: 'toggle', default: false }
    ]
  },
  x: { privacy: null, fields: [] },
  // A Page video is public as soon as it is published; the Page's own settings decide who sees it. No options.
  facebook: { privacy: null, fields: [] },
  instagram: {
    privacy: null,
    // aiGenerated -> is_ai_generated (the "AI info" label), trialReel -> trial_params (shown to non-followers first;
    // trialAutoShare lets Instagram share it with followers when it does well), paidPartnership -> is_paid_partnership
    // (Facebook Login and Unified Login only; graph.instagram.com refuses it). Instagram changelog, checked 16 Dec 2026.
    fields: [
      { key: 'shareToFeed', kind: 'toggle', default: true },
      { key: 'coverFrameMs', kind: 'number', default: null },
      { key: 'aiGenerated', kind: 'toggle', default: false },
      { key: 'trialReel', kind: 'toggle', default: false },
      { key: 'trialAutoShare', kind: 'toggle', default: false },
      { key: 'paidPartnership', kind: 'toggle', default: false }
    ]
  },
  tiktok: {
    privacy: { required: true, default: null, noDefault: true, values: ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'], source: 'creator_info.privacy_level_options' },
    fields: [
      { key: 'allowComment', kind: 'toggle', default: false },
      { key: 'allowDuet', kind: 'toggle', default: false },
      { key: 'allowStitch', kind: 'toggle', default: false },
      { key: 'musicConsent', kind: 'consent', default: false, required: true },
      { key: 'commercialContent', kind: 'toggle', default: false },
      { key: 'yourBrand', kind: 'toggle', default: false },
      { key: 'brandedContent', kind: 'toggle', default: false },
      { key: 'aiGenerated', kind: 'toggle', default: false }
    ],
    showCreatorNickname: true,
    showPreview: true
  },
  linkedin: { privacy: { required: true, default: 'PUBLIC', values: ['PUBLIC', 'CONNECTIONS'] }, fields: [] }
});

const VIDEO_EXT = Object.freeze(['.mp4', '.mov', '.m4v', '.webm']);
const IMAGE_EXT = Object.freeze(['.jpg', '.jpeg', '.png']);

// ---- text helpers ---------------------------------------------------------------------------------------

function cleanTag(raw) {
  return String(raw == null ? '' : raw).trim().replace(/^#+/, '').replace(/[\s#]+/g, '').replace(/[^\p{L}\p{N}_]/gu, '');
}
function normalizeTags(list) {
  const arr = Array.isArray(list) ? list : String(list == null ? '' : list).split(/[,;\n\s]+/);
  const out = [];
  const seen = new Set();
  for (const t of arr) {
    const c = cleanTag(t);
    if (c && !seen.has(c.toLowerCase())) { seen.add(c.toLowerCase()); out.push(c); }
  }
  return out;
}

// X counts most Latin text and punctuation as 1 and everything else (CJK, emoji, ...) as 2; a link is 23.
function xWeight(cp) {
  if (cp <= 4351 || (cp >= 8192 && cp <= 8205) || (cp >= 8208 && cp <= 8223) || (cp >= 8242 && cp <= 8247)) return 1;
  return 2;
}
const URL_RE = /\bhttps?:\/\/[^\s]+/gi;
function xWeightedLength(text) {
  let s = String(text == null ? '' : text).normalize('NFC');
  let total = 0;
  s = s.replace(URL_RE, () => { total += LIMITS.x.urlWeight; return ''; });
  for (const ch of s) total += xWeight(ch.codePointAt(0));
  return total;
}

// ---- content resolution ---------------------------------------------------------------------------------

// The hashtag line added after the text. A tag the text already has (#softglaze in the caption and "softglaze" picked as a
// tag) is not added a second time. The match ignores case and stops at the end of the word (#soft does not match #softglaze).
function hashtagsIn(text) {
  const have = new Set();
  for (const m of String(text || '').matchAll(/#([\p{L}\p{N}_]+)/gu)) have.add(m[1].toLowerCase());
  return have;
}
function hashtagLine(tags, text = '') {
  const have = hashtagsIn(text);
  return tags.filter((t) => !have.has(String(t).toLowerCase())).map((t) => `#${t}`).join(' ');
}

// The text a platform will actually get. post: { title, caption, tags[] }; target: { title?, caption?, privacy?, options? }.
function resolveContent(post, target) {
  const tags = normalizeTags(post.tags);
  const title = (target.title != null && target.title !== '') ? String(target.title) : String(post.title || '');
  const caption = (target.caption != null && target.caption !== '') ? String(target.caption) : String(post.caption || '');
  const platform = target.platform;
  let text = caption;
  if (platform === 'x') text = [caption.trim() || title.trim(), hashtagLine(tags, caption.trim() || title.trim())].filter(Boolean).join(' ').trim();
  else if (platform === 'facebook') text = [caption.trim(), hashtagLine(tags, caption)].filter(Boolean).join(caption.trim() ? '\n\n' : '').trim();
  else if (platform === 'instagram' || platform === 'linkedin' || platform === 'tiktok') {
    const base = platform === 'tiktok' ? (caption.trim() || title.trim()) : caption.trim();
    text = [base, hashtagLine(tags, base)].filter(Boolean).join(base ? '\n\n' : '').trim();
    if (platform === 'tiktok') text = [base, hashtagLine(tags, base)].filter(Boolean).join(' ').trim();
  }
  return { title, caption, tags, text, privacy: target.privacy || null, options: target.options && typeof target.options === 'object' ? target.options : {} };
}

// YouTube tags: the API counts the characters of all tags together (a tag with a space counts +2 for quotes),
// maximum 500. Tags with spaces cannot come from the picker (they are one word), so a plain sum plus commas.
function youtubeTagChars(tags) { return tags.reduce((n, t) => n + t.length + (/\s/.test(t) ? 2 : 0), 0) + Math.max(0, tags.length - 1); }

function extOf(p) { const m = /\.[A-Za-z0-9]+$/.exec(String(p || '')); return m ? m[0].toLowerCase() : ''; }

// issue: { field, code, platform?, params? }. `code` is a stable key the renderer translates (errors.<code>).
function validateContent(platform, content, post = {}) {
  const issues = [];
  const add = (code, field, params) => issues.push({ platform, code, field, ...(params ? { params } : {}) });
  if (platform === 'youtube') {
    const t = content.title.trim();
    if (!t) add('TITLE_REQUIRED', 'title');
    if ([...content.title].length > LIMITS.youtube.title) add('TITLE_TOO_LONG', 'title', { max: LIMITS.youtube.title });
    if (/[<>]/.test(content.title)) add('TITLE_ANGLE', 'title');
    if (Buffer.byteLength(content.caption, 'utf8') > LIMITS.youtube.description) add('DESCRIPTION_TOO_LONG', 'caption', { max: LIMITS.youtube.description });
    if (/[<>]/.test(content.caption)) add('DESCRIPTION_ANGLE', 'caption');
    if (youtubeTagChars(content.tags) > LIMITS.youtube.tagsChars) add('TAGS_TOO_LONG', 'tags', { max: LIMITS.youtube.tagsChars });
    if (!OPTION_SCHEMAS.youtube.privacy.values.includes(content.privacy)) add('PRIVACY_REQUIRED', 'privacy');
  } else if (platform === 'x') {
    if (!content.text) add('TEXT_REQUIRED', 'caption');
    const w = xWeightedLength(content.text);
    if (w > LIMITS.x.weighted) add('X_TOO_LONG', 'caption', { max: LIMITS.x.weighted, used: w });
  } else if (platform === 'instagram') {
    if ([...content.text].length > LIMITS.instagram.caption) add('CAPTION_TOO_LONG', 'caption', { max: LIMITS.instagram.caption });
    const n = (content.text.match(/#[\p{L}\p{N}_]+/gu) || []).length;
    if (n > LIMITS.instagram.hashtags) add('HASHTAGS_TOO_MANY', 'tags', { max: LIMITS.instagram.hashtags });
  } else if (platform === 'tiktok') {
    if ([...content.text].length > LIMITS.tiktok.title) add('CAPTION_TOO_LONG', 'caption', { max: LIMITS.tiktok.title });
    if (!OPTION_SCHEMAS.tiktok.privacy.values.includes(content.privacy)) add('TIKTOK_PRIVACY_REQUIRED', 'privacy');
    const o = content.options;
    if (o.musicConsent !== true) add('TIKTOK_CONSENT_REQUIRED', 'musicConsent');
    if (o.commercialContent === true && o.yourBrand !== true && o.brandedContent !== true) add('TIKTOK_COMMERCIAL_CHOICE', 'commercialContent');
    if (o.brandedContent === true && content.privacy === 'SELF_ONLY') add('TIKTOK_BRANDED_PRIVATE', 'privacy');
  } else if (platform === 'facebook') {
    if ([...content.title].length > LIMITS.facebook.title) add('TITLE_TOO_LONG', 'title', { max: LIMITS.facebook.title });
    if ([...content.text].length > LIMITS.facebook.description) add('CAPTION_TOO_LONG', 'caption', { max: LIMITS.facebook.description });
  } else if (platform === 'linkedin') {
    if (!content.text) add('TEXT_REQUIRED', 'caption');
    if ([...content.text].length > LIMITS.linkedin.commentary) add('CAPTION_TOO_LONG', 'caption', { max: LIMITS.linkedin.commentary });
    if (!OPTION_SCHEMAS.linkedin.privacy.values.includes(content.privacy)) add('PRIVACY_REQUIRED', 'privacy');
  } else {
    add('UNKNOWN_PLATFORM', 'platform');
  }
  void post;
  return issues;
}

// Whole-post checks that do not depend on a platform, plus per platform checks. `files` = { video: bool exists,
// cover: bool|null } supplied by the caller (this module never touches the disk).
// post: { videoPath, coverPath?, scheduledAt?: Date|null, tags, title, caption }, targets: [{ platform, ... }]
function validatePost(post, targets, { files = {}, now = Date.now(), allowPast = false } = {}) {
  const issues = [];
  const add = (code, field, params) => issues.push({ platform: null, code, field, ...(params ? { params } : {}) });
  if (!post.videoPath) add('VIDEO_REQUIRED', 'videoPath');
  else if (!VIDEO_EXT.includes(extOf(post.videoPath))) add('VIDEO_TYPE', 'videoPath', { allowed: VIDEO_EXT.join(' ') });
  else if (files.video === false) add('VIDEO_MISSING', 'videoPath');
  if (post.coverPath) {
    if (!IMAGE_EXT.includes(extOf(post.coverPath))) add('COVER_TYPE', 'coverPath', { allowed: IMAGE_EXT.join(' ') });
    else if (files.cover === false) add('COVER_MISSING', 'coverPath');
  }
  if (!Array.isArray(targets) || targets.length === 0) add('NO_TARGETS', 'targets');
  if (post.scheduledAt != null) {
    const t = new Date(post.scheduledAt).getTime();
    if (!Number.isFinite(t)) add('TIME_INVALID', 'scheduledAt');
    else if (!allowPast && t < now - 60 * 1000) add('TIME_PAST', 'scheduledAt');
  }
  const seen = new Set();
  for (const tg of targets || []) {
    const key = tg.socialAccountId != null ? `a${tg.socialAccountId}` : `p${tg.platform}`;
    if (seen.has(key)) add('DUPLICATE_TARGET', 'targets');
    seen.add(key);
    issues.push(...validateContent(tg.platform, resolveContent(post, tg), post));
  }
  return issues;
}

// ---- daily caps -------------------------------------------------------------------------------------------

function localDayKey(d) {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

// Which bucket a target counts in. YouTube on SoftGlaze's own Google client: one shared bucket; on the
// customer's own client: no cap. -> { key, cap } or null for "no cap".
function capBucket(account) {
  const cap = DAILY_CAPS[account.platform];
  if (cap == null) return null;
  if (account.platform === 'youtube') {
    if (account.clientRef === 'custom') return null;
    return { key: 'youtube:project', cap };
  }
  return { key: `${account.platform}:${account.id}`, cap };
}

// existing: [{ account, at }] (queued or published items still counting); candidates: [{ account, at }].
// -> issues [{ code: 'DAILY_CAP', platform, params: { cap, day, accountId } }] for the first candidate over its cap.
function checkDailyCaps(existing, candidates) {
  const counts = new Map();
  const bump = (account, at) => {
    const b = capBucket(account);
    if (!b) return null;
    const k = `${b.key}|${localDayKey(at)}`;
    counts.set(k, (counts.get(k) || 0) + 1);
    return { k, cap: b.cap };
  };
  for (const e of existing || []) bump(e.account, e.at);
  const issues = [];
  const flagged = new Set();
  for (const c of candidates || []) {
    const r = bump(c.account, c.at);
    if (r && counts.get(r.k) > r.cap && !flagged.has(r.k)) {
      flagged.add(r.k);
      issues.push({ platform: c.account.platform, code: 'DAILY_CAP', field: 'scheduledAt', params: { cap: r.cap, day: localDayKey(c.at), accountId: c.account.id } });
    }
  }
  return issues;
}

module.exports = {
  PLATFORMS, LIMITS, DAILY_CAPS, OPTION_SCHEMAS, VIDEO_EXT, IMAGE_EXT,
  cleanTag, normalizeTags, xWeightedLength, resolveContent, validateContent, validatePost, youtubeTagChars,
  localDayKey, capBucket, checkDailyCaps, extOf
};
