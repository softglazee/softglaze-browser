import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Search, Loader2, Layers, Rows3, LayoutGrid } from 'lucide-react';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { textOnColor } from '@/lib/profileTags.mjs';

// The profile switcher window (#/switcher): running profiles, searchable, Enter brings one to the front.
// It is its own small window, so it works while the main window is hidden or minimised.
function matches(row, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [row.name, row.group, row.country, row.proxy, ...(row.tags || []).map((t) => t.name)].join(' ').toLowerCase();
  return words.every((w) => hay.includes(w));
}

export default function SwitcherApp() {
  const { t } = useTranslation('profiles');
  const [rows, setRows] = useState([]);
  const [settings, setSettings] = useState(null);
  const [locked, setLocked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [sel, setSel] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const inputRef = useRef(null);
  const listRef = useRef(null);

  const load = useCallback(async () => {
    try {
      const res = await softglazeApi.switcher.list();
      setRows(res.rows || []); setLocked(Boolean(res.locked)); setSettings(res.settings || null);
    } catch (e) { setRows([]); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => {
    load();
    return softglazeApi.switcher.onShown(() => { setQuery(''); setSel(0); setMessage(''); load(); setTimeout(() => inputRef.current && inputRef.current.focus(), 30); });
  }, [load]);

  const shown = useMemo(() => rows.filter((r) => matches(r, query)), [rows, query]);
  useEffect(() => { if (sel >= shown.length) setSel(Math.max(0, shown.length - 1)); }, [shown.length, sel]);
  useEffect(() => {
    const el = listRef.current && listRef.current.children[sel];
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
  }, [sel, shown.length]);

  const pick = async (row) => {
    if (!row || busy) return;
    setBusy(true); setMessage('');
    try { await softglazeApi.switcher.focus(row.id); }
    catch (e) { setMessage((e && e.message) || t('switcher.focusFailed')); setBusy(false); load(); }
  };

  const arrange = async (mode) => {
    setBusy(true); setMessage('');
    try {
      const res = await softglazeApi.switcher.arrange(mode);
      setMessage(res.unsupported > 0 ? t('switcher.arrangeSome', { count: res.unsupported }) : t('switcher.arrangeDone', { count: res.arranged }));
    } catch (e) { setMessage((e && e.message) || ''); }
    finally { setBusy(false); }
  };

  const toggleOnlyActive = async (v) => {
    setSettings((s) => ({ ...(s || {}), onlyActive: v }));
    try { await softglazeApi.switcher.configure({ onlyActive: v }); } catch (e) { /* the box shows the saved value on the next open */ }
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); softglazeApi.switcher.hide(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setSel((i) => Math.min(shown.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((i) => Math.max(0, i - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(shown[sel]); }
  };

  return (
    <div className="h-screen flex flex-col bg-card text-foreground border border-border" onKeyDown={onKeyDown} role="dialog" aria-label={t('switcher.title')}>
      <div className="flex items-center gap-2 px-3 py-3 border-b border-border">
        <Search className="w-4 h-4 text-muted shrink-0" aria-hidden="true" />
        <input
          ref={inputRef}
          autoFocus
          value={query}
          onChange={(e) => { setQuery(e.target.value); setSel(0); }}
          placeholder={t('switcher.searchPlaceholder')}
          aria-label={t('switcher.searchPlaceholder')}
          className="flex-1 bg-transparent outline-none text-sm"
        />
        <span className="text-[11px] text-muted tabular-nums">{t('switcher.count', { count: rows.length })}</span>
      </div>
      <ul ref={listRef} role="listbox" aria-label={t('switcher.title')} className="flex-1 overflow-y-auto py-1">
        {loading ? (
          <li className="py-10 grid place-items-center"><Loader2 className="w-4 h-4 animate-spin text-muted" /></li>
        ) : shown.length === 0 ? (
          <li className="px-4 py-10 text-center text-sm text-muted">{locked ? t('switcher.locked') : rows.length ? t('switcher.emptySearch') : t('switcher.empty')}</li>
        ) : shown.map((r, i) => (
          <li key={r.id} role="option" aria-selected={i === sel} onMouseMove={() => setSel(i)} onClick={() => pick(r)} className={`px-3 py-2 cursor-pointer flex items-center gap-2 ${i === sel ? 'bg-primary/15' : ''}`}>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                <span className="truncate text-sm font-medium" title={r.name}>{r.name}</span>
                {r.engine === 'firefox' && <span className="shrink-0 text-[10px] rounded px-1 py-0.5 bg-orange-500/15 text-orange-400">Firefox</span>}
              </span>
              <span className="flex items-center gap-1.5 mt-0.5 min-w-0">
                {r.group && <span className="text-[11px] text-muted truncate max-w-[130px]" title={r.group}>{r.group}</span>}
                {(r.tags || []).slice(0, 3).map((tag) => (
                  <span key={tag.name} className="max-w-[80px] truncate rounded-full px-1.5 py-px text-[10px] font-semibold" style={{ background: tag.color, color: textOnColor(tag.color) }}>{tag.name}</span>
                ))}
                {(r.tags || []).length > 3 && <span className="text-[10px] text-muted">+{r.tags.length - 3}</span>}
              </span>
            </span>
            {(r.country || r.proxy) && <span className="shrink-0 text-[11px] text-muted font-mono" title={r.proxy}>{r.country || r.proxy}</span>}
          </li>
        ))}
      </ul>
      <div className="border-t border-border px-3 py-2 space-y-2">
        {message && <p role="status" className="text-[11px] text-muted">{message}</p>}
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-muted shrink-0">{t('switcher.arrange')}</span>
          {[['stack', t('switcher.stack'), Layers], ['cascade', t('switcher.cascade'), Rows3], ['tile', t('switcher.tile'), LayoutGrid]].map(([mode, label, Icon]) => (
            <button key={mode} type="button" disabled={busy || rows.length === 0} onClick={() => arrange(mode)} className="h-7 px-2 rounded-md border border-border text-[11.5px] inline-flex items-center gap-1 text-muted hover:text-foreground hover:bg-secondary disabled:opacity-40">
              <Icon className="w-3 h-3" aria-hidden="true" />{label}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-[11.5px] text-muted cursor-pointer">
          <input type="checkbox" className="accent-[#6366f1]" checked={Boolean(settings && settings.onlyActive)} onChange={(e) => toggleOnlyActive(e.target.checked)} />
          {t('switcher.onlyActive')}
        </label>
      </div>
    </div>
  );
}
