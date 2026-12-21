import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import i18next from 'i18next';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Check, Copy, ExternalLink, Loader2, Pencil, RotateCcw, Settings2, Trash2, Undo2 } from 'lucide-react';
import { PlatformIcon, PLATFORM_NAMES } from '@/components/SocialIcons.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { applyEvent, canCancel, canEdit, detailHasNoMessage, detailRows, groupByDay, hasFailed, platformReason } from '@/lib/socialPosts.mjs';
import ConfirmDialog from '@/components/tools/ConfirmDialog.jsx';
import { dangerStyle, fieldCls, hintCls, labelCls, primaryBtn, secondaryBtn } from './ui.js';

const TONE = { published: 'var(--success)', failed: 'var(--destructive)', uploading: 'var(--primary)', processing: 'var(--primary)', queued: 'var(--muted-foreground)', skipped: 'var(--muted-foreground)' };

function CopyLink({ target, post, lang, t }) {
  const [done, setDone] = useState(false);
  const label = t('queue.copyLabel', { platform: PLATFORM_NAMES[target.platform], handle: target.handle || '', caption: String(post.caption || post.title || '').slice(0, 30), when: post.scheduledAt ? new Date(post.scheduledAt).toLocaleString(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '' });
  return (
    <button type="button" className="inline-flex items-center gap-1 min-h-8 px-2 rounded-md text-[12px] font-semibold text-primary hover:bg-primary/10" title={label}
      onClick={() => { navigator.clipboard && navigator.clipboard.writeText(target.permalink).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }).catch(() => {}); }}>
      {done ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}{done ? t('queue.copied') : t('queue.copyLink')}
    </button>
  );
}

// The platform's own error fields, folded away until asked for. Shown only when the app kept some.
function FailureDetails({ detail, t }) {
  const rows = detailRows(detail);
  if (!rows.length) return null;
  const label = (k) => t(`queue.detail.${k}`);
  return (
    <details className="basis-full text-[12px] text-muted-foreground">
      <summary className="cursor-pointer select-none font-semibold text-primary min-h-8 inline-flex items-center">{t('queue.detail.title')}</summary>
      {detailHasNoMessage(detail) && <p className="mt-1">{t('queue.detail.noMessage')}</p>}
      <dl className="mt-1 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5">
        {rows.map((r) => (
          <div key={r.key} className="contents">
            <dt className="font-semibold">{label(r.key)}</dt>
            <dd className="m-0 [overflow-wrap:anywhere] select-text">{r.key === 'step' ? t(`queue.detail.steps.${r.value}`, { defaultValue: r.value }) : r.value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function TargetRow({ target, live, post, lang, t, onRetry }) {
  const status = (live && live.status) || target.status;
  const percent = live && live.percent != null ? live.percent : null;
  const err = target.errorCode === 'PLATFORM_NOT_BOUGHT' ? i18next.t('addons:errors.PLATFORM_NOT_BOUGHT', { platform: PLATFORM_NAMES[target.platform] || target.platform })
    : target.errorCode ? t(`errors.${target.errorCode}`, { defaultValue: target.error || target.errorCode }) : null;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 border-t border-border first:border-t-0">
      <span className="inline-flex items-center gap-2 w-52 max-w-full shrink-0 text-[13px] text-foreground min-w-0">
        <PlatformIcon platform={target.platform} className="w-4 h-4 text-muted-foreground shrink-0" />
        <span className="min-w-0">
          <span className="block">{PLATFORM_NAMES[target.platform]}</span>
          {target.handle ? <span className="block truncate text-[12px] text-muted-foreground" title={target.handle}>{target.handle}</span> : null}
        </span>
      </span>
      <span className="inline-flex items-center gap-1.5 text-[12.5px] text-foreground">
        <span className="h-2 w-2 rounded-full shrink-0" style={{ background: TONE[status] || TONE.queued }} aria-hidden="true" />
        {t(`status.${status}`)}{(status === 'uploading' || status === 'processing') && percent != null ? ` ${percent}%` : ''}
      </span>
      {(status === 'uploading' || status === 'processing') && <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" aria-hidden="true" />}
      {status === 'queued' && target.nextAttemptAt && target.attempts > 0 && <span className={hintCls}>{t('queue.retryAt', { when: new Date(target.nextAttemptAt).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' }) })}</span>}
      {target.permalink && <span className="inline-flex items-center gap-1 ms-auto"><CopyLink target={target} post={post} lang={lang} t={t} />
        <a className="inline-flex items-center gap-1 min-h-8 px-2 rounded-md text-[12px] font-semibold text-primary hover:bg-primary/10" href={target.permalink} target="_blank" rel="noreferrer"><ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />{t('queue.open')}</a></span>}
      {status === 'published' && typeof target.error === 'string' && target.error.startsWith('warnings:') && (
        <span className={`basis-full ${hintCls}`}>{target.error.slice(9).split(',').map((w) => t(`warnings.${w.trim().split(':')[0]}`, { defaultValue: '' })).filter(Boolean).join(' ')}</span>
      )}
      {status === 'failed' && (
        <span className="basis-full flex flex-wrap items-start gap-2 text-[12.5px]" style={dangerStyle}>
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" /><span className="flex-1 basis-56 [overflow-wrap:anywhere]">{err}{platformReason(target.errorDetail) ? ` ${platformReason(target.errorDetail)}` : ''}</span>
          {target.errorCode !== 'NOT_CONNECTED_YET' && <button type="button" className="inline-flex items-center gap-1 min-h-8 px-2 rounded-md text-[12px] font-semibold text-primary hover:bg-primary/10" onClick={() => onRetry(post, target)}><RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />{t('queue.retry')}</button>}
          <FailureDetails detail={target.errorDetail} t={t} />
        </span>
      )}
    </li>
  );
}

function QueueSettings({ t }) {
  const [q, setQ] = useState(null);
  const [bg, setBg] = useState(null);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    softglazeApi.social.getQueueSettings().then(setQ).catch((e) => setErr(e.message));
    softglazeApi.social.getBackground().then(setBg).catch(() => setBg({ enabled: false }));
  }, []);
  async function save(next) {
    setErr(''); setMsg('');
    try { setQ(await softglazeApi.social.setQueueSettings(next)); setMsg(t('settings.saved')); } catch (e) { setErr(e.message); }
  }
  async function setBackground(enabled) {
    setErr(''); setMsg('');
    try { await softglazeApi.social.setBackground({ enabled }); setBg((b) => ({ ...b, enabled })); setMsg(t('settings.saved')); } catch (e) { setErr(e.message); }
  }
  if (!q) return null;
  const num = (key, label, min, max) => (
    <div>
      <label className={labelCls} htmlFor={`qs-${key}`}>{label}</label>
      <input id={`qs-${key}`} type="number" inputMode="numeric" min={min} max={max} className={`${fieldCls} sm:max-w-32`} value={q[key]} onChange={(e) => setQ({ ...q, [key]: e.target.value })} onBlur={() => save({ [key]: q[key] })} />
    </div>
  );
  return (
    <details className="rounded-xl border border-border bg-card">
      <summary className="flex items-center gap-3 p-4 sm:p-5 cursor-pointer min-h-11 list-none [&::-webkit-details-marker]:hidden">
        <Settings2 className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
        <span className="text-[15px] font-semibold text-foreground">{t('settings.title')}</span>
      </summary>
      <div className="px-4 sm:px-5 pb-5 pt-4 border-t border-border space-y-5">
        <div className="grid gap-4 sm:grid-cols-3">
          {num('concurrency', t('settings.concurrency'), 1, 10)}
          {num('spacingMinutes', t('settings.spacing'), 0, 120)}
          {num('missedWindowHours', t('settings.window'), 1, 168)}
        </div>
        <div className="flex items-start gap-3">
          <input id="qs-missed" type="checkbox" className="mt-1 h-4 w-4 accent-[var(--primary)]" checked={q.runMissed} onChange={(e) => save({ runMissed: e.target.checked })} />
          <label htmlFor="qs-missed" className="text-[13px] text-foreground leading-snug">{t('settings.runMissed')}<span className={`block ${hintCls}`}>{t('settings.runMissedHint', { hours: q.missedWindowHours })}</span></label>
        </div>
        <div className="flex items-start gap-3">
          <input id="qs-bg" type="checkbox" className="mt-1 h-4 w-4 accent-[var(--primary)]" checked={Boolean(bg && bg.enabled)} onChange={(e) => setBackground(e.target.checked)} />
          <label htmlFor="qs-bg" className="text-[13px] text-foreground leading-snug">{t('settings.background')}
            <span className={`block ${hintCls}`}>{t('settings.backgroundHint')}{bg && bg.store ? ` ${t('settings.backgroundStore')}` : ''}</span></label>
        </div>
        {msg && <p role="status" className={hintCls}>{msg}</p>}
        {err && <p role="alert" className="text-[12.5px]" style={dangerStyle}>{err}</p>}
      </div>
    </details>
  );
}

export default function QueueTab({ profiles, onEdit, refreshKey }) {
  const { t, i18n } = useTranslation('socialPosts');
  const [posts, setPosts] = useState(null);
  const [live, setLive] = useState({});
  const [person, setPerson] = useState('');
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState(null); // the post waiting for "Remove?"
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const load = useCallback(async () => {
    try {
      const r = await softglazeApi.social.listPosts(person ? { profileId: Number(person) } : {});
      if (mounted.current) { setPosts(r.posts || []); setLive({}); }
    } catch (e) { if (mounted.current) setError(e.message); }
  }, [person]);
  useEffect(() => { load(); }, [load, refreshKey]);
  useEffect(() => softglazeApi.social.onPostEvent((ev) => {
    if (ev.type === 'target') setLive((l) => applyEvent(l, ev));
    if (ev.type === 'post' || (ev.type === 'target' && ['published', 'failed', 'queued'].includes(ev.status))) load();
  }), [load]);

  async function act(fn) { setError(''); try { await fn(); await load(); } catch (e) { setError(e.message); } }
  const groups = useMemo(() => groupByDay(posts || []), [posts]);
  const dayLabel = (day) => (day === 'none' ? t('queue.noTime') : new Intl.DateTimeFormat(i18n.language, { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${day}T12:00:00`)));
  const timeLabel = (iso) => (iso ? new Intl.DateTimeFormat(i18n.language, { hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : '');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="sm:w-64 w-full">
          <label className={labelCls} htmlFor="q-person">{t('queue.person')}</label>
          <select id="q-person" className={fieldCls} value={person} onChange={(e) => setPerson(e.target.value)}>
            <option value="">{t('queue.everyone')}</option>
            {profiles.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
          </select>
        </div>
        <button type="button" className={secondaryBtn} onClick={load}><RotateCcw className="w-4 h-4" aria-hidden="true" />{t('queue.refresh')}</button>
      </div>
      {error && <p role="alert" className="text-[12.5px]" style={dangerStyle}>{error}</p>}
      {posts && posts.length === 0 && (
        <div className="rounded-xl border border-dashed border-border bg-card/60 p-8 text-center">
          <h3 className="text-[15px] font-semibold text-foreground">{t('queue.emptyTitle')}</h3>
          <p className="mt-2 mx-auto max-w-md text-[13px] text-muted-foreground leading-relaxed">{t('queue.emptyBody')}</p>
        </div>
      )}
      {groups.map((g) => (
        <section key={g.day} aria-label={dayLabel(g.day)} className="space-y-3">
          <h3 className="text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">{dayLabel(g.day)}</h3>
          <ul className="space-y-3">
            {g.posts.map((p) => (
              <li key={p.id} className="rounded-xl border border-border bg-card p-4 sm:p-5">
                <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
                  <div className="min-w-0 flex-1 basis-60">
                    <p className="text-[12px] text-muted-foreground">{timeLabel(p.scheduledAt)}{p.personTitle ? ` · ${p.personTitle}` : ''} · {t(`postStatus.${p.status}`)}</p>
                    <h4 className="text-[14px] font-semibold text-foreground [overflow-wrap:anywhere]">{p.title || String(p.videoPath).split(/[\\/]/).pop()}</h4>
                    {p.caption ? <p className="mt-0.5 text-[12.5px] text-muted-foreground line-clamp-2 [overflow-wrap:anywhere]">{p.caption}</p> : null}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {canEdit(p) && <button type="button" className={secondaryBtn} onClick={() => onEdit(p)}><Pencil className="w-4 h-4" aria-hidden="true" />{t('queue.edit')}</button>}
                    {canCancel(p) && <button type="button" className={secondaryBtn} onClick={() => act(() => softglazeApi.social.cancelPost({ id: p.id }))}><Undo2 className="w-4 h-4" aria-hidden="true" />{t('queue.cancel')}</button>}
                    {hasFailed(p) && p.targets.some((x) => x.status === 'failed' && x.errorCode !== 'NOT_CONNECTED_YET') && <button type="button" className={secondaryBtn} onClick={() => act(() => softglazeApi.social.retryPost({ id: p.id }))}><RotateCcw className="w-4 h-4" aria-hidden="true" />{t('queue.retryAll')}</button>}
                    {p.status === 'draft' && <button type="button" className={primaryBtn} onClick={() => act(() => softglazeApi.social.schedulePost({ id: p.id }).then((r) => { if (r && r.ok === false) throw new Error(t('queue.cannotSchedule')); }))}>{t('queue.schedule')}</button>}
                    {p.status !== 'publishing' && <button type="button" className={secondaryBtn} aria-label={t('queue.remove')} onClick={() => setRemoving(p)}><Trash2 className="w-4 h-4" aria-hidden="true" /></button>}
                  </div>
                </div>
                <ul className="mt-3">{p.targets.map((tg) => <TargetRow key={tg.id} target={tg} live={live[tg.id]} post={p} lang={i18n.language} t={t} onRetry={(post, target) => act(() => softglazeApi.social.retryPost({ id: post.id, targetId: target.id }))} />)}</ul>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <QueueSettings t={t} />
      <ConfirmDialog open={Boolean(removing)} title={t('queue.remove')} description={t('queue.confirmRemove')} confirmLabel={t('queue.remove')}
        onConfirm={() => { const p = removing; setRemoving(null); if (p) act(() => softglazeApi.social.removePost({ id: p.id })); }} onCancel={() => setRemoving(null)} />
    </div>
  );
}
