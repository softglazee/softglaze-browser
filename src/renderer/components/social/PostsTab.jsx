import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy, Download, ExternalLink, History, ImageUp, Loader2, Pencil, RefreshCw, Settings2, Trash2, X as XIcon } from 'lucide-react';
import { PlatformIcon, PLATFORM_NAMES } from '@/components/SocialIcons.jsx';
import { change } from '@/lib/socialDash.mjs';
import DayBars from './DayBars.jsx';
import { signedPercent } from './HomeTab.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { copyText, formatCount, shownMetrics, sparkPath, statsState, tableRows } from '@/lib/socialLibrary.mjs';
import ConfirmDialog from '@/components/tools/ConfirmDialog.jsx';
import { areaCls, dangerStyle, fieldCls, hintCls, labelCls, primaryBtn, secondaryBtn } from './ui.js';

const HISTORY_KEYS = ['views', 'likes', 'comments', 'shares', 'saves', 'reach'];
const smallBtn = 'inline-flex items-center gap-1.5 min-h-9 px-2.5 rounded-md text-[12px] font-semibold text-primary hover:bg-primary/10 disabled:opacity-50';

function Thumb({ row }) {
  const [bad, setBad] = useState(false);
  const isImage = Boolean(row.thumbIsImage);
  return (
    <span className="relative h-[72px] w-[54px] shrink-0 overflow-hidden rounded-md bg-secondary grid place-items-center" aria-hidden="true">
      {row.thumb && !bad ? (isImage
        ? <img src={row.thumb} alt="" className="h-full w-full object-cover" onError={() => setBad(true)} />
        : <video src={`${row.thumb}#t=0.1`} muted preload="metadata" playsInline className="h-full w-full object-cover" onError={() => setBad(true)} />)
        : <PlatformIcon platform={row.platform} className="w-5 h-5 text-muted-foreground" />}
      <span className="absolute bottom-0.5 end-0.5 rounded bg-background/90 p-0.5"><PlatformIcon platform={row.platform} className="w-3 h-3 text-foreground" /></span>
    </span>
  );
}

function Numbers({ row, locale, t }) {
  const state = statsState(row.stats);
  if (state === 'numbers') {
    return (
      <dl className="grid grid-cols-3 gap-x-4 gap-y-2">
        {shownMetrics(row.stats).map((m) => (
          <div key={m.key} className="min-w-0">
            <dd className="text-[15px] font-semibold text-foreground tabular-nums leading-tight order-first" title={String(m.value)}>{formatCount(m.value, locale)}</dd>
            <dt className="text-[12px] text-muted-foreground">{t(`library.stats.${m.key}`)}</dt>
          </div>
        ))}
      </dl>
    );
  }
  return <p className={hintCls}>{state === 'unread' ? t('library.stats.never') : t(`library.stats.errors.${state}`, { defaultValue: t('library.stats.errors.NOT_AVAILABLE') })}</p>;
}

function HistoryPanel({ row, locale, t }) {
  const [points, setPoints] = useState(null);
  useEffect(() => { softglazeApi.social.libraryHistory({ targetId: row.targetId, days: 60 }).then((r) => setPoints(r.points || [])).catch(() => setPoints([])); }, [row.targetId]);
  if (!points) return <p className={hintCls}>{t('loading')}</p>;
  if (points.length < 2) return <p className={hintCls}>{t('library.history.few')}</p>;
  const metrics = HISTORY_KEYS.filter((k) => points.some((p) => p[k] != null));
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {metrics.slice(0, 4).map((k) => {
        const vals = points.map((p) => p[k] || 0);
        return (
          <div key={k} className="rounded-lg border border-border p-3">
            <p className="text-[12px] text-muted-foreground">{t(`library.stats.${k}`)}</p>
            <p className="text-[16px] font-semibold text-foreground tabular-nums">{formatCount(vals[vals.length - 1], locale)}</p>
            <svg viewBox="0 0 120 32" className="mt-1 h-8 w-full" role="img" aria-label={t('library.history.aria', { metric: t(`library.stats.${k}`), from: formatCount(vals[0], locale), to: formatCount(vals[vals.length - 1], locale), n: vals.length })} preserveAspectRatio="none">
              <path d={sparkPath(vals)} fill="none" stroke="var(--chart-1)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            </svg>
          </div>
        );
      })}
    </div>
  );
}

function EditPanel({ row, onClose, onSaved, t }) {
  const cap = row.edit || { fields: [] };
  const [title, setTitle] = useState(row.title || '');
  const [caption, setCaption] = useState(row.caption || '');
  const [tags, setTags] = useState('');
  const [cover, setCover] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const can = (f) => cap.fields.includes(f);
  async function pickCover() {
    const r = await softglazeApi.social.pickFile({ kind: 'image' });
    if (r && !r.canceled) setCover({ path: r.path, name: r.name });
  }
  async function save() {
    setBusy(true); setErr(''); setMsg('');
    const patch = {};
    if (can('title') && title !== (row.title || '')) patch.title = title;
    if (can('caption') && caption !== (row.caption || '')) patch.caption = caption;
    if (can('tags') && tags.trim()) patch.tags = tags;
    if (cover) patch.coverPath = cover.path;
    if (!Object.keys(patch).length) { setBusy(false); setMsg(t('library.edit.nothing')); return; }
    try {
      const r = await softglazeApi.social.editPublished({ targetId: row.targetId, patch });
      if (r && r.ok) { setMsg(t('library.edit.saved')); onSaved(); } else setErr(t(`library.edit.errors.${r.code}`, { defaultValue: r.message || r.code }));
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  if (!cap.fields.length) {
    return (
      <div className="rounded-lg bg-secondary/60 p-3 text-[13px] text-foreground flex flex-wrap items-start gap-3">
        <span className="flex-1 basis-56">{t(`library.edit.reasons.${cap.reason || 'NO_EDIT'}`, { defaultValue: t('library.edit.reasons.NO_EDIT') })}</span>
        <button type="button" className={smallBtn} onClick={onClose}><XIcon className="w-4 h-4" aria-hidden="true" />{t('library.close')}</button>
      </div>
    );
  }
  const uid = `e${row.targetId}`;
  return (
    <div className="rounded-lg border border-border p-3 sm:p-4 space-y-3">
      <h4 className="text-[13px] font-semibold text-foreground">{t('library.edit.title')}</h4>
      {cap.reconnect && <p className="text-[12.5px] text-foreground rounded-md bg-secondary/60 p-2.5">{t('library.edit.reconnectYouTube')}</p>}
      {can('title') && (<div><label className={labelCls} htmlFor={`${uid}-t`}>{t('library.edit.fieldTitle')}</label><input id={`${uid}-t`} className={fieldCls} value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} /></div>)}
      {can('caption') && (<div><label className={labelCls} htmlFor={`${uid}-c`}>{t('library.edit.fieldCaption')}</label><textarea id={`${uid}-c`} rows={4} className={areaCls} value={caption} onChange={(e) => setCaption(e.target.value)} /></div>)}
      {can('tags') && (<div><label className={labelCls} htmlFor={`${uid}-g`}>{t('library.edit.fieldTags')}</label><input id={`${uid}-g`} className={fieldCls} value={tags} onChange={(e) => setTags(e.target.value)} placeholder={t('library.edit.tagsHint')} /><p className={hintCls}>{t('library.edit.tagsKeep')}</p></div>)}
      {can('cover') && (
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className={secondaryBtn} onClick={pickCover}><ImageUp className="w-4 h-4" aria-hidden="true" />{t('library.edit.chooseCover')}</button>
          <span className={`${hintCls} [overflow-wrap:anywhere]`}>{cover ? cover.name : t('library.edit.coverHint')}</span>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primaryBtn} disabled={busy} onClick={save}>{busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Check className="w-4 h-4" aria-hidden="true" />}{t('library.edit.save')}</button>
        <button type="button" className={secondaryBtn} onClick={onClose}>{t('library.close')}</button>
      </div>
      {msg && <p role="status" className={hintCls}>{msg}</p>}
      {err && <p role="alert" className="text-[12.5px]" style={dangerStyle}>{err}</p>}
    </div>
  );
}

function TotalsTable({ title, map, locale, t, platforms }) {
  const cell = 'py-1.5 ps-3 text-[13px] tabular-nums text-end';
  return (
    <div className="min-w-0">
      <h4 className="text-[12px] font-semibold text-foreground mb-1">{title}</h4>
      <div className="overflow-x-auto">
        <table className="w-full text-start">
          <thead>
            <tr className="text-[11.5px] text-muted-foreground">
              <th scope="col" className="py-1 pe-3 text-start font-medium"><span className="sr-only">{title}</span></th>
              {['views', 'likes', 'comments', 'shares'].map((k) => <th key={k} scope="col" className={`py-1 ps-3 text-end font-medium ${k === 'comments' || k === 'shares' ? 'hidden sm:table-cell' : ''}`}>{t(`library.stats.${k}`)}</th>)}
            </tr>
          </thead>
          <tbody>
            {tableRows(map).map((r) => (
              <tr key={r.name} className="border-t border-border">
                <th scope="row" className="py-1.5 pe-3 text-start text-[13px] font-medium text-foreground whitespace-nowrap max-w-[11rem] sm:max-w-none truncate" title={platforms ? undefined : r.name || undefined}>
                  {platforms ? <span className="inline-flex items-center gap-1.5"><PlatformIcon platform={r.name} className="w-3.5 h-3.5 text-muted-foreground" />{PLATFORM_NAMES[r.name] || r.name}</span> : (r.name || t('library.totals.noPerson'))}
                </th>
                {['views', 'likes', 'comments', 'shares'].map((k) => <td key={k} className={`${cell} ${k === 'comments' || k === 'shares' ? 'hidden sm:table-cell' : ''}`}>{formatCount(r[k], locale)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Totals({ totals, locale, days, t }) {
  const td = useTranslation('socialDash').t;
  const [metric, setMetric] = useState('views');
  if (!totals || !totals.withStats) return <p className={hintCls}>{t('library.totals.none')}</p>;
  const chart = td('results.perDay', { metric: t(`library.stats.${metric}`) });
  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {['views', 'likes', 'comments', 'shares'].map((k) => (
          <div key={k} className="rounded-lg border border-border p-3">
            <dt className="text-[12px] text-muted-foreground">{t(`library.stats.${k}`)}</dt>
            <dd className="text-[22px] font-semibold text-foreground tabular-nums">{new Intl.NumberFormat(locale).format(totals.gainedTotal[k])}</dd>
            {totals.previous && change(totals.gainedTotal[k], totals.previous[k]) != null && <dd className="text-[12px] text-muted-foreground">{td('results.before', { p: signedPercent(change(totals.gainedTotal[k], totals.previous[k]), locale), n: days })}</dd>}
          </div>
        ))}
      </dl>
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[13px] font-semibold text-foreground">{chart}</p>
          <div className="flex flex-wrap gap-1">{['views', 'likes', 'comments', 'shares'].map((k) => <button key={k} type="button" aria-pressed={metric === k} onClick={() => setMetric(k)} className={`min-h-9 px-3 rounded-md text-[12.5px] font-semibold ${metric === k ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:text-foreground'}`}>{t(`library.stats.${k}`)}</button>)}</div>
        </div>
        <DayBars data={totals.gained.map((g) => ({ day: g.day, value: g.totals[metric] }))} label={chart} locale={locale} />
      </div>
      {Object.keys(totals.gainedByPerson).length > 1 && (
        <div className="overflow-x-auto relative">
          <p className="text-[13px] font-semibold text-foreground mb-1">{td('results.byPerson', { n: days })}</p>
          <table className="w-full text-start"><thead><tr className="text-[12px] text-muted-foreground"><th scope="col" className="py-1.5 pe-3 text-start font-medium">{td('team.person')}</th><th scope="col" className="py-1.5 ps-3 text-end font-medium">{td('results.posts')}</th>{['views', 'likes', 'comments', 'shares'].map((k) => <th key={k} scope="col" className={`py-1.5 ps-3 text-end font-medium ${k === 'comments' || k === 'shares' ? 'hidden sm:table-cell' : ''}`}>{t(`library.stats.${k}`)}</th>)}</tr></thead>
            <tbody>{Object.entries(totals.gainedByPerson).sort((a, b) => b[1].totals.views - a[1].totals.views).map(([id, p]) => (
              <tr key={id} className="border-t border-border"><th scope="row" className="py-2 pe-3 text-start text-[13px] font-semibold text-foreground max-w-40 sm:max-w-none truncate">{p.person || t('library.totals.noPerson')}</th><td className="py-2 ps-3 text-end text-[13px] tabular-nums">{(totals.postsByPerson[id] || {}).n || 0}</td>
                {['views', 'likes', 'comments', 'shares'].map((k) => <td key={k} className={`py-2 ps-3 text-end text-[13px] tabular-nums ${k === 'comments' || k === 'shares' ? 'hidden sm:table-cell' : ''}`}>{new Intl.NumberFormat(locale).format(p.totals[k])}</td>)}</tr>))}</tbody></table>
        </div>
      )}
      <p className="text-[13px] font-semibold text-foreground pt-1">{td('results.allTime')}</p>
      <div className="grid gap-5 md:grid-cols-2">
        <TotalsTable title={t('library.totals.byPlatform')} map={totals.byPlatform} locale={locale} t={t} platforms />
        <TotalsTable title={t('library.totals.byPerson')} map={totals.byPerson} locale={locale} t={t} />
      </div>
    </div>
  );
}

function LibrarySettings({ t }) {
  const [s, setS] = useState(null);
  const [msg, setMsg] = useState('');
  useEffect(() => { softglazeApi.social.getLibrarySettings().then(setS).catch(() => {}); }, []);
  async function save(patch) { try { const r = await softglazeApi.social.setLibrarySettings(patch); setS(r); setMsg(t('settings.saved')); } catch (e) { setMsg(e.message); } }
  if (!s) return null;
  return (
    <details className="rounded-xl border border-border bg-card">
      <summary className="flex items-center gap-3 p-4 sm:p-5 cursor-pointer min-h-11 list-none [&::-webkit-details-marker]:hidden">
        <Settings2 className="w-4 h-4 text-primary shrink-0" aria-hidden="true" /><span className="text-[15px] font-semibold text-foreground">{t('library.settings.title')}</span>
      </summary>
      <div className="px-4 sm:px-5 pb-5 pt-4 border-t border-border space-y-4">
        <div className="flex items-start gap-3">
          <input id="ls-auto" type="checkbox" className="mt-1 h-4 w-4 accent-[var(--primary)]" checked={s.auto} onChange={(e) => save({ auto: e.target.checked })} />
          <label htmlFor="ls-auto" className="text-[13px] text-foreground leading-snug">{t('library.settings.auto')}<span className={`block ${hintCls}`}>{t('library.settings.autoHint')}</span></label>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div><label className={labelCls} htmlFor="ls-int">{t('library.settings.every')}</label><input id="ls-int" type="number" min={1} max={168} className={`${fieldCls} sm:max-w-32`} value={s.intervalHours} onChange={(e) => setS({ ...s, intervalHours: e.target.value })} onBlur={() => save({ intervalHours: s.intervalHours })} /></div>
          <div><label className={labelCls} htmlFor="ls-win">{t('library.settings.window')}</label><input id="ls-win" type="number" min={7} max={365} className={`${fieldCls} sm:max-w-32`} value={s.windowDays} onChange={(e) => setS({ ...s, windowDays: e.target.value })} onBlur={() => save({ windowDays: s.windowDays })} /></div>
        </div>
        <div className="flex items-start gap-3">
          <input id="ls-x" type="checkbox" className="mt-1 h-4 w-4 accent-[var(--primary)]" checked={s.refreshX} onChange={(e) => save({ refreshX: e.target.checked })} />
          <label htmlFor="ls-x" className="text-[13px] text-foreground leading-snug">{t('library.settings.refreshX')}<span className={`block ${hintCls}`}>{t('library.settings.refreshXHint')}</span></label>
        </div>
        {msg && <p role="status" className={hintCls}>{msg}</p>}
      </div>
    </details>
  );
}

export default function PostsTab({ profiles, refreshKey }) {
  const { t, i18n } = useTranslation('socialPosts');
  const td = useTranslation('socialDash').t;
  const locale = i18n.language;
  const [days, setDays] = useState(30);
  const [rows, setRows] = useState(null);
  const [totals, setTotals] = useState(null);
  const [person, setPerson] = useState('');
  const [platform, setPlatform] = useState('');
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState(() => new Set());
  const [open, setOpen] = useState({});
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState(null); // { row, busy } while "Delete from <platform>?" is open
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const load = useCallback(async () => {
    try {
      const personId = person ? Number(person) : undefined;
      const [l, tt] = await Promise.all([
        softglazeApi.social.listLibrary({ profileId: personId, platform: platform || undefined, search: search || undefined, locale }),
        softglazeApi.social.libraryTotals({ days, profileId: personId })
      ]);
      if (mounted.current) { setRows(l.rows || []); setTotals(tt); }
    } catch (e) { if (mounted.current) setError(e.message); }
  }, [person, platform, search, locale, days]);
  useEffect(() => { const h = setTimeout(load, search ? 250 : 0); return () => clearTimeout(h); }, [load, refreshKey, search]);
  useEffect(() => softglazeApi.social.onPostEvent((ev) => { if (ev.type === 'stats' || ev.type === 'edited' || (ev.type === 'target' && ev.status === 'published')) load(); }), [load]);

  async function copyOne(row, mode) {
    const text = copyText(row, mode);
    if (!text) { setToast(t('library.copy.noLink')); return; }
    try { await navigator.clipboard.writeText(text); setToast(t('library.copy.done', { label: row.label })); } catch (_) { setToast(t('library.copy.failed')); }
  }
  async function copyMany(mode) {
    try {
      const r = await softglazeApi.social.libraryLinks({ ids: [...picked], locale });
      const text = mode === 'label' ? r.text : r.items.filter((i) => i.link).map((i) => i.link).join('\n');
      await navigator.clipboard.writeText(text);
      setToast(`${t('library.copy.many', { n: r.items.length - r.skipped })}${r.skipped ? ` ${t('library.copy.skipped', { n: r.skipped })}` : ''}`);
    } catch (e) { setToast(e.message); }
  }
  async function exportCsv() {
    try {
      const r = await softglazeApi.social.libraryLinks({ ids: [...picked], locale });
      const url = URL.createObjectURL(new Blob([`﻿${r.csv}`], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url; a.download = 'softglaze-posts.csv'; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (e) { setToast(e.message); }
  }
  async function refresh(ids) {
    setBusy(true); setError('');
    try {
      const r = await softglazeApi.social.refreshLibrary({ ids, includeX: true });
      setToast(t('library.refreshed', { n: r.updated, u: r.unavailable }));
      await load();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  async function deleteNow() {
    const row = deleting && deleting.row;
    if (!row) return;
    setDeleting({ row, busy: true }); setError('');
    try {
      const r = await softglazeApi.social.deletePublished({ targetId: row.targetId });
      if (r && r.ok) {
        setToast(t('library.remove.done', { platform: PLATFORM_NAMES[row.platform] }));
        setPicked((s) => { const n = new Set(s); n.delete(row.targetId); return n; });
        await load();
      } else setError(t(`library.remove.reasons.${r && r.code}`, { defaultValue: (r && r.message) || t('library.remove.reasons.NO_DELETE') }));
    } catch (e) { setError(e.message); } finally { if (mounted.current) setDeleting(null); }
  }

  const list = rows || [];
  const allOn = list.length > 0 && list.every((r) => picked.has(r.targetId));
  const toggle = (id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const when = (iso) => (iso ? new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : '');
  const setMode = (id, mode) => setOpen((o) => ({ ...o, [id]: o[id] === mode ? null : mode }));

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-border bg-card p-4 sm:p-5 space-y-3" aria-labelledby="lib-totals">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 id="lib-totals" className="text-[15px] font-semibold text-foreground">{td('results.title', { n: days })}</h3>
          <div role="group" aria-label={td('results.period')} className="inline-flex rounded-lg border border-border p-0.5">{[7, 30, 90].map((n) => <button key={n} type="button" aria-pressed={days === n} onClick={() => setDays(n)} className={`min-h-9 px-3 rounded-md text-[13px] font-semibold ${days === n ? 'bg-primary text-white' : 'text-muted-foreground hover:text-foreground'}`}>{td('results.days', { n })}</button>)}</div>
        </div>
        <Totals totals={totals} locale={locale} days={days} t={t} />
      </section>

      <div className="flex flex-wrap items-end gap-3">
        <div className="sm:w-52 w-full"><label className={labelCls} htmlFor="lib-person">{t('library.filters.person')}</label>
          <select id="lib-person" className={fieldCls} value={person} onChange={(e) => setPerson(e.target.value)}><option value="">{t('queue.everyone')}</option>{profiles.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select></div>
        <div className="sm:w-44 w-full"><label className={labelCls} htmlFor="lib-platform">{t('library.filters.platform')}</label>
          <select id="lib-platform" className={fieldCls} value={platform} onChange={(e) => setPlatform(e.target.value)}><option value="">{t('library.filters.allPlatforms')}</option>{Object.keys(PLATFORM_NAMES).map((p) => <option key={p} value={p}>{PLATFORM_NAMES[p]}</option>)}</select></div>
        <div className="flex-1 basis-48"><label className={labelCls} htmlFor="lib-search">{t('library.filters.search')}</label>
          <input id="lib-search" type="search" className={fieldCls} value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('library.filters.searchPlaceholder')} /></div>
        <button type="button" className={secondaryBtn} disabled={busy} onClick={() => refresh(null)}>{busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="w-4 h-4" aria-hidden="true" />}{t('library.refresh')}</button>
      </div>
      <p className={hintCls}>{t('library.refreshHint')}</p>

      <div className="flex flex-wrap items-center gap-2 min-h-10" role="group" aria-label={t('library.bulk.label')}>
        <label className="inline-flex items-center gap-2 text-[13px] text-foreground min-h-10"><input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={allOn} onChange={(e) => setPicked(e.target.checked ? new Set(list.map((r) => r.targetId)) : new Set())} />{t('library.bulk.all')}</label>
        <span className={hintCls} aria-live="polite">{picked.size ? t('library.bulk.selected', { n: picked.size }) : ''}</span>
        <button type="button" className={secondaryBtn} disabled={!picked.size} onClick={() => copyMany('label')}><Copy className="w-4 h-4" aria-hidden="true" />{t('library.bulk.copyLabelled')}</button>
        <button type="button" className={secondaryBtn} disabled={!picked.size} onClick={() => copyMany('link')}><Copy className="w-4 h-4" aria-hidden="true" />{t('library.bulk.copyLinks')}</button>
        <button type="button" className={secondaryBtn} disabled={!picked.size} onClick={exportCsv}><Download className="w-4 h-4" aria-hidden="true" />{t('library.bulk.csv')}</button>
      </div>

      {/* Always in the page (a live region must exist before its text changes) but takes no space while empty. */}
      <p role="status" className={toast ? 'text-[13px] text-foreground [overflow-wrap:anywhere]' : 'sr-only'}>{toast}</p>
      {error && <p role="alert" className="text-[12.5px]" style={dangerStyle}>{error}</p>}

      {rows && rows.length === 0 && (
        <div className="rounded-xl border border-dashed border-border bg-card/60 p-8 text-center">
          <h3 className="text-[15px] font-semibold text-foreground">{t('library.empty.title')}</h3>
          <p className="mt-2 mx-auto max-w-md text-[13px] text-muted-foreground leading-relaxed">{t('library.empty.body')}</p>
        </div>
      )}

      <ul className="space-y-3">
        {list.map((r) => (
          <li key={r.targetId} className="rounded-xl border border-border bg-card p-3 sm:p-4">
            <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_21rem] lg:gap-x-8">
              <div className="flex gap-3 min-w-0">
                <input type="checkbox" className="mt-1 h-4 w-4 shrink-0 accent-[var(--primary)]" checked={picked.has(r.targetId)} onChange={() => toggle(r.targetId)} aria-label={t('library.bulk.pick', { label: r.label })} />
                <Thumb row={r} />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-x-2 text-[12px] text-muted-foreground">
                    <PlatformIcon platform={r.platform} className="w-3.5 h-3.5 shrink-0" /><span className="font-medium text-foreground">{PLATFORM_NAMES[r.platform]}</span>
                    {r.handle && <span className="[overflow-wrap:anywhere]">{r.handle}</span>}
                    {r.person && <span>· {r.person}</span>}
                    <span>· {when(r.publishedAt)}</span>
                    {r.accountGone && <span style={dangerStyle}>· {t('library.accountGone')}</span>}
                  </p>
                  <p className="mt-0.5 text-[14px] font-semibold text-foreground line-clamp-2 [overflow-wrap:anywhere]">{r.title || r.caption || '—'}</p>
                  {r.title && r.caption ? <p className="text-[12.5px] text-muted-foreground line-clamp-2 [overflow-wrap:anywhere]">{r.caption}</p> : null}
                </div>
              </div>
              <div className="min-w-0 space-y-1">
                <Numbers row={r} locale={locale} t={t} />
                {r.stats.at && <p className={hintCls}>{t('library.stats.updated', { when: when(r.stats.at) })}</p>}
              </div>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1 -ms-2.5">
              <button type="button" className={smallBtn} disabled={!r.link} onClick={() => copyOne(r, 'link')}><Copy className="w-3.5 h-3.5" aria-hidden="true" />{t('library.copy.link')}</button>
              <button type="button" className={smallBtn} disabled={!r.link} onClick={() => copyOne(r, 'label')}><Copy className="w-3.5 h-3.5" aria-hidden="true" />{t('library.copy.withLabel')}</button>
              {r.link && <a className={smallBtn} href={r.link} target="_blank" rel="noreferrer"><ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />{t('queue.open')}</a>}
              <button type="button" className={smallBtn} aria-expanded={open[r.targetId] === 'edit'} onClick={() => setMode(r.targetId, 'edit')}><Pencil className="w-3.5 h-3.5" aria-hidden="true" />{t('queue.edit')}</button>
              <button type="button" className={smallBtn} aria-expanded={open[r.targetId] === 'history'} onClick={() => setMode(r.targetId, 'history')}><History className="w-3.5 h-3.5" aria-hidden="true" />{t('library.history.title')}</button>
              <button type="button" className={smallBtn} disabled={busy} onClick={() => refresh([r.targetId])}><RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />{t('library.refreshOne')}</button>
              {r.remove && r.remove.ok
                ? <button type="button" className={`${smallBtn} !text-[var(--destructive)] hover:!bg-[color-mix(in_srgb,var(--destructive)_12%,transparent)]`} onClick={() => setDeleting({ row: r, busy: false })}><Trash2 className="w-3.5 h-3.5" aria-hidden="true" />{t('library.remove.button')}</button>
                : <span className={`${hintCls} ms-2.5`}>{t(`library.remove.reasons.${(r.remove && r.remove.reason) || 'NO_DELETE'}`, { defaultValue: t('library.remove.reasons.NO_DELETE') })}</span>}
            </div>
            {!r.link && <p className={hintCls}>{t('library.copy.noLink')}</p>}
            {open[r.targetId] === 'edit' && <div className="mt-3"><EditPanel row={r} t={t} onClose={() => setMode(r.targetId, 'edit')} onSaved={load} /></div>}
            {open[r.targetId] === 'history' && <div className="mt-3"><HistoryPanel row={r} locale={locale} t={t} /></div>}
          </li>
        ))}
      </ul>
      <LibrarySettings t={t} />
      <ConfirmDialog open={Boolean(deleting)} busy={Boolean(deleting && deleting.busy)}
        title={deleting ? t('library.remove.confirmTitle', { platform: PLATFORM_NAMES[deleting.row.platform] }) : ''}
        description={deleting ? t('library.remove.confirmBody', { platform: PLATFORM_NAMES[deleting.row.platform] }) : ''}
        confirmLabel={t('library.remove.button')} onConfirm={deleteNow} onCancel={() => setDeleting(null)} />
    </div>
  );
}
