import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { acceleratorFromEvent, shortcutLabel } from '@/lib/shortcutCapture.mjs';

// Settings > Windows: the profile switcher (on or off, its shortcut, "only show the active profile").
// The shortcut is checked and registered by main before it is saved, so a refusal names the reason and
// the old shortcut keeps working. (Stacked windows is a plain setting, next to this in SettingsPage.)
export default function WindowsSettings({ SwitchRow }) {
  const { t: tx } = useTranslation('settingsExtra');
  const [state, setState] = useState(null);
  const [capturing, setCapturing] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const mac = Boolean(state && state.platform === 'darwin');

  const load = useCallback(async () => {
    try { setState(await softglazeApi.switcher.state()); } catch (e) { setState(null); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const configure = async (patch) => {
    setBusy(true); setError('');
    try {
      const res = await softglazeApi.switcher.configure(patch);
      setState(res);
      if (!res.ok) setError(tx(res.reason === 'inUse' ? 'windows.errInUse' : `windows.err${String(res.reason || 'format').replace(/^./, (c) => c.toUpperCase())}`));
      return res.ok;
    } catch (e) { setError((e && e.message) || ''); return false; }
    finally { setBusy(false); }
  };

  const onKeyDown = async (e) => {
    if (!capturing) return;
    e.preventDefault(); e.stopPropagation();
    if (e.key === 'Escape') { setCapturing(false); setDraft(''); return; }
    const accel = acceleratorFromEvent(e, { mac });
    if (!accel) return; // only modifiers so far
    setDraft(accel);
    setCapturing(false);
    await configure({ shortcut: accel });
    setDraft('');
  };

  if (!state) return <div className="flex items-center gap-2 px-5 py-4 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /></div>;
  return (
    <>
      <SwitchRow title={tx('windows.switcherTitle')} description={tx('windows.switcherDesc')} checked={state.enabled} disabled={busy} onChange={(v) => configure({ enabled: v })}>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label htmlFor="sg-switcher-shortcut" className="text-xs text-muted-foreground">{tx('windows.shortcutLabel')}</label>
          <input
            id="sg-switcher-shortcut"
            readOnly
            disabled={!state.enabled || busy}
            value={capturing ? tx('windows.shortcutPress') : shortcutLabel(draft || state.shortcut, { mac })}
            onFocus={() => { setCapturing(true); setError(''); }}
            onBlur={() => { setCapturing(false); }}
            onKeyDown={onKeyDown}
            aria-describedby="sg-switcher-shortcut-hint"
            className="w-56 h-9 rounded-md border border-border bg-input-background px-3 text-sm font-mono text-foreground outline-none focus:border-primary disabled:opacity-50"
          />
          <button type="button" disabled={!state.enabled || busy || state.shortcut === state.defaultShortcut} onClick={() => configure({ shortcut: state.defaultShortcut })} className="h-9 px-3 rounded-md border border-border text-xs text-muted-foreground hover:bg-secondary disabled:opacity-40">{tx('windows.shortcutReset')}</button>
        </div>
        <p id="sg-switcher-shortcut-hint" className="mt-2 text-xs text-muted-foreground">
          {state.enabled ? (state.registered ? tx('windows.shortcutActive', { shortcut: shortcutLabel(state.shortcut, { mac }) }) : tx('windows.shortcutHint')) : tx('windows.shortcutOff')}
        </p>
        {error && <p role="alert" className="mt-2 text-xs text-red-400">{error}</p>}
      </SwitchRow>
      <SwitchRow title={tx('windows.onlyActiveTitle')} description={tx('windows.onlyActiveDesc')} checked={state.onlyActive} disabled={busy} onChange={(v) => configure({ onlyActive: v })} />
    </>
  );
}
