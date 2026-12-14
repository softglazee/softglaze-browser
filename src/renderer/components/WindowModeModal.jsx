import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Layers, Rows3, LayoutGrid } from 'lucide-react';
import Button from '@/components/ui/Button.jsx';
import { useDialog } from '@/lib/useDialog.js';
import { softglazeApi } from '@/lib/softglazeApi.js';

// Bulk "Window mode" for the selected profiles: where their windows open (Follow Settings, Stacked, Not
// stacked), and Stack / Cascade / Tile for the ones that are running now.
export default function WindowModeModal({ ids, onClose, onChanged }) {
  const { t } = useTranslation('profiles');
  const { dialogRef } = useDialog({ onClose });
  const [mode, setMode] = useState('auto');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const apply = async () => {
    setBusy(true); setError(''); setNotice('');
    try {
      const res = await softglazeApi.profiles.setWindowMode(ids, mode);
      setNotice([t('windowMode.applied', { count: res.updated }), res.skipped > 0 ? t('permNotes.skipped', { count: res.skipped }) : ''].filter(Boolean).join(' '));
      if (onChanged) await onChanged();
    } catch (e) { setError((e && e.message) || ''); }
    finally { setBusy(false); }
  };
  const arrange = async (m) => {
    setBusy(true); setError(''); setNotice('');
    try {
      const res = await softglazeApi.switcher.arrange(m, ids);
      setNotice(res.unsupported > 0 ? t('switcher.arrangeSome', { count: res.unsupported }) : t('switcher.arrangeDone', { count: res.arranged }));
    } catch (e) { setError((e && e.message) || ''); }
    finally { setBusy(false); }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4" onClick={busy ? undefined : onClose}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={t('windowMode.ariaLabel')} tabIndex={-1} className="w-full max-w-md rounded-xl border border-border bg-card shadow-2xl p-5" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-sm font-semibold text-foreground">{t('windowMode.title')}</h3>
        <p className="text-xs text-muted-foreground mt-1">{t('windowMode.subtitle')}</p>
        <p className="text-xs text-muted mt-2">{t('moveGroup.selected', { count: ids.length })}</p>
        <fieldset className="mt-3 space-y-1.5">
          <legend className="text-xs font-medium text-muted mb-1">{t('windowMode.where')}</legend>
          {[['auto', t('windowMode.auto')], ['stacked', t('windowMode.stacked')], ['free', t('windowMode.free')]].map(([id, label]) => (
            <label key={id} className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="radio" name="pf-window-mode" className="accent-[#6366f1]" checked={mode === id} onChange={() => setMode(id)} /> {label}
            </label>
          ))}
        </fieldset>
        <p className="text-[11px] text-muted mt-2">{t('windowMode.help')}</p>
        <div className="mt-3 flex justify-end">
          <Button size="sm" variant="primary" disabled={busy} onClick={apply}>{t('windowMode.apply')}</Button>
        </div>
        <div className="mt-4 pt-3 border-t border-border">
          <p className="text-xs font-medium text-muted mb-1.5">{t('windowMode.arrangeNow')}</p>
          <div className="flex gap-2">
            {[['stack', t('switcher.stack'), Layers], ['cascade', t('switcher.cascade'), Rows3], ['tile', t('switcher.tile'), LayoutGrid]].map(([m, label, Icon]) => (
              <Button key={m} size="sm" variant="secondary" disabled={busy} onClick={() => arrange(m)}><Icon className="w-3.5 h-3.5 me-1" aria-hidden="true" />{label}</Button>
            ))}
          </div>
          <p className="text-[11px] text-muted mt-1.5">{t('windowMode.arrangeHelp')}</p>
        </div>
        {error && <p role="alert" className="mt-3 text-xs text-red-400">{error}</p>}
        {notice && <p role="status" className="mt-3 text-xs text-success">{notice}</p>}
        <div className="mt-4 flex justify-end"><Button size="sm" variant="ghost" onClick={onClose}>{t('windowMode.close')}</Button></div>
      </div>
    </div>
  );
}
