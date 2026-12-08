import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ShieldCheck, Copy, Check } from 'lucide-react';
import { useState } from 'react';
import PageHeader from '@/components/PageHeader.jsx';
import { cn } from '@/lib/utils.js';

// The frame every Tools page shares: a way back to the hub, the page header, and one line that says where the
// data stays. The width is capped so long lines never run edge to edge on a wide window.
export default function ToolFrame({ title, description, privacy, actions, children }) {
  const { t } = useTranslation('tools');
  return (
    <div className="mx-auto w-full max-w-6xl">
      <Link
        to="/tools"
        className="mb-4 inline-flex items-center gap-1.5 rounded text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        <ArrowLeft className="h-3.5 w-3.5 rtl:rotate-180" aria-hidden="true" />
        {t('frame.back')}
      </Link>
      <PageHeader eyebrow={t('frame.eyebrow')} title={title} description={description} actions={actions} className="!mb-5" />
      <p className="mb-6 flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
        <span>{privacy || t('frame.privacy')}</span>
      </p>
      {children}
    </div>
  );
}

// A titled block inside a tool page: same radius, border and padding as the rest of the app's cards.
export function Panel({ title, hint, action, children, className, bodyClassName }) {
  return (
    <section className={cn('rounded-xl border border-border bg-card shadow-lg shadow-black/5', className)}>
      {(title || action) && (
        <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-card-foreground">{title}</h2>
            {hint && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{hint}</p>}
          </div>
          {action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
        </header>
      )}
      <div className={cn('p-5', bodyClassName)}>{children}</div>
    </section>
  );
}

export const fieldCls = 'h-9 w-full rounded-md border border-border bg-input-background px-2.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50';
export const areaCls = 'w-full resize-y rounded-md border border-border bg-input-background px-3 py-2.5 font-mono text-[12.5px] leading-relaxed text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary';

export function Field({ label, hint, children, className }) {
  return (
    <label className={cn('block min-w-0', className)}>
      <span className="mb-1.5 block text-xs font-medium text-foreground">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">{hint}</span>}
    </label>
  );
}

export function Check2({ checked, onChange, children, disabled }) {
  return (
    <label className={cn('inline-flex cursor-pointer items-start gap-2 text-xs text-foreground', disabled && 'cursor-not-allowed opacity-50')}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--primary)]" />
      <span className="leading-snug">{children}</span>
    </label>
  );
}

// Copy to clipboard with a short "Copied" state. Falls back to a hidden textarea when the async API is refused.
export function useCopy() {
  const [done, setDone] = useState(false);
  const copy = async (text) => {
    try { await navigator.clipboard.writeText(text); }
    catch (e) {
      const el = document.createElement('textarea');
      el.value = text; el.style.position = 'fixed'; el.style.opacity = '0';
      document.body.appendChild(el); el.select();
      try { document.execCommand('copy'); } catch (err) { /* nothing more to try */ }
      document.body.removeChild(el);
    }
    setDone(true);
    setTimeout(() => setDone(false), 1600);
  };
  return [done, copy];
}

export function CopyButton({ text, disabled, size = 'sm', variant = 'secondary' }) {
  const { t } = useTranslation('tools');
  const [done, copy] = useCopy();
  const base = 'inline-flex items-center justify-center gap-1.5 rounded font-medium text-xs px-3 py-1.5 transition disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary';
  return (
    <button type="button" disabled={disabled} onClick={() => copy(text)} className={cn(base, 'border border-border bg-secondary text-secondary-foreground hover:bg-elevated')} aria-live="polite">
      {done ? <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
      {done ? t('common.copied') : t('common.copy')}
    </button>
  );
}

// Saves text as a file with the browser's download (no server involved).
export function downloadText(name, text, mime = 'text/plain') {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

// Reads a chosen text file in the window (nothing leaves the computer). Resolves the text, rejects when too large.
export function readTextFile(file, maxBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    if (!file) { resolve(''); return; }
    if (file.size > maxBytes) { reject(new Error('too_large')); return; }
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(new Error('read_failed'));
    r.readAsText(file);
  });
}

export function Chip({ tone = 'neutral', children }) {
  const tones = {
    neutral: 'border-border bg-secondary text-muted-foreground',
    ok: 'border-success/30 bg-success/10 text-success',
    warn: 'border-warning/30 bg-warning/10 text-warning',
    bad: 'border-destructive/30 bg-destructive/10 text-destructive'
  };
  return <span className={cn('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium tabular-nums', tones[tone])}>{children}</span>;
}
