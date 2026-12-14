import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Loader2, Pencil, Trash2, X } from 'lucide-react';
import Button from '@/components/ui/Button.jsx';
import { useDialog } from '@/lib/useDialog.js';
import { softglazeApi } from '@/lib/softglazeApi.js';

// Tag manager: every tag on the profiles this member can see, with its count and colour. Rename and
// delete change the profiles the member may edit (main skips the rest); the colour is shared.
export default function TagManagerModal({ canEdit = true, onClose, onChanged }) {
  const { t } = useTranslation('profiles');
  const { dialogRef } = useDialog({ onClose });
  const [tags, setTags] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState(null); // lower-cased name being renamed
  const [draft, setDraft] = useState('');
  const [confirming, setConfirming] = useState(null);

  const load = useCallback(async () => {
    try { setTags((await softglazeApi.tags.summary()).map((x) => ({ ...x, saved: x.color }))); } catch (e) { setError((e && e.message) || ''); setTags([]); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const run = async (key, fn, done) => {
    setBusy(key); setError(''); setNotice('');
    try {
      const res = await fn();
      await load();
      if (onChanged) await onChanged();
      const bits = [];
      if (done) bits.push(t(done, { count: res && res.updated != null ? res.updated : 0 }));
      if (res && res.skipped > 0) bits.push(t('permNotes.skipped', { count: res.skipped }));
      setNotice(bits.join(' '));
    } catch (e) { setError((e && e.message) || ''); }
    finally { setBusy(''); }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={t('tagManager.ariaLabel')} tabIndex={-1} className="w-full max-w-lg max-h-[85vh] flex flex-col rounded-xl border border-border bg-card shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 p-5 pb-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">{t('tagManager.title')}</h3>
            <p className="text-xs text-muted-foreground mt-1">{t('tagManager.subtitle')}</p>
          </div>
          <button type="button" onClick={onClose} aria-label={t('tagManager.close')} className="w-8 h-8 grid place-items-center rounded-lg text-muted hover:bg-secondary"><X className="w-4 h-4" /></button>
        </div>
        {error && <p role="alert" className="mx-5 mb-2 text-xs text-red-400">{error}</p>}
        {notice && <p role="status" className="mx-5 mb-2 text-xs text-success">{notice}</p>}
        <div className="px-5 pb-2 overflow-y-auto flex-1">
          {tags === null ? (
            <div className="py-8 grid place-items-center"><Loader2 className="w-4 h-4 animate-spin text-muted" /></div>
          ) : tags.length === 0 ? (
            <p className="py-6 text-sm text-muted text-center">{t('tagManager.empty')}</p>
          ) : (
            <ul className="divide-y divide-border">
              <li className="flex items-center gap-3 py-2 text-[10px] uppercase tracking-wider text-muted font-semibold">
                <span className="w-8" /><span className="flex-1">{t('tagManager.tag')}</span><span className="w-16 text-end">{t('tagManager.profiles')}</span><span className="w-16" />
              </li>
              {tags.map((tag) => {
                const key = tag.name.toLowerCase();
                const isEditing = editing === key;
                return (
                  <li key={key} className="flex items-center gap-3 py-2">
                    <input
                      type="color"
                      value={tag.color}
                      disabled={!canEdit || busy !== ''}
                      aria-label={t('tagManager.colorFor', { name: tag.name })}
                      onChange={(e) => setTags((cur) => cur.map((x) => (x.name === tag.name ? { ...x, color: e.target.value } : x)))}
                      onBlur={(e) => { if (e.target.value.toLowerCase() !== String(tag.saved).toLowerCase()) run(`c:${key}`, () => softglazeApi.tags.recolor(tag.name, e.target.value)); }}
                      className="w-8 h-8 p-0.5 rounded border border-border bg-background cursor-pointer disabled:opacity-50"
                    />
                    {isEditing ? (
                      <input
                        autoFocus
                        aria-label={t('tagManager.renameFor', { name: tag.name })}
                        value={draft}
                        maxLength={40}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && draft.trim()) { setEditing(null); run(`r:${key}`, () => softglazeApi.tags.rename(tag.name, draft.trim()), 'tagManager.renamedDone'); }
                          if (e.key === 'Escape') { e.stopPropagation(); setEditing(null); }
                        }}
                        className="flex-1 min-w-0 bg-input-background border border-border rounded px-2 py-1 text-sm text-foreground outline-none focus:border-primary"
                      />
                    ) : (
                      <span className="flex-1 min-w-0 truncate text-sm text-foreground" title={tag.name}>{tag.name}</span>
                    )}
                    <span className="w-16 text-end text-sm text-muted tabular-nums">{tag.count}</span>
                    <span className="w-16 flex justify-end gap-1">
                      {isEditing ? (
                        <button type="button" aria-label={t('tagManager.save')} disabled={!draft.trim()} onClick={() => { setEditing(null); run(`r:${key}`, () => softglazeApi.tags.rename(tag.name, draft.trim()), 'tagManager.renamedDone'); }} className="w-7 h-7 grid place-items-center rounded text-muted hover:bg-secondary disabled:opacity-40"><Check className="w-3.5 h-3.5" /></button>
                      ) : (
                        <button type="button" aria-label={t('tagManager.rename')} title={t('tagManager.rename')} disabled={!canEdit || busy !== ''} onClick={() => { setEditing(key); setDraft(tag.name); setConfirming(null); }} className="w-7 h-7 grid place-items-center rounded text-muted hover:bg-secondary disabled:opacity-40"><Pencil className="w-3.5 h-3.5" /></button>
                      )}
                      <button type="button" aria-label={t('tagManager.delete')} title={t('tagManager.delete')} disabled={!canEdit || busy !== ''} onClick={() => { setConfirming(confirming === key ? null : key); setEditing(null); }} className="w-7 h-7 grid place-items-center rounded text-muted hover:bg-secondary hover:text-red-400 disabled:opacity-40"><Trash2 className="w-3.5 h-3.5" /></button>
                    </span>
                  </li>
                );
              }).flatMap((row, i) => {
                const tag = tags[i];
                const key = tag.name.toLowerCase();
                if (confirming !== key) return [row];
                return [row, (
                  <li key={`${key}-confirm`} className="flex items-center justify-between gap-3 py-2 pl-11 text-xs text-red-300">
                    <span>{t('tagManager.confirmDelete', { name: tag.name })}</span>
                    <span className="flex gap-2 shrink-0">
                      <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>{t('common.cancel')}</Button>
                      <Button size="sm" variant="danger" disabled={busy !== ''} onClick={() => { setConfirming(null); run(`d:${key}`, () => softglazeApi.tags.remove(tag.name), 'tagManager.deletedDone'); }}>{t('tagManager.delete')}</Button>
                    </span>
                  </li>
                )];
              })}
            </ul>
          )}
        </div>
        <div className="p-4 pt-2 flex justify-end border-t border-border">
          <Button size="sm" variant="secondary" onClick={onClose}>{t('tagManager.close')}</Button>
        </div>
      </div>
    </div>
  );
}
