import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MessagesSquare, Eye, Image as ImageIcon } from 'lucide-react';
import Switch from '@/components/ui/Switch.jsx';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/Card.jsx';
import { teamCall } from '@/lib/useTeam.js';
import { teamErrorText } from '@/lib/teamUi.mjs';

// Settings > Team Hub. Everyone who opens Settings sees it; only the Owner (or an Admin who may change
// workspace settings) can change it, and the others see why.
export default function TeamHubSettings() {
  const { t } = useTranslation('team');
  const [s, setS] = useState(null);
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState(false);
  const load = useCallback(() => teamCall('settings-get', {}).then(setS).catch((e) => setErr(teamErrorText(e, (k, o) => t(k, o)))), [t]);
  useEffect(() => { load(); }, [load]);
  if (!s && !err) return null;
  if (!s) return null;
  const locked = !s.canManage;
  async function set(patch) {
    setErr(''); setSaved(false);
    try { setS(await teamCall('settings-set', patch)); setSaved(true); } catch (e) { setErr(teamErrorText(e, (k, o) => t(k, o))); }
  }
  const row = 'flex flex-wrap items-center justify-between gap-3 py-3';
  const sel = 'rounded-md border border-border bg-input-background px-2.5 py-1.5 text-[13px] disabled:opacity-60';
  return (
    <Card>
      <CardHeader><CardTitle className="flex items-center gap-2"><MessagesSquare className="h-4 w-4 text-primary" aria-hidden="true" />{t('settings.title')}</CardTitle><CardDescription>{t('settings.description')}</CardDescription></CardHeader>
      <CardContent>
        {locked && <p className="mb-2 text-[12.5px] text-muted-foreground">{t('settings.readOnly')}</p>}
        <div className="divide-y divide-border">
          <div className={row} title={locked ? t('settings.readOnly') : undefined}>
            <div className="min-w-0 flex-1"><p className="text-[13.5px] font-medium text-foreground">{t('settings.enabled')}</p><p className="text-[12px] text-muted-foreground">{t('settings.enabledHint')}</p></div>
            <Switch checked={s.enabled} disabled={locked} onChange={(v) => set({ enabled: v })} label={t('settings.enabled')} />
          </div>
          <div className={row} title={locked ? t('settings.readOnly') : undefined}>
            <div className="min-w-0 flex-1"><p className="text-[13.5px] font-medium text-foreground">{t('settings.retention')}</p><p className="text-[12px] text-muted-foreground">{t('settings.retentionHint')}</p></div>
            <select disabled={locked} value={s.retentionDays == null ? '' : String(s.retentionDays)} onChange={(e) => set({ retentionDays: e.target.value ? Number(e.target.value) : null })} className={sel} aria-label={t('settings.retention')}>
              <option value="">{t('settings.retentionForever')}</option><option value="365">{t('settings.retention365')}</option><option value="90">{t('settings.retention90')}</option><option value="30">{t('settings.retention30')}</option>
            </select>
          </div>
          <div className={row} title={locked ? t('settings.readOnly') : undefined}>
            <p className="min-w-0 flex-1 text-[13.5px] font-medium text-foreground">{t('settings.creators')}</p>
            <select disabled={locked} value={s.channelCreators} onChange={(e) => set({ channelCreators: e.target.value })} className={sel} aria-label={t('settings.creators')}><option value="admins">{t('settings.creatorsAdmins')}</option><option value="managers">{t('settings.creatorsManagers')}</option></select>
          </div>
          <div className={row} title={locked ? t('settings.readOnly') : undefined}>
            <div className="min-w-0 flex-1"><p className="text-[13.5px] font-medium text-foreground">{t('settings.editWindow')}</p><p className="text-[12px] text-muted-foreground">{t('settings.editWindowHint')}</p></div>
            <input type="number" min={0} max={1440} disabled={locked} defaultValue={s.editWindowMin} onBlur={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v !== s.editWindowMin) set({ editWindowMin: v }); }} className={`${sel} w-24`} aria-label={t('settings.editWindow')} />
          </div>
          <div className={row} title={locked ? t('settings.readOnly') : undefined}>
            <p className="min-w-0 flex-1 text-[13.5px] text-foreground">{t('settings.notifications')}</p>
            <Switch checked={s.osNotifications} disabled={locked} onChange={(v) => set({ osNotifications: v })} label={t('settings.notifications')} />
          </div>
        </div>
        <p className="mt-3 flex items-start gap-2 rounded-lg border border-border bg-secondary/50 px-3 py-2.5 text-[12.5px] text-muted-foreground" role="note"><ImageIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{s.filesEncrypted ? t('settings.filesEncrypted') : t('settings.filesPlain')}</p>
        <p className="mt-3 flex items-start gap-2 rounded-lg border border-border bg-secondary/50 px-3 py-2.5 text-[12.5px] text-muted-foreground"><Eye className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t('settings.ownerNotice')}</p>
        {err && <p role="alert" className="mt-2 text-[12.5px] text-red-400">{err}</p>}
        {saved && <p role="status" className="mt-2 text-[12.5px]" style={{ color: 'var(--success)' }}>{t('settings.saved')}</p>}
      </CardContent>
    </Card>
  );
}
