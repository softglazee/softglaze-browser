import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, CalendarClock, FileVideo, FolderOpen, ImageIcon, Loader2, Save, Send, X as XIcon } from 'lucide-react';
import { PlatformIcon, PLATFORM_NAMES } from '@/components/SocialIcons.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { PLATFORM_ORDER, formToPayload, newFormState, postToForm, previewText, xWeightedLength } from '@/lib/socialPosts.mjs';
import TagPicker from './TagPicker.jsx';
import PlatformBadge from './PlatformBadge.jsx';
import { splitByPerson } from '@/lib/socialDash.mjs';
import { areaCls, dangerStyle, fieldCls, hintCls, issueText, labelCls, primaryBtn, secondaryBtn } from './ui.js';

// The current minute as a datetime-local value: the picker then greys out times that are already past.
function nowLocalInput() {
  const d = new Date(); d.setSeconds(0, 0);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

const TIKTOK_PRIVACY_KEYS = { PUBLIC_TO_EVERYONE: 'public', MUTUAL_FOLLOW_FRIENDS: 'friends', FOLLOWER_OF_CREATOR: 'followers', SELF_ONLY: 'private' };

function Counter({ used, max, t }) {
  const over = used > max;
  return <span className={hintCls} style={over ? dangerStyle : undefined} aria-live="polite">{t('compose.counter', { used, max })}</span>;
}

function Toggle({ id, checked, onChange, label, hint, disabled = false, title }) {
  return (
    <div className={`flex items-start gap-3 min-h-10 ${disabled ? 'opacity-50' : ''}`} title={title}>
      <input id={id} type="checkbox" className="mt-1 h-4 w-4 shrink-0 accent-[var(--primary)] disabled:cursor-not-allowed" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <label htmlFor={id} className="text-[13px] text-foreground leading-snug">{label}{hint ? <span className={`block ${hintCls}`}>{hint}</span> : null}</label>
    </div>
  );
}

// Per-platform panel: overrides and the platform's own controls. TikTok follows its Content Sharing Guidelines.
// TikTok: the latest creator info, asked when the panel shows (Content Sharing Guidelines). -> { creator, error }
function useTikTokCreator(account) {
  const [state, setState] = useState({ creator: null, error: '' });
  useEffect(() => {
    if (account.platform !== 'tiktok') return undefined;
    let live = true;
    softglazeApi.social.tiktokCreator({ accountId: account.id })
      .then((r) => { if (live) setState(r && r.ok ? { creator: r.creator, error: '' } : { creator: null, error: (r && r.message) || 'error' }); })
      .catch((e) => { if (live) setState({ creator: null, error: e.message }); });
    return () => { live = false; };
  }, [account.id, account.platform]);
  return state;
}

function PlatformPanel({ account, meta, form, value, onChange, videoDurationSec = 0, t }) {
  const platform = account.platform;
  const { creator, error: creatorError } = useTikTokCreator(account);
  const schema = meta.schemas[platform] || { fields: [], privacy: null };
  const v = value;
  const set = (patch) => onChange({ ...v, ...patch });
  const setOpt = (k, val) => set({ options: { ...(v.options || {}), [k]: val } });
  const uid = `p${account.id}`;
  const preview = previewText({ title: form.title, caption: form.caption, tags: form.tags }, platform, v);
  const opts = v.options || {};
  return (
    <fieldset className="rounded-lg border border-border bg-card p-3 sm:p-4 space-y-3">
      <legend className="px-1 inline-flex items-center gap-2 text-[13px] font-semibold text-foreground">
        <PlatformIcon platform={platform} className="w-4 h-4 text-muted-foreground" />{PLATFORM_NAMES[platform]}
        <span className="font-normal text-muted-foreground [overflow-wrap:anywhere]">{account.handle || account.displayName || ''}</span>
      </legend>
      {platform === 'tiktok' && (
        <div className="space-y-1">
          <p className="text-[13px] text-foreground">{t('compose.tiktok.posting', { name: (creator && (creator.nickname || creator.username)) || account.displayName || account.handle || '' })}</p>
          {!creator && !creatorError && <p className={hintCls}>{t('compose.tiktok.loadingCreator')}</p>}
          {creatorError && <p role="alert" className="text-[12.5px]" style={dangerStyle}>{t('compose.tiktok.creatorFailed', { reason: creatorError })}</p>}
          {creator && creator.canPost === false && <p role="alert" className="text-[12.5px]" style={dangerStyle}>{t('compose.tiktok.cannotPostNow')}</p>}
          {creator && creator.maxDurationSec && videoDurationSec > creator.maxDurationSec && <p role="alert" className="text-[12.5px]" style={dangerStyle}>{t('compose.tiktok.tooLong', { max: creator.maxDurationSec, length: Math.round(videoDurationSec) })}</p>}
        </div>
      )}
      {(platform === 'youtube' || platform === 'tiktok' || platform === 'x' || platform === 'instagram' || platform === 'linkedin' || platform === 'facebook') && (
        <div className="grid gap-3 sm:grid-cols-2">
          {(platform === 'youtube' || platform === 'tiktok' || platform === 'facebook') && (
            <div className={platform === 'youtube' ? '' : 'sm:col-span-2'}>
              <label className={labelCls} htmlFor={`${uid}-title`}>{t('compose.override.title')}</label>
              <input id={`${uid}-title`} className={fieldCls} value={v.title || ''} placeholder={form.title} onChange={(e) => set({ title: e.target.value })} maxLength={500} />
            </div>
          )}
          <div className={platform === 'youtube' ? '' : 'sm:col-span-2'}>
            <label className={labelCls} htmlFor={`${uid}-cap`}>{t('compose.override.caption')}</label>
            <textarea id={`${uid}-cap`} rows={2} className={areaCls} value={v.caption || ''} placeholder={form.caption} onChange={(e) => set({ caption: e.target.value })} />
            {platform === 'x' && <Counter used={xWeightedLength(preview)} max={meta.limits.x.weighted} t={t} />}
            {platform === 'instagram' && <Counter used={[...preview].length} max={meta.limits.instagram.caption} t={t} />}
          </div>
        </div>
      )}
      {schema.privacy && (
        <div className="sm:max-w-xs">
          <label className={labelCls} htmlFor={`${uid}-priv`}>{t(platform === 'linkedin' ? 'compose.visibility' : 'compose.privacy')}</label>
          <select id={`${uid}-priv`} className={fieldCls} value={v.privacy || ''} onChange={(e) => set({ privacy: e.target.value })}>
            {platform === 'tiktok' && <option value="">{t('compose.tiktok.choosePrivacy')}</option>}
            {schema.privacy.values
              .filter((val) => platform !== 'tiktok' || (creator && creator.privacyLevels.includes(val)))
              .map((val) => {
                const brandedLock = platform === 'tiktok' && val === 'SELF_ONLY' && opts.brandedContent === true;
                return <option key={val} value={val} disabled={brandedLock} title={brandedLock ? t('compose.tiktok.brandedNoPrivate') : undefined}>{t(`compose.privacyValues.${platform === 'tiktok' ? TIKTOK_PRIVACY_KEYS[val] : val}`)}{brandedLock ? ` (${t('compose.tiktok.brandedNoPrivate')})` : ''}</option>;
              })}
          </select>
        </div>
      )}
      {platform === 'youtube' && (
        <div className="space-y-1">
          <Toggle id={`${uid}-lyp`} checked={opts.letYouTubePublish === true} onChange={(c) => setOpt('letYouTubePublish', c)} label={t('compose.youtube.letPublish')} hint={t('compose.youtube.letPublishHint')} />
          <Toggle id={`${uid}-kids`} checked={opts.madeForKids === true} onChange={(c) => setOpt('madeForKids', c)} label={t('compose.youtube.kids')} />
        </div>
      )}
      {platform === 'instagram' && form.coverPath && <p className={hintCls}>{t('compose.instagram.coverNote')}</p>}
      {platform === 'instagram' && (
        <div className="space-y-1">
          {opts.trialReel !== true && <Toggle id={`${uid}-feed`} checked={opts.shareToFeed !== false} onChange={(c) => setOpt('shareToFeed', c)} label={t('compose.instagram.feed')} />}
          <Toggle id={`${uid}-trial`} checked={opts.trialReel === true} onChange={(c) => setOpt('trialReel', c)} label={t('compose.instagram.trialReel')} hint={t('compose.instagram.trialReelHint')} />
          {opts.trialReel === true && (
            <div className="ps-7">
              <Toggle id={`${uid}-trialauto`} checked={opts.trialAutoShare === true} onChange={(c) => setOpt('trialAutoShare', c)} label={t('compose.instagram.trialAutoShare')} />
            </div>
          )}
          <Toggle id={`${uid}-igai`} checked={opts.aiGenerated === true} onChange={(c) => setOpt('aiGenerated', c)} label={t('compose.instagram.aiGenerated')} />
          <Toggle id={`${uid}-paid`} checked={opts.paidPartnership === true} onChange={(c) => setOpt('paidPartnership', c)} label={t('compose.instagram.paidPartnership')} hint={t('compose.instagram.paidPartnershipHint')} />
        </div>
      )}
      {platform === 'tiktok' && (
        <div className="space-y-1">
          <p className="text-[12px] font-semibold text-foreground">{t('compose.tiktok.allow')}</p>
          <Toggle id={`${uid}-com`} checked={opts.allowComment === true && !(creator && creator.commentDisabled)} disabled={!creator || creator.commentDisabled} title={creator && creator.commentDisabled ? t('compose.tiktok.offInAccount') : undefined} onChange={(c) => setOpt('allowComment', c)} label={t('compose.tiktok.comment')} hint={creator && creator.commentDisabled ? t('compose.tiktok.offInAccount') : undefined} />
          <Toggle id={`${uid}-duet`} checked={opts.allowDuet === true && !(creator && creator.duetDisabled)} disabled={!creator || creator.duetDisabled} title={creator && creator.duetDisabled ? t('compose.tiktok.offInAccount') : undefined} onChange={(c) => setOpt('allowDuet', c)} label={t('compose.tiktok.duet')} hint={creator && creator.duetDisabled ? t('compose.tiktok.offInAccount') : undefined} />
          <Toggle id={`${uid}-stitch`} checked={opts.allowStitch === true && !(creator && creator.stitchDisabled)} disabled={!creator || creator.stitchDisabled} title={creator && creator.stitchDisabled ? t('compose.tiktok.offInAccount') : undefined} onChange={(c) => setOpt('allowStitch', c)} label={t('compose.tiktok.stitch')} hint={creator && creator.stitchDisabled ? t('compose.tiktok.offInAccount') : undefined} />
          <Toggle id={`${uid}-cc`} checked={opts.commercialContent === true} onChange={(c) => setOpt('commercialContent', c)} label={t('compose.tiktok.commercial')} hint={t('compose.tiktok.commercialHint')} />
          {opts.commercialContent === true && (
            <div className="ps-7 space-y-1">
              <Toggle id={`${uid}-brand`} checked={opts.yourBrand === true} onChange={(c) => setOpt('yourBrand', c)} label={t('compose.tiktok.yourBrand')} />
              <Toggle id={`${uid}-branded`} checked={opts.brandedContent === true} disabled={v.privacy === 'SELF_ONLY'} title={v.privacy === 'SELF_ONLY' ? t('compose.tiktok.brandedNoPrivate') : undefined} onChange={(c) => setOpt('brandedContent', c)} label={t('compose.tiktok.brandedContent')} hint={v.privacy === 'SELF_ONLY' ? t('compose.tiktok.brandedNoPrivate') : undefined} />
              {opts.yourBrand !== true && opts.brandedContent !== true && <p role="alert" className="text-[12.5px]" style={dangerStyle}>{t('compose.tiktok.chooseCommercial')}</p>}
              {opts.brandedContent === true && <p className={hintCls}>{t('compose.tiktok.labelPaid')}</p>}
              {opts.yourBrand === true && opts.brandedContent !== true && <p className={hintCls}>{t('compose.tiktok.labelPromotional')}</p>}
            </div>
          )}
          <Toggle id={`${uid}-aigc`} checked={opts.aiGenerated === true} onChange={(c) => setOpt('aiGenerated', c)} label={t('compose.tiktok.aiGenerated')} />
          <Toggle id={`${uid}-music`} checked={opts.musicConsent === true} onChange={(c) => setOpt('musicConsent', c)} label={opts.commercialContent === true && opts.brandedContent === true ? t('compose.tiktok.musicBranded') : t('compose.tiktok.music')} />
          <div className="rounded-lg bg-secondary/60 p-3 mt-2">
            <p className="text-[12px] font-semibold text-foreground">{t('compose.tiktok.preview')}</p>
            <p className="mt-1 text-[13px] text-foreground whitespace-pre-wrap [overflow-wrap:anywhere]">{preview || t('compose.tiktok.previewEmpty')}</p>
          </div>
          <p className={hintCls}>{t('compose.tiktok.processing')}</p>
        </div>
      )}
    </fieldset>
  );
}

function VideoPreview({ url, frameMs, onFrame, onDuration = () => {}, mode, t }) {
  const ref = useRef(null);
  const [duration, setDuration] = useState(0);
  useEffect(() => { const v = ref.current; if (v && mode === 'frame' && Number.isFinite(v.duration)) v.currentTime = Math.min(v.duration, (frameMs || 0) / 1000); }, [frameMs, mode, duration]);
  if (!url) return null;
  return (
    <div className="space-y-2">
      <video ref={ref} src={url} className="w-full max-h-72 rounded-lg bg-black" controls={mode !== 'frame'} muted playsInline preload="metadata"
        onLoadedMetadata={(e) => { setDuration(e.currentTarget.duration || 0); onDuration(e.currentTarget.duration || 0); }} />
      {mode === 'frame' && duration > 0 && (
        <div>
          <label className={labelCls} htmlFor="cover-frame">{t('compose.cover.frameLabel', { s: ((frameMs || 0) / 1000).toFixed(1) })}</label>
          <input id="cover-frame" type="range" className="w-full accent-[var(--primary)]" min={0} max={Math.max(0, Math.floor(duration * 1000))} step={100} value={frameMs || 0} onChange={(e) => onFrame(Number(e.target.value))} />
        </div>
      )}
    </div>
  );
}

export default function ComposeTab({ accounts, profiles, editing, startDay, onDone, onLibrary, onClearEditing }) {
  const td = useTranslation('socialDash').t;
  const { t } = useTranslation('socialPosts');
  const [meta, setMeta] = useState(null);
  const [form, setForm] = useState(newFormState());
  const [issues, setIssues] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [person, setPerson] = useState(''); // whose accounts are listed ('' = everyone)
  const [videoDuration, setVideoDuration] = useState(0);
  const timer = useRef(null);
  const seq = useRef(0);

  useEffect(() => { softglazeApi.social.postsMeta().then(setMeta).catch((e) => setError(e.message)); }, []);

  const accountsById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const people = useMemo(() => {
    const ids = new Set(accounts.filter((a) => a.profileId != null).map((a) => a.profileId));
    return profiles.filter((p) => ids.has(p.id));
  }, [accounts, profiles]);
  const titleOf = useMemo(() => new Map(profiles.map((p) => [p.id, p.title])), [profiles]);
  // An edited post stays with its person; a new one can go to accounts of several people (one copy per person).
  const listed = useMemo(() => accounts
    .filter((a) => a.profileId != null && (editing ? a.profileId === editing.profileId : (!person || String(a.profileId) === person || (form.platforms[a.id] || {}).on)))
    .sort((a, b) => String(titleOf.get(a.profileId) || '').localeCompare(String(titleOf.get(b.profileId) || '')) || PLATFORM_ORDER.indexOf(a.platform) - PLATFORM_ORDER.indexOf(b.platform)), [accounts, editing, person, titleOf, form.platforms]);
  const groups = useMemo(() => splitByPerson(form.platforms, accountsById), [form.platforms, accountsById]);
  const payloads = useCallback((f) => splitByPerson(f.platforms, accountsById).map((g) => formToPayload({ ...f, profileId: g.profileId, platforms: g.platforms })), [accountsById]);

  // Editing a post from the queue.
  useEffect(() => {
    if (!editing) return;
    const f = postToForm(editing, accountsById);
    setForm(f); setNotice(''); setError('');
    if (f.videoPath) softglazeApi.social.mediaUrl({ path: f.videoPath }).then((r) => r && r.url && setForm((c) => ({ ...c, videoUrl: r.url }))).catch(() => {});
    if (f.coverPath) softglazeApi.social.mediaUrl({ path: f.coverPath }).then((r) => r && r.url && setForm((c) => ({ ...c, coverUrl: r.url }))).catch(() => {});
  }, [editing, accountsById]);

  // Started from a day in the Calendar or on Home: that day at 18:00, or within the hour when that has passed today.
  useEffect(() => {
    if (startDay && startDay.video && !editing) {
      const { path, name } = startDay.video;
      setForm((f) => ({ ...f, videoPath: path, videoName: name, videoUrl: '', coverFrameMs: 0, title: f.title || name }));
      softglazeApi.social.mediaUrl({ path }).then((r) => r && r.url && setForm((f) => (f.videoPath === path ? { ...f, videoUrl: r.url } : f))).catch(() => {});
    }
    if (startDay && startDay.person && !editing) setPerson(String(startDay.person));
    if (!startDay || !startDay.day || editing) return;
    const six = `${startDay.day}T18:00`; const soon = new Date(Date.now() + 60 * 60000);
    const when = new Date(six) > new Date() ? six : new Date(soon.getTime() - soon.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    setForm((f) => ({ ...f, mode: 'schedule', when }));
  }, [startDay, editing]);

  // Live validation (debounced). Only the latest answer counts.
  const hasInput = groups.length > 0;
  const mergeIssues = (list) => { const seen = new Set(); return list.flat().filter((i) => { const k = `${i.platform}|${i.code}|${JSON.stringify(i.params || {})}`; if (seen.has(k)) return false; seen.add(k); return true; }); };
  useEffect(() => {
    if (!hasInput) { setIssues([]); return undefined; }
    clearTimeout(timer.current);
    const mine = ++seq.current;
    timer.current = setTimeout(() => {
      Promise.all(payloads({ ...form, mode: form.mode === 'now' ? 'now' : form.when ? 'schedule' : 'draft' }).map((p) => softglazeApi.social.validatePost(p)))
        .then((rs) => { if (mine === seq.current) setIssues(mergeIssues(rs.map((r) => r.issues || []))); }).catch(() => {});
    }, 350);
    return () => clearTimeout(timer.current);
  }, [form, hasInput, payloads]);

  const set = useCallback((patch) => setForm((f) => ({ ...f, ...patch })), []);
  const setPlatform = (id, value) => setForm((f) => ({ ...f, platforms: { ...f.platforms, [id]: value } }));
  const togglePlatform = (a, on) => setPlatform(a.id, { ...(form.platforms[a.id] || {}), on, privacy: (form.platforms[a.id] || {}).privacy ?? (meta && meta.schemas[a.platform].privacy && !meta.schemas[a.platform].privacy.noDefault ? meta.schemas[a.platform].privacy.default : '') });

  async function pick(kind) {
    setError('');
    try {
      const r = await softglazeApi.social.pickFile({ kind });
      if (!r || r.canceled) return;
      if (kind === 'video') set({ videoPath: r.path, videoName: r.name, videoUrl: r.url || '', coverFrameMs: 0, title: form.title || r.name.replace(/\.[^.]+$/, '') });
      else set({ coverPath: r.path, coverUrl: r.url || '', coverMode: 'image' });
    } catch (e) { setError(e.message); }
  }

  async function submit(mode) {
    setBusy(true); setError(''); setNotice('');
    try {
      const list = payloads({ ...form, mode });
      let r = null;
      if (editing) {
        r = await softglazeApi.social.updatePost({ id: editing.id, ...list[0] });
        if (!r.ok) { setIssues(r.issues || []); setError(t('compose.fixFirst')); return; }
      } else {
        // Everyone's copy is checked before the first one is saved.
        const checks = (await Promise.all(list.map((p) => softglazeApi.social.validatePost(p)))).map((c) => c.issues || []);
        if (checks.some((c) => c.length)) { setIssues(mergeIssues(checks)); setError(t('compose.fixFirst')); return; }
        const saved = []; const bad = [];
        for (const p of list) { r = await softglazeApi.social.createPost(p); if (r.ok) saved.push(p); else bad.push(r.issues || []); }
        if (bad.length) {
          // What was saved is switched off, so trying again does not post it twice.
          const done = new Set(saved.flatMap((p) => p.targets.map((x) => String(x.socialAccountId))));
          setForm((f) => ({ ...f, platforms: Object.fromEntries(Object.entries(f.platforms).map(([id, v]) => [id, done.has(id) ? { ...v, on: false } : v])) }));
          setIssues(mergeIssues(bad)); setError(saved.length ? td('compose.partly', { n: saved.length, total: list.length }) : t('compose.fixFirst'));
          if (saved.length && onDone) onDone();
          return;
        }
      }
      setNotice(mode === 'draft' ? t('compose.savedDraft') : mode === 'now' ? t('compose.postingNow') : t('compose.scheduled'));
      setForm(newFormState());
      setIssues([]);
      if (editing && onClearEditing) onClearEditing();
      if (onDone) onDone(r.post);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  if (!meta) return <p className="text-sm text-muted-foreground">{t('loading')}</p>;
  // TikTok: promotion switched on but neither "your brand" nor "branded content" chosen -> the post button stays off.
  const tiktokChoiceMissing = Object.entries(form.platforms).some(([id, p]) => p && p.on && (accountsById.get(Number(id)) || {}).platform === 'tiktok'
    && p.options && p.options.commercialContent === true && p.options.yourBrand !== true && p.options.brandedContent !== true);
  const canQueue = groups.length > 0 && form.videoPath && !tiktokChoiceMissing;
  const previews = listed.filter((a) => (form.platforms[a.id] || {}).on);
  const general = issues.filter((i) => !i.platform);
  const byPlatform = (p) => issues.filter((i) => i.platform === p);
  const xUsed = xWeightedLength(previewText(form, 'x'));

  return (
    <div className="space-y-6">
        <form className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] items-start" onSubmit={(e) => { e.preventDefault(); submit(form.mode === 'now' ? 'now' : 'schedule'); }} noValidate>
          <div className="space-y-6 min-w-0">
            {editing && (
              <p role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 px-4 py-2.5 text-[13px] text-foreground">
                <span className="flex-1 basis-48">{t('compose.editing', { id: editing.id })}</span>
                <button type="button" className={secondaryBtn} onClick={() => { setForm(newFormState()); onClearEditing && onClearEditing(); }}><XIcon className="w-4 h-4" aria-hidden="true" />{t('compose.stopEditing')}</button>
              </p>
            )}

            <section className="rounded-xl border border-border bg-card p-4 sm:p-5 space-y-4" aria-labelledby="c-person">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <h3 id="c-person" className="text-[15px] font-semibold text-foreground">{td('compose.where')}</h3>
                {people.length > 1 && !editing && (
                  <label className="flex items-center gap-2 text-[12.5px] text-muted-foreground w-full sm:w-auto"><span className="shrink-0">{td('compose.show')}</span>
                    <select className={`${fieldCls} sm:w-52`} value={person} onChange={(e) => setPerson(e.target.value)}><option value="">{td('compose.everyone')}</option>{people.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select></label>
                )}
              </div>
              {listed.length === 0 ? <p className={hintCls}>{td('compose.none')}</p> : (
                <ul className="flex flex-wrap gap-2 max-h-72 overflow-y-auto">
                  {listed.map((a) => {
                    const usable = a.status === 'connected' && meta.postable.includes(a.platform);
                    const on = Boolean((form.platforms[a.id] || {}).on);
                    return (
                      <li key={a.id} className="max-w-full min-w-0">
                        <label className={`flex items-center gap-2.5 max-w-full min-h-12 px-3 py-1.5 rounded-lg border text-[13px] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary ${on ? 'border-primary bg-primary/10' : 'border-border hover:bg-secondary/50'} ${usable ? 'cursor-pointer' : 'opacity-60'}`}>
                          <input type="checkbox" className="h-4 w-4 shrink-0 accent-[var(--primary)]" disabled={!usable} checked={on} onChange={(e) => togglePlatform(a, e.target.checked)} />
                          <PlatformBadge platform={a.platform} />
                          <span className="min-w-0"><span className="block truncate font-semibold text-foreground">{a.handle || a.displayName || PLATFORM_NAMES[a.platform]}</span>
                            <span className="block truncate text-[12px] text-muted-foreground">{!usable ? (a.status !== 'connected' ? t('compose.person.reconnect') : t('compose.person.soon')) : people.length > 1 ? titleOf.get(a.profileId) : PLATFORM_NAMES[a.platform]}</span></span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
              {groups.length > 1 && <p className={hintCls}>{td('compose.several')}</p>}
            </section>

            <section className="rounded-xl border border-border bg-card p-4 sm:p-5 space-y-4" aria-labelledby="c-video">
              <h3 id="c-video" className="text-[15px] font-semibold text-foreground">{t('compose.video.title')}</h3>
              <div className="flex flex-wrap items-center gap-3">
                <button type="button" className={secondaryBtn} onClick={() => pick('video')}><FileVideo className="w-4 h-4" aria-hidden="true" />{form.videoPath ? t('compose.video.change') : t('compose.video.choose')}</button>
                {onLibrary && <button type="button" className={secondaryBtn} onClick={onLibrary}><FolderOpen className="w-4 h-4" aria-hidden="true" />{td('lib.choose')}</button>}
                <span className="text-[13px] text-foreground [overflow-wrap:anywhere] min-w-0">{form.videoName || <span className={hintCls}>{t('compose.video.none')}</span>}</span>
              </div>
              <VideoPreview url={form.videoUrl} frameMs={form.coverFrameMs} onFrame={(ms) => set({ coverFrameMs: ms })} onDuration={setVideoDuration} mode={form.coverMode} t={t} />
              <fieldset>
                <legend className={labelCls}>{t('compose.cover.title')}</legend>
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  {['frame', 'image'].map((m) => (
                    <label key={m} className="inline-flex items-center gap-2 min-h-9 text-[13px] text-foreground cursor-pointer">
                      <input type="radio" name="cover-mode" className="accent-[var(--primary)]" checked={form.coverMode === m} onChange={() => set({ coverMode: m })} />{t(`compose.cover.${m}`)}
                    </label>
                  ))}
                </div>
                {form.coverMode === 'image' && (
                  <div className="mt-2 flex flex-wrap items-center gap-3">
                    <button type="button" className={secondaryBtn} onClick={() => pick('image')}><ImageIcon className="w-4 h-4" aria-hidden="true" />{form.coverPath ? t('compose.cover.change') : t('compose.cover.choose')}</button>
                    {form.coverUrl && <img src={form.coverUrl} alt="" className="h-16 w-auto rounded-md border border-border" />}
                    <span className={`${hintCls} [overflow-wrap:anywhere]`}>{form.coverPath ? form.coverPath.split(/[\\/]/).pop() : t('compose.cover.none')}</span>
                  </div>
                )}
                <p className={`${hintCls} mt-2`}>{t('compose.cover.note')}</p>
              </fieldset>
            </section>

            <section className="rounded-xl border border-border bg-card p-4 sm:p-5 space-y-4" aria-labelledby="c-text">
              <h3 id="c-text" className="text-[15px] font-semibold text-foreground">{t('compose.text.title')}</h3>
              <div>
                <label className={labelCls} htmlFor="c-title">{t('compose.text.titleLabel')}</label>
                <input id="c-title" className={fieldCls} value={form.title} onChange={(e) => set({ title: e.target.value })} maxLength={500} />
                <Counter used={[...form.title].length} max={meta.limits.youtube.title} t={t} />
              </div>
              <div>
                <label className={labelCls} htmlFor="c-caption">{t('compose.text.captionLabel')}</label>
                <textarea id="c-caption" rows={4} className={areaCls} value={form.caption} onChange={(e) => set({ caption: e.target.value })} />
                {Object.entries(form.platforms).some(([id, p]) => p.on && accountsById.get(Number(id)) && accountsById.get(Number(id)).platform === 'x') && <Counter used={xUsed} max={meta.limits.x.weighted} t={t} />}
              </div>
              <TagPicker tags={form.tags} onChange={(tags) => set({ tags })} initialLists={meta.tagLists} />
            </section>

            {Object.entries(form.platforms).filter(([, p]) => p && p.on).map(([id, p]) => {
              const a = accountsById.get(Number(id));
              if (!a) return null;
              const pi = byPlatform(a.platform);
              return (
                <div key={id} className="space-y-2">
                  <PlatformPanel account={a} meta={meta} form={form} value={p} onChange={(v) => setPlatform(id, v)} videoDurationSec={form.videoUrl ? videoDuration : 0} t={t} />
                  {pi.length > 0 && <ul className="space-y-1" aria-label={PLATFORM_NAMES[a.platform]}>{pi.map((i, n) => <li key={`${i.code}${n}`} className="flex items-start gap-2 text-[12.5px]" style={dangerStyle}><AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />{issueText(t, i)}</li>)}</ul>}
                </div>
              );
            })}
          </div>

          <div className="space-y-6 min-w-0 lg:sticky lg:top-4">
          <aside className="rounded-xl border border-border bg-card p-4 sm:p-5 space-y-4" aria-labelledby="c-when">
            <h3 id="c-when" className="text-[15px] font-semibold text-foreground inline-flex items-center gap-2"><CalendarClock className="w-4 h-4 text-primary" aria-hidden="true" />{t('compose.when.title')}</h3>
            <fieldset className="space-y-2">
              <legend className="sr-only">{t('compose.when.title')}</legend>
              {['schedule', 'now'].map((m) => (
                <label key={m} className="flex items-center gap-2 min-h-9 text-[13px] text-foreground cursor-pointer">
                  <input type="radio" name="when-mode" className="accent-[var(--primary)]" checked={form.mode === m} onChange={() => set({ mode: m })} />{t(`compose.when.${m}`)}
                </label>
              ))}
            </fieldset>
            {form.mode === 'schedule' && (
              <div>
                <label className={labelCls} htmlFor="c-when-in">{t('compose.when.label')}</label>
                <input id="c-when-in" type="datetime-local" className={fieldCls} value={form.when} min={nowLocalInput()} onChange={(e) => set({ when: e.target.value })} />
                <p className={`${hintCls} mt-1`}>{t('compose.when.hint')}</p>
              </div>
            )}
            {general.length > 0 && (
              <ul className="space-y-1" role="alert">{general.map((i, n) => <li key={`${i.code}${n}`} className="flex items-start gap-2 text-[12.5px]" style={dangerStyle}><AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />{issueText(t, i)}</li>)}</ul>
            )}
            {error && <p role="alert" className="text-[12.5px]" style={dangerStyle}>{error}</p>}
            {notice && <p role="status" className="text-[12.5px] text-foreground">{notice}</p>}
            <div className="flex flex-col gap-2">
              <button type="submit" className={primaryBtn} disabled={busy || !canQueue} title={tiktokChoiceMissing ? t('compose.tiktok.chooseCommercial') : undefined}>{busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Send className="w-4 h-4" aria-hidden="true" />}{form.mode === 'now' ? t('compose.postNow') : t('compose.schedule')}</button>
              <button type="button" className={secondaryBtn} disabled={busy || !form.videoPath || groups.length === 0} onClick={() => submit('draft')}><Save className="w-4 h-4" aria-hidden="true" />{t('compose.saveDraft')}</button>
            </div>
            <p className={hintCls}>{t('compose.pcOn')}</p>
          </aside>
          <section className="rounded-xl border border-border bg-card p-4 sm:p-5" aria-labelledby="c-prev">
            <h3 id="c-prev" className="text-[15px] font-semibold text-foreground">{td('compose.preview')}</h3>
            {previews.length === 0 || !form.videoUrl ? <p className={`${hintCls} mt-2`}>{td('compose.previewEmpty')}</p> : (
              <ul className="mt-3 space-y-4">
                {previews.filter((a, i) => previews.findIndex((b) => b.platform === a.platform) === i).map((a) => (
                  <li key={a.id} className="rounded-xl border border-border overflow-hidden mx-auto max-w-64">
                    <p className="flex items-center gap-2 px-3 py-2 text-[13px] font-semibold text-foreground"><PlatformBadge platform={a.platform} /><span className="truncate">{a.handle || a.displayName}</span></p>
                    {form.coverMode === 'image' && form.coverUrl ? <img src={form.coverUrl} alt="" className="w-full aspect-[9/14] object-cover bg-black" /> : <video key={form.videoUrl} src={`${form.videoUrl}#t=${Math.max(0.1, (form.coverFrameMs || 0) / 1000)}`} muted playsInline preload="metadata" className="w-full aspect-[9/14] object-cover bg-black" aria-hidden="true" />}
                    <p className="px-3 py-2 text-[12.5px] text-foreground whitespace-pre-line [overflow-wrap:anywhere] line-clamp-5">{previewText(form, a.platform, form.platforms[a.id] || {})}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>
          </div>
        </form>
    </div>
  );
}
