import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils.js';

const MAX_H = 280; // px: the list scrolls past this

// A compact searchable drop-down for long lists (countries, providers, profiles). Type to filter, Arrow keys, Home,
// End, Enter and Escape work; the list opens below the field, or above when there is no room below, is never wider
// than the screen, and is drawn in a portal so no panel can clip it. Follows the document direction (RTL) and the
// theme tokens. `options`: [{ value, label, disabled?, hint? }]. Single choice; '' means "nothing chosen".
export function filterOptions(options, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return options;
  const starts = []; const contains = [];
  for (const o of options) {
    const hay = `${o.label} ${o.value} ${o.hint || ''}`.toLowerCase();
    if (String(o.label).toLowerCase().startsWith(q)) starts.push(o);
    else if (hay.includes(q)) contains.push(o);
  }
  return [...starts, ...contains];
}

export default function Combobox({ value, onChange, options, placeholder, label, disabled = false, className, id }) {
  const { t } = useTranslation('tools');
  const autoId = useId();
  const baseId = id || autoId;
  const btnRef = useRef(null);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState(null);
  const [host, setHost] = useState(null); // where the list is drawn: the open Radix dialog (so its outside-click rule keeps it open), else the page
  const shown = useMemo(() => filterOptions(options, query), [options, query]);
  const current = options.find((o) => String(o.value) === String(value));

  const place = useCallback(() => {
    const el = btnRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 8;
    const above = r.top - 8;
    const up = below < Math.min(MAX_H, 180) && above > below;
    const width = Math.max(r.width, 220);
    const rtl = getComputedStyle(el).direction === 'rtl';
    let left = rtl ? r.right - width : r.left;
    left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
    // Inside a transformed dialog, fixed coordinates are relative to that dialog, not the window.
    const dlg = el.closest('[role=dialog][data-state]');
    const moved = dlg && getComputedStyle(dlg).transform !== 'none' ? dlg.getBoundingClientRect() : null;
    const ox = moved ? moved.left : 0; const oy = moved ? moved.top : 0; const ob = moved ? moved.bottom : window.innerHeight;
    setHost(dlg || null);
    setPos({ left: left - ox, width: Math.min(width, window.innerWidth - 16), up, top: up ? undefined : r.bottom + 4 - oy, bottom: up ? ob - r.top + 4 : undefined, maxH: Math.min(MAX_H, Math.max(120, up ? above : below)) });
  }, []);

  useLayoutEffect(() => { if (open) place(); }, [open, place, shown.length]);
  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => { if (!btnRef.current?.contains(e.target) && !listRef.current?.contains(e.target)) setOpen(false); };
    const onMove = () => place();
    // Escape closes the list only (the window sees the key before a dialog's own Escape handler does).
    const onEsc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); btnRef.current?.focus(); } };
    window.addEventListener('keydown', onEsc, true);
    document.addEventListener('mousedown', onDoc);
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => { window.removeEventListener('keydown', onEsc, true); document.removeEventListener('mousedown', onDoc); window.removeEventListener('resize', onMove); window.removeEventListener('scroll', onMove, true); };
  }, [open, place]);
  useEffect(() => { if (open) { setQuery(''); const i = options.findIndex((o) => String(o.value) === String(value)); setActive(Math.max(0, i)); setTimeout(() => inputRef.current?.focus(), 0); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setActive(0); }, [query]);
  useEffect(() => { if (open && listRef.current) listRef.current.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' }); }, [active, open, shown]);

  const choose = (o) => { if (!o || o.disabled) return; onChange(String(o.value)); setOpen(false); btnRef.current?.focus(); };
  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(shown.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
    else if (e.key === 'Home') { e.preventDefault(); setActive(0); }
    else if (e.key === 'End') { e.preventDefault(); setActive(Math.max(0, shown.length - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(shown[active]); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); btnRef.current?.focus(); }
    else if (e.key === 'Tab') setOpen(false);
  };

  return (
    <>
      <button
        ref={btnRef}
        id={baseId}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${baseId}-list`}
        aria-label={label}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setOpen(true); } }}
        className={cn('flex h-9 w-full items-center justify-between gap-2 rounded-md border border-border bg-input-background ps-2.5 pe-3 text-start text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50', className)}
      >
        <span className={cn('min-w-0 flex-1 truncate', !current && 'text-muted-foreground')}>{current ? current.label : placeholder}</span>
        <ChevronDown className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-180')} aria-hidden="true" />
      </button>
      {open && pos && createPortal(
        <div
          ref={listRef}
          style={{ position: 'fixed', left: pos.left, width: pos.width, top: pos.top, bottom: pos.bottom, zIndex: 80 }}
          className="overflow-hidden rounded-lg border border-border-strong bg-popover text-popover-foreground shadow-2xl shadow-black/40"
        >
          <div className="flex items-center gap-2 border-b border-border px-2.5">
            <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onKey}
              role="searchbox"
              aria-controls={`${baseId}-list`}
              aria-activedescendant={shown[active] ? `${baseId}-opt-${active}` : undefined}
              aria-label={t('common.search')}
              placeholder={t('common.search')}
              spellCheck={false}
              className="h-9 w-full bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
            />
          </div>
          <ul id={`${baseId}-list`} role="listbox" aria-label={label} style={{ maxHeight: pos.maxH - 38 }} className="overflow-y-auto py-1">
            {shown.length === 0 && <li className="px-3 py-2 text-xs text-muted-foreground">{t('common.noMatches')}</li>}
            {shown.map((o, i) => (
              <li
                key={o.value}
                id={`${baseId}-opt-${i}`}
                role="option"
                aria-selected={String(o.value) === String(value)}
                aria-disabled={o.disabled || undefined}
                data-active={i === active}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(o)}
                className={cn('flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm', i === active && 'bg-secondary', o.disabled && 'cursor-not-allowed opacity-50')}
              >
                <span className="min-w-0 flex-1 truncate">{o.label}</span>
                {String(o.value) === String(value) && <Check className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />}
              </li>
            ))}
          </ul>
        </div>,
        host || document.body
      )}
    </>
  );
}
