import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Paperclip, Share2, Send, X, AlertTriangle, ShieldAlert, Fingerprint, Globe, Layers, Wand2, Link2 } from 'lucide-react';
import Button from '@/components/ui/Button.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { teamCall } from '@/lib/useTeam.js';
import { mentionQueryAt, filterPeople, removeSpans, imageProblem, teamErrorText } from '@/lib/teamUi.mjs';
import { Avatar } from './parts.jsx';

const PICKERS = [
  ['profile', 'shareProfile', Fingerprint], ['proxy', 'shareProxy', Globe], ['group', 'shareGroup', Layers],
  ['macro', 'shareMacro', Wand2], ['startLink', 'shareStartLink', Link2], ['url', 'shareUrl', Link2]
];

function toBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

async function loadItems(type) {
  if (type === 'profile') return (await softglazeApi.profiles.list({})).map((p) => ({ key: p.id, id: p.id, label: p.title, sub: p.group && p.group.name }));
  if (type === 'proxy') { const r = await softglazeApi.proxies.list({}); return (Array.isArray(r) ? r : (r && r.items) || []).map((p) => ({ key: p.id, id: p.id, label: p.name || `${p.host}:${p.port}`, sub: `${p.type} ${p.host}:${p.port}` })); }
  if (type === 'group') return (await softglazeApi.groups.list()).map((g) => ({ key: g.id, id: g.id, label: g.name }));
  if (type === 'macro') return (await softglazeApi.automation.getMacros()).map((m) => ({ key: m.id, id: m.id, label: m.name }));
  if (type === 'startLink') { const g = await softglazeApi.settings.getGlobal(); return ((g && g.startPageLinks) || []).filter((l) => l && l.url).map((l) => ({ key: l.url, url: l.url, label: l.label || l.url, sub: l.url })); }
  return [];
}

function CardPicker({ type, onPick, onClose }) {
  const { t } = useTranslation('team');
  const [items, setItems] = useState(null);
  const [q, setQ] = useState('');
  const [url, setUrl] = useState('');
  useEffect(() => { if (type !== 'url') loadItems(type).then(setItems).catch(() => setItems([])); }, [type]);
  const shown = (items || []).filter((i) => !q || `${i.label} ${i.sub || ''}`.toLowerCase().includes(q.toLowerCase())).slice(0, 80);
  return (
    <div className="absolute bottom-full start-0 z-30 mb-2 w-[min(22rem,calc(100vw-2rem))] rounded-lg border border-border bg-popover p-2 shadow-xl">
      {type === 'url' ? (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (url.trim()) onPick({ type: 'url', url: url.trim(), label: url.trim() }); }}>
          <input autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder={t('composer.urlPlaceholder')} className="min-w-0 flex-1 rounded-md border border-border bg-input-background px-2.5 py-1.5 text-[13px] focus:border-primary focus:outline-none" />
          <Button size="sm" type="submit">{t('composer.add')}</Button>
        </form>
      ) : (
        <>
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('composer.searchItems')} className="mb-2 w-full rounded-md border border-border bg-input-background px-2.5 py-1.5 text-[13px] focus:border-primary focus:outline-none" />
          <ul className="max-h-56 overflow-y-auto">
            {items === null && <li className="px-2 py-2 text-[12.5px] text-muted-foreground">{t('common.loading')}</li>}
            {items && !shown.length && <li className="px-2 py-2 text-[12.5px] text-muted-foreground">{t('composer.noItems')}</li>}
            {shown.map((i) => (
              <li key={i.key}><button type="button" onClick={() => onPick({ type, id: i.id, url: i.url, label: i.label })} className="flex w-full flex-col rounded px-2 py-1.5 text-start hover:bg-secondary"><span className="truncate text-[13px] text-foreground">{i.label}</span>{i.sub ? <span className="truncate text-[11.5px] text-muted-foreground">{i.sub}</span> : null}</button></li>
            ))}
          </ul>
        </>
      )}
      <button type="button" onClick={onClose} className="mt-1 w-full rounded px-2 py-1 text-center text-[12px] text-muted-foreground hover:bg-secondary">{t('common.close')}</button>
    </div>
  );
}

// The message box: @mentions, share cards, pasted images and the secret guard. `target` is
// { conversationId } or { subjectType, subjectId }; `kind` is 'text' | 'announcement' | 'handoff'.
export default function Composer({ target, kind = 'text', people = [], placeholder, disabledReason, onSent, autoFocus = false, extra = null, submitLabel }) {
  const { t } = useTranslation('team');
  const [text, setText] = useState('');
  const [mentions, setMentions] = useState([]);
  const [cards, setCards] = useState([]);
  const [files, setFiles] = useState([]);
  const [picker, setPicker] = useState(null);
  const [menu, setMenu] = useState(false);
  const [caret, setCaret] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [guard, setGuard] = useState(null);
  const [blocked, setBlocked] = useState(null);
  const area = useRef(null);
  const fileInput = useRef(null);
  const q = mentionQueryAt(text, caret);
  const suggestions = useMemo(() => (q ? filterPeople(people, q.query) : []), [q, people]);

  useEffect(() => { if (autoFocus && area.current) area.current.focus(); }, [autoFocus]);
  useEffect(() => { const el = area.current; if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 200)}px`; } }, [text]);

  function pickMention(p) {
    const next = `${text.slice(0, q.start)}@${p.name} ${text.slice(caret)}`;
    setText(next);
    if (!mentions.includes(p.id)) setMentions([...mentions, p.id]);
    const pos = q.start + p.name.length + 2;
    requestAnimationFrame(() => { if (area.current) { area.current.focus(); area.current.setSelectionRange(pos, pos); setCaret(pos); } });
  }

  async function addImage(file) {
    const problem = imageProblem(file);
    if (problem) { setErr(t(`composer.${problem}`)); return; }
    setErr('');
    try {
      const f = await teamCall('attachment-add', { name: file.name || 'screenshot.png', dataBase64: await toBase64(file) });
      setFiles((list) => [...list, f]);
    } catch (e) { setErr(teamErrorText(e, (k, o) => t(k, o))); }
  }

  function onPaste(e) {
    const item = [...(e.clipboardData ? e.clipboardData.items : [])].find((i) => i.kind === 'file' && i.type.startsWith('image/'));
    if (item) { e.preventDefault(); addImage(item.getAsFile()); }
  }

  async function dropFile(uid) {
    setFiles((list) => list.filter((f) => f.uid !== uid));
    teamCall('attachment-discard', { uid }).catch(() => {});
  }

  const subject = target && target.subjectType ? { subjectType: target.subjectType, subjectId: target.subjectId } : null;
  const empty = !text.trim() && !files.length && !cards.length;

  async function submit(opts = {}) {
    if (busy || empty || disabledReason) return;
    setBusy(true); setErr('');
    try {
      const names = mentions.filter((id) => text.includes('@') && people.some((p) => p.id === id && text.includes(`@${p.name}`)));
      if (!opts.skipChecks) {
        const pre = await teamCall('precheck', { body: text, mentions: names, ...(subject || {}) });
        if (pre.findings && pre.findings.length) { setGuard(pre); setBusy(false); return; }
        if (pre.blockedMentions && pre.blockedMentions.length) { setBlocked(pre.blockedMentions); setBusy(false); return; }
      }
      const sent = await teamCall('send', { ...(target || {}), kind, body: text, mentions: names, cards: cards.map((c) => ({ type: c.type, id: c.id, url: c.url })), attachments: files.map((f) => f.uid), ...(extra || {}), ...(opts.mask ? { secrets: 'mask' } : {}) });
      setText(''); setMentions([]); setCards([]); setFiles([]); setGuard(null); setBlocked(null);
      if (onSent) onSent(sent);
    } catch (e) {
      if (e && e.code === 'SECRET_GUARD') setGuard({ kinds: e.kinds || [], findings: [] });
      else setErr(teamErrorText(e, (k, o) => t(k, o)));
    } finally { setBusy(false); }
  }

  const blockedNames = blocked ? blocked.map((id) => (people.find((p) => p.id === id) || {}).name).filter(Boolean).join(', ') : '';

  if (disabledReason) return <p className="rounded-lg border border-dashed border-border px-3 py-2.5 text-[13px] text-muted-foreground">{disabledReason}</p>;

  return (
    <div className="space-y-2">
      {guard && (
        <div role="alert" className="rounded-lg border px-3 py-2.5 text-[13px]" style={{ borderColor: 'color-mix(in srgb, var(--destructive) 40%, transparent)', background: 'color-mix(in srgb, var(--destructive) 8%, transparent)' }}>
          <p className="flex items-center gap-2 font-semibold text-foreground"><ShieldAlert className="h-4 w-4 text-red-400" aria-hidden="true" />{t('secret.title')}</p>
          <p className="mt-1 text-muted-foreground">{t('secret.body')}</p>
          <p className="mt-1 text-foreground">{(guard.kinds || []).map((k) => t(`secret.kinds.${k}`, { defaultValue: k })).join(', ')}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" onClick={() => { if (guard.masked != null) { setText(guard.masked); setGuard(null); } else submit({ mask: true, skipChecks: true }); }}>{t('secret.mask')}</Button>
            {guard.findings && guard.findings.length > 0 && <Button size="sm" variant="secondary" onClick={() => { setText(removeSpans(text, guard.findings)); setGuard(null); }}>{t('secret.remove')}</Button>}
            <Button size="sm" variant="ghost" onClick={() => setGuard(null)}>{t('secret.edit')}</Button>
          </div>
        </div>
      )}
      {blocked && !guard && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-border bg-secondary/60 px-3 py-2 text-[12.5px]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--warning)' }} aria-hidden="true" />
          <div className="min-w-0 flex-1"><p className="text-foreground">{t('composer.mentionBlocked', { names: blockedNames })}</p>
            <div className="mt-2 flex gap-2"><Button size="sm" onClick={() => submit({ skipChecks: true })}>{t('composer.sendAnyway')}</Button><Button size="sm" variant="ghost" onClick={() => setBlocked(null)}>{t('common.cancel')}</Button></div></div>
        </div>
      )}
      {(cards.length > 0 || files.length > 0) && (
        <div className="flex flex-wrap gap-2">
          {cards.map((c, i) => (
            <span key={i} className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-secondary px-2.5 py-1 text-[12px] text-foreground"><span className="truncate">{t(`card.${c.type}`)}: {c.label || c.url || c.id}</span>
              <button type="button" aria-label={t('composer.removeCard')} title={t('composer.removeCard')} onClick={() => setCards(cards.filter((_, j) => j !== i))}><X className="h-3 w-3" /></button></span>
          ))}
          {files.map((f) => (
            <span key={f.uid} className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-secondary px-2.5 py-1 text-[12px] text-foreground"><Paperclip className="h-3 w-3" aria-hidden="true" /><span className="truncate">{f.name}</span>
              <button type="button" aria-label={t('composer.removeCard')} title={t('composer.removeCard')} onClick={() => dropFile(f.uid)}><X className="h-3 w-3" /></button></span>
          ))}
        </div>
      )}
      <div className="relative rounded-lg border border-border bg-input-background focus-within:border-primary">
        {suggestions.length > 0 && (
          <ul role="listbox" className="absolute bottom-full start-0 z-30 mb-1 w-64 overflow-hidden rounded-lg border border-border bg-popover shadow-xl">
            {suggestions.map((p) => (
              <li key={p.id} role="option" aria-selected="false"><button type="button" onMouseDown={(e) => { e.preventDefault(); pickMention(p); }} className="flex w-full items-center gap-2 px-2.5 py-1.5 text-start hover:bg-secondary"><Avatar person={p} size={22} /><span className="truncate text-[13px]">{p.name}</span><span className="ms-auto text-[10.5px] uppercase text-muted-foreground">{t(`roles.${p.role}`, { defaultValue: p.role })}</span></button></li>
            ))}
          </ul>
        )}
        <textarea
          ref={area} rows={2} value={text} aria-label={placeholder || t('composer.placeholder')} placeholder={placeholder || t('composer.placeholder')}
          onChange={(e) => { setText(e.target.value); setCaret(e.target.selectionStart); if (guard) setGuard(null); if (blocked) setBlocked(null); }}
          onSelect={(e) => setCaret(e.target.selectionStart)} onPaste={onPaste}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (suggestions.length) pickMention(suggestions[0]); else submit(); } }}
          className="block max-h-[200px] min-h-[3.25rem] w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-[13.5px] text-foreground placeholder:text-muted-foreground focus:outline-none"
        />
        <div className="flex flex-wrap items-center gap-1 px-2 pb-2">
          <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/gif,image/webp" className="hidden" onChange={(e) => { const f = e.target.files && e.target.files[0]; if (f) addImage(f); e.target.value = ''; }} />
          <button type="button" onClick={() => fileInput.current && fileInput.current.click()} title={t('composer.attach')} aria-label={t('composer.attach')} className="rounded-md p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground"><Paperclip className="h-4 w-4" /></button>
          <div className="relative">
            <button type="button" onClick={() => { setMenu(!menu); setPicker(null); }} title={t('composer.share')} aria-label={t('composer.share')} aria-expanded={menu} className="inline-flex items-center gap-1 rounded-md p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground"><Share2 className="h-4 w-4" /><span className="hidden text-[12px] sm:inline">{t('composer.share')}</span></button>
            {menu && !picker && (
              <ul className="absolute bottom-full start-0 z-30 mb-2 w-52 overflow-hidden rounded-lg border border-border bg-popover py-1 shadow-xl">
                {PICKERS.map(([type, key, Icon]) => <li key={type}><button type="button" onClick={() => setPicker(type)} className="flex w-full items-center gap-2 px-3 py-1.5 text-start text-[13px] hover:bg-secondary"><Icon className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />{t(`composer.${key}`)}</button></li>)}
              </ul>
            )}
            {picker && <CardPicker type={picker} onClose={() => { setPicker(null); setMenu(false); }} onPick={(c) => { setCards([...cards, c]); setPicker(null); setMenu(false); }} />}
          </div>
          <span className="ms-auto hidden text-[11px] text-muted-foreground md:inline">{t('composer.hint')}</span>
          <Button size="sm" onClick={() => submit()} isLoading={busy} disabled={empty} title={empty ? t('composer.placeholder') : undefined}><Send className="h-3.5 w-3.5 rtl:-scale-x-100" />{submitLabel || t('common.send')}</Button>
        </div>
      </div>
      {err ? <p role="alert" className="text-[12.5px] text-red-400">{err}</p> : null}
    </div>
  );
}
