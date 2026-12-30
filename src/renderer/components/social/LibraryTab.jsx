import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Film, FolderPlus, Search, Trash2 } from 'lucide-react';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/Dialog.jsx';
import ConfirmDialog from '@/components/tools/ConfirmDialog.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { libraryFilter } from '@/lib/socialDash.mjs';
import { dangerStyle, fieldCls, hintCls, labelCls, primaryBtn, secondaryBtn } from './ui.js';

const PAGE = 24;
const FILTERS = ['all', 'unused', 'used', 'check'];
const TONE = { mine: 'var(--success)', ok: 'var(--success)', ask: 'var(--warning)' };
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`;

// The first frame, loaded only when the card comes near the screen (a folder can hold hundreds of videos).
function Frame({ file }) {
  const box = useRef(null);
  const [url, setUrl] = useState('');
  const [sec, setSec] = useState(0);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    let live = true;
    const io = new IntersectionObserver((e) => {
      if (!e.some((x) => x.isIntersecting)) return;
      io.disconnect();
      softglazeApi.social.mediaUrl({ path: file }).then((r) => { if (live && r && r.url) setUrl(r.url); }).catch(() => {});
    }, { rootMargin: '300px' });
    io.observe(box.current);
    return () => { live = false; io.disconnect(); };
  }, [file]);
  return (
    <span ref={box} className="relative block aspect-[4/5] bg-secondary overflow-hidden" aria-hidden="true">
      {url && !bad ? <video src={`${url}#t=0.1`} muted playsInline preload="metadata" className="h-full w-full object-cover" onLoadedMetadata={(e) => setSec(e.currentTarget.duration || 0)} onError={() => setBad(true)} /> : <Film className="absolute inset-0 m-auto w-6 h-6 text-muted-foreground" />}
      {sec > 0 && Number.isFinite(sec) && <span className="absolute top-2 end-2 rounded-md bg-black/75 px-1.5 py-0.5 text-[12px] font-semibold text-white tabular-nums">{clock(sec)}</span>}
    </span>
  );
}

function Radio({ name, value, checked, onChange, label, hint }) {
  return <label className="flex items-start gap-3 py-2 cursor-pointer"><input type="radio" name={name} className="mt-1 h-4 w-4 shrink-0 accent-[var(--primary)]" checked={checked} onChange={() => onChange(value)} /><span className="text-[13.5px] font-semibold text-foreground">{label}{hint && <span className={`block font-normal ${hintCls}`}>{hint}</span>}</span></label>;
}

function RightsDialog({ video, thenUse, onClose, onSaved, t }) {
  const [r, setR] = useState(video.rights);
  const [note, setNote] = useState(video.note || '');
  const [err, setErr] = useState('');
  async function save() { try { await softglazeApi.social.setMediaRights({ path: video.path, rights: r, note: r === 'ok' ? note : '' }); onSaved(r); } catch (e) { setErr(e.message); } }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent title={t('lib.ask')} className="max-w-md">
        <DialogHeader><DialogTitle>{t('lib.ask')}</DialogTitle><DialogDescription>{video.name}</DialogDescription></DialogHeader>
        <DialogBody>
          {['mine', 'ok', 'ask'].map((k) => <Radio key={k} name="rights" value={k} checked={r === k} onChange={setR} label={t(`lib.${k}Opt`)} hint={t(`lib.${k}Hint`)} />)}
          {r === 'ok' && <div className="mt-2"><label className={labelCls} htmlFor="lib-note">{t('lib.note')}</label><input id="lib-note" className={fieldCls} maxLength={300} value={note} placeholder={t('lib.notePh')} onChange={(e) => setNote(e.target.value)} /></div>}
          {err && <p role="alert" className="mt-2 text-[12.5px]" style={dangerStyle}>{err}</p>}
        </DialogBody>
        <DialogFooter><button type="button" className={secondaryBtn} onClick={onClose}>{t('people.cancel')}</button><button type="button" className={primaryBtn} onClick={save}>{thenUse && r !== 'ask' ? t('lib.use') : t('people.save')}</button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PersonSelect({ id, people, owner, value, onChange, t }) {
  return <select id={id} aria-label={t('lib.person')} className={fieldCls} value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}>{owner && <option value="">{t('lib.ownerOnly')}</option>}{people.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select>;
}

function AddDialog({ people, owner, onClose, onAdded, t }) {
  const [who, setWho] = useState(people.length === 1 || !owner ? (people[0] ? people[0].id : null) : null);
  const [rights, setRights] = useState('mine');
  const [err, setErr] = useState('');
  async function pick() { setErr(''); try { const r = await softglazeApi.social.addMediaFolder({ profileId: who, rights }); if (!r.canceled) onAdded(); } catch (e) { setErr(e.message); } }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent title={t('lib.add')} className="max-w-md">
        <DialogHeader><DialogTitle>{t('lib.add')}</DialogTitle></DialogHeader>
        <DialogBody className="space-y-4">
          {(people.length > 1 || (owner && people.length > 0)) && <div><label className={labelCls} htmlFor="lib-who">{t('lib.person')}</label><PersonSelect id="lib-who" people={people} owner={owner} value={who} onChange={setWho} t={t} /></div>}
          <fieldset><legend className={labelCls}>{t('lib.whose')}</legend><Radio name="fr" value="mine" checked={rights === 'mine'} onChange={setRights} label={t('lib.whoseMine')} /><Radio name="fr" value="ask" checked={rights === 'ask'} onChange={setRights} label={t('lib.whoseAsk')} /></fieldset>
          {err && <p role="alert" className="text-[12.5px]" style={dangerStyle}>{err}</p>}
        </DialogBody>
        <DialogFooter><button type="button" className={secondaryBtn} onClick={onClose}>{t('people.cancel')}</button><button type="button" className={primaryBtn} onClick={pick}>{t('lib.pick')}</button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Videos from the folders this person added. Read again when the page opens and when the window comes back to the front, so files
// saved by any other program show up by themselves. onUse(video) starts a new post with it.
export default function LibraryTab({ people, owner, canPost, onUse }) {
  const { t, i18n } = useTranslation('socialDash');
  const [data, setData] = useState(null);
  const [filter, setFilter] = useState('all');
  const [person, setPerson] = useState('');
  const [q, setQ] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [asking, setAsking] = useState(null); // { video, use }
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState(null);
  const [error, setError] = useState('');
  const live = useRef(true);
  const reading = useRef(false);
  const load = useCallback(async () => {
    if (reading.current) return;
    reading.current = true;
    try { const r = await softglazeApi.social.listMedia(); if (live.current) { setData(r); setError(''); } } catch (e) { if (live.current) setError(e.message); } finally { reading.current = false; }
  }, []);
  useEffect(() => { live.current = true; load(); window.addEventListener('focus', load); return () => { live.current = false; window.removeEventListener('focus', load); }; }, [load]);
  useEffect(() => { setShown(PAGE); }, [filter, person, q]);
  const list = useMemo(() => libraryFilter(data ? data.videos : [], { filter, person, q }), [data, filter, person, q]);
  const nameOf = useMemo(() => new Map(people.map((p) => [p.id, p.title])), [people]);
  const folderOf = useMemo(() => new Map((data ? data.folders : []).map((f) => [f.id, f.path.split(/[\\/]/).filter(Boolean).pop() || f.path])), [data]);
  const change = (id, patch) => softglazeApi.social.updateMediaFolder({ id, patch }).then(load).catch((e) => setError(e.message));
  const use = (v) => (v.rights === 'ask' ? setAsking({ video: v, use: true }) : onUse(v));
  const several = people.length > 1;
  if (!data) return error ? <p role="alert" className="text-[13px]" style={dangerStyle}>{error}</p> : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1 basis-64"><h2 className="text-[19px] font-semibold text-foreground">{t('lib.title')}</h2><p className="text-[13.5px] text-muted-foreground">{t('lib.intro')}</p></div>
        {canPost && <button type="button" className={data.folders.length ? secondaryBtn : primaryBtn} onClick={() => setAdding(true)}><FolderPlus className="w-4 h-4" aria-hidden="true" />{t('lib.add')}</button>}
      </div>
      {error && <p role="alert" className="text-[13px]" style={dangerStyle}>{error}</p>}
      {data.videos.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label={t('lib.title')} className="flex flex-wrap rounded-lg border border-border p-0.5 bg-card me-auto">{FILTERS.map((f) => <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)} className={`min-h-9 px-3 rounded-md text-[13px] font-semibold ${filter === f ? 'bg-primary text-white' : 'text-muted-foreground hover:text-foreground'}`}>{t(`lib.${f}`)}</button>)}</div>
          {several && <select aria-label={t('lib.person')} className={`${fieldCls} flex-1 basis-40 sm:flex-none sm:w-52`} value={person} onChange={(e) => setPerson(e.target.value)}><option value="">{t('compose.everyone')}</option>{people.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select>}
          <label className="relative block flex-1 basis-44 sm:flex-none sm:w-60"><span className="sr-only">{t('lib.search')}</span><Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" aria-hidden="true" /><input type="search" className={`${fieldCls} ps-9`} placeholder={t('lib.search')} value={q} onChange={(e) => setQ(e.target.value)} /></label>
        </div>
      )}
      {list.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-card/60 p-8 text-center"><h3 className="text-[15px] font-semibold text-foreground">{t('lib.empty')}</h3>{data.videos.length === 0 && <p className="mt-2 mx-auto max-w-md text-[13px] text-muted-foreground leading-relaxed">{t('lib.emptyBody')}</p>}</div>
      ) : (
        <ul className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(min(100%,11rem),1fr))]">
          {list.slice(0, shown).map((v) => (
            <li key={v.path} className="min-w-0 rounded-xl border border-border bg-card overflow-hidden flex flex-col">
              <Frame file={v.path} />
              <div className="p-3 flex-1 flex flex-col items-start gap-1.5">
                <h3 className="w-full truncate text-[13.5px] font-semibold text-foreground" title={v.path} dir="auto">{v.name}</h3>
                <p className="w-full truncate text-[12px] text-muted-foreground">{[several ? nameOf.get(v.profileId) || t('lib.ownerOnly') : null, folderOf.get(v.folderId)].filter(Boolean).join(' · ')}</p>
                <button type="button" disabled={!canPost} onClick={() => setAsking({ video: v, use: false })} title={v.note || undefined} className="max-w-full inline-flex items-center gap-1.5 min-h-8 rounded-md px-2 text-[12px] font-semibold text-foreground hover:brightness-110" style={{ background: `color-mix(in srgb, ${TONE[v.rights]} 13%, transparent)` }}><span className="h-2 w-2 rounded-full shrink-0" style={{ background: TONE[v.rights] }} aria-hidden="true" /><span className="truncate">{t(`lib.${v.rights}`)}</span></button>
                <button type="button" disabled={!canPost} className={`${v.used ? secondaryBtn : primaryBtn} w-full mt-auto`} aria-label={`${v.used ? t('lib.again') : t('lib.use')}: ${v.name}`} onClick={() => use(v)}>{v.used ? t('lib.again') : t('lib.use')}</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {list.length > shown && <button type="button" className={`${secondaryBtn} w-full`} onClick={() => setShown((n) => n + PAGE)}>{t('lib.more')}</button>}
      {data.more && <p className={hintCls}>{t('lib.limit', { n: new Intl.NumberFormat(i18n.language).format(data.max) })}</p>}

      {data.folders.length > 0 && (
        <section className="rounded-xl border border-border bg-card" aria-labelledby="lib-folders">
          <h3 id="lib-folders" className="px-4 py-3.5 border-b border-border text-[15px] font-semibold text-foreground">{t('lib.folders')}</h3>
          <ul className="divide-y divide-border">
            {data.folders.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1 basis-60"><p className="text-[13.5px] font-semibold text-foreground [overflow-wrap:anywhere]">{f.path}</p><p className="text-[12.5px] text-muted-foreground" style={f.missing ? dangerStyle : undefined}>{f.missing ? t('lib.missing') : t('lib.videos', { n: f.videos })}</p></div>
                {canPost && <><div className="w-full sm:w-44"><PersonSelect people={people} owner={owner} value={f.profileId} onChange={(profileId) => change(f.id, { profileId })} t={t} /></div>
                  <select aria-label={t('lib.whose')} className={`${fieldCls} sm:w-64`} value={f.rights} onChange={(e) => change(f.id, { rights: e.target.value })}><option value="mine">{t('lib.whoseMine')}</option><option value="ask">{t('lib.whoseAsk')}</option></select>
                  <button type="button" className={secondaryBtn} aria-label={`${t('lib.remove')}: ${f.path}`} title={t('lib.remove')} onClick={() => setRemoving(f)}><Trash2 className="w-4 h-4" aria-hidden="true" /></button></>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {asking && <RightsDialog video={asking.video} thenUse={asking.use} t={t} onClose={() => setAsking(null)} onSaved={(r) => { const { video, use: go } = asking; setAsking(null); if (go && r !== 'ask') onUse(video); else load(); }} />}
      {adding && <AddDialog people={people} owner={owner} t={t} onClose={() => setAdding(false)} onAdded={() => { setAdding(false); load(); }} />}
      <ConfirmDialog open={Boolean(removing)} title={t('lib.remove')} description={removing ? `${removing.path}. ${t('lib.removeHint')}` : ''} confirmLabel={t('lib.remove')} onCancel={() => setRemoving(null)} onConfirm={() => { const f = removing; setRemoving(null); softglazeApi.social.removeMediaFolder({ id: f.id }).then(load).catch((e) => setError(e.message)); }} />
    </div>
  );
}
