import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, FileCog, Trash2 } from 'lucide-react';

import Button from '@/components/ui/Button.jsx';
import { CodeBlock, ConfirmDialog, InlineError, PrimaryButton, Segmented, TonePill, toneSurface, toneText } from '@/components/ai/AiShared.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { AUTO_CLIENTS, errorText } from '@/lib/aiCore.mjs';

// "Connect automatically" for AI apps that read a config file on this PC. Everything is written by
// the main process (src/main/ai/clientConfig.js); this card shows the exact file and entry first,
// and asks before anything is written. Hidden for apps main cannot set up, and in builds without it.
export default function AiAutoConnect({ clientKey, clientTitle }) {
  const { t } = useTranslation('ai');
  const [info, setInfo] = useState(undefined); // undefined = loading, null = not available
  const [dialog, setDialog] = useState(null); // { mode: 'connect' | 'remove', preview? }
  const [scope, setScope] = useState('read');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);

  const supported = AUTO_CLIENTS.has(clientKey);
  const refresh = useCallback(async () => {
    try {
      const list = await softglazeApi.ai.clients.status();
      setInfo((Array.isArray(list) ? list : []).find((c) => c.client === clientKey) || null);
    } catch (e) { setInfo(null); }
  }, [clientKey]);

  useEffect(() => { setInfo(undefined); setDone(null); setError(''); setDialog(null); if (supported) refresh(); }, [clientKey, supported, refresh]);

  if (!supported || !info) return null;

  async function openConnect() {
    setError(''); setDone(null); setScope('read');
    try {
      const preview = await softglazeApi.ai.clients.preview(clientKey);
      setDialog({ mode: 'connect', preview });
    } catch (e) { setError(errorText(e)); }
  }

  async function run() {
    if (!dialog) return;
    setBusy(true); setError('');
    try {
      if (dialog.mode === 'connect') {
        const r = await softglazeApi.ai.clients.connect(clientKey, scope);
        setDone({ mode: 'connect', ...r });
      } else {
        const r = await softglazeApi.ai.clients.disconnect(clientKey);
        setDone({ mode: 'remove', ...r });
      }
      setDialog(null);
      await refresh();
    } catch (e) { setError(errorText(e)); setDialog(null); }
    setBusy(false);
  }

  const mode = info.tokenMode; // 'file' = the file holds a token; 'none' = it does not
  const noteKey = `connect.auto.note.${info.tokenNote || 'file'}`;
  const preview = dialog && dialog.preview;

  return (
    <section aria-labelledby="ai-auto-title" className="space-y-3 rounded-lg border px-4 py-3" style={toneSurface('info', 6, 22)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="ai-auto-title" className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
          <FileCog className="h-4 w-4" aria-hidden="true" /> {t('connect.auto.title')}
        </h3>
        <TonePill tone={info.hasEntry ? 'success' : 'muted'}>{info.hasEntry ? t('connect.auto.set') : t('connect.auto.notSet')}</TonePill>
      </div>
      <p className="text-[12.5px] leading-relaxed text-muted-foreground">{t(noteKey)}</p>
      <p className="break-all text-[12px] text-muted-foreground">
        <span className="font-semibold text-foreground">{t('connect.auto.file')}: </span>
        <code className="font-mono text-[11.5px]">{info.path}</code>
        {!info.exists && <span> ({t('connect.auto.willCreate')})</span>}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <PrimaryButton onClick={openConnect} disabled={busy}>
          <Check className="h-4 w-4" /> {info.hasEntry ? t('connect.auto.reconnect') : t('connect.auto.connect')}
        </PrimaryButton>
        {info.hasEntry && (
          <Button variant="secondary" onClick={() => { setError(''); setDone(null); setDialog({ mode: 'remove' }); }} disabled={busy}>
            <Trash2 className="h-4 w-4" /> {t('connect.auto.remove', { app: clientTitle })}
          </Button>
        )}
      </div>
      {error && <InlineError>{t('connect.auto.error', { message: error })}</InlineError>}
      {done && (
        <div role="status" className="space-y-1 rounded-lg border px-3 py-2 text-[12.5px]" style={{ ...toneSurface('success', 9, 28), ...toneText('success') }}>
          <p>{done.mode === 'remove'
            ? (done.removed ? t('connect.auto.removedDone', { app: clientTitle }) : t('connect.auto.nothingToRemove'))
            : t('connect.auto.connectedDone', { app: clientTitle })}</p>
          {done.backupPath && <p className="break-all">{t('connect.auto.backup')}: <code className="font-mono text-[11.5px]">{done.backupPath}</code></p>}
          {done.mode === 'connect' && done.tokenCreated && <p>{t('connect.auto.tokenMade', { scope: t(`connect.auto.scope.${done.scope}`) })}</p>}
          {done.mode === 'connect' && done.oldTokenRevoked && <p>{t('connect.auto.oldTokenRevoked')}</p>}
          {done.mode === 'remove' && done.removed && done.tokenRevoked && <p>{t('connect.auto.tokenRevoked')}</p>}
          {done.mode === 'remove' && done.removed && done.hadToken && !done.tokenRevoked && <p>{t('connect.auto.tokenStays')}</p>}
          <p>{t('connect.auto.restart', { app: clientTitle })}</p>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(dialog)}
        tone="primary"
        busy={busy}
        title={dialog && dialog.mode === 'remove' ? t('connect.auto.removeTitle', { app: clientTitle }) : t('connect.auto.confirmTitle', { app: clientTitle })}
        body={dialog && dialog.mode === 'remove' ? t('connect.auto.removeBody') : t('connect.auto.confirmBody')}
        confirmLabel={dialog && dialog.mode === 'remove' ? t('connect.auto.removeConfirm') : t('connect.auto.confirmGo')}
        onConfirm={run}
        onCancel={() => { if (!busy) setDialog(null); }}
      >
        <p className="break-all text-[12.5px]"><span className="font-semibold">{t('connect.auto.file')}: </span><code className="font-mono text-[11.5px]">{info.path}</code></p>
        {dialog && dialog.mode === 'connect' && preview && (
          <>
            <CodeBlock text={preview.entryText} label={t('connect.auto.entry')} kindLabel={preview.format === 'toml' ? 'TOML' : 'JSON'} />
            <p className="text-[12.5px] text-muted-foreground">{t(noteKey)}</p>
            {mode === 'file' && (
              <div className="space-y-1.5">
                <span className="block text-[13px] font-medium text-foreground">{t('connect.auto.scopeLabel')}</span>
                <Segmented
                  label={t('connect.auto.scopeLabel')}
                  value={scope}
                  onChange={setScope}
                  options={[{ value: 'read', label: t('connect.auto.scope.read') }, { value: 'operate', label: t('connect.auto.scope.operate') }]}
                />
                <p className="text-[12px] text-muted-foreground">{scope === 'read' ? t('connect.auto.scopeReadHint') : t('connect.auto.scopeOperateHint')}</p>
              </div>
            )}
            <p className="text-[12px] text-muted-foreground">{info.exists ? t('connect.auto.backupNote') : t('connect.auto.createNote')}</p>
          </>
        )}
        {dialog && dialog.mode === 'remove' && <p className="text-[12.5px] text-muted-foreground">{t('connect.auto.backupNote')}</p>}
      </ConfirmDialog>
    </section>
  );
}
