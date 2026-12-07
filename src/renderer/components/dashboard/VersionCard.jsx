import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BadgeCheck, ArrowUpRight, RefreshCw, Loader2, CircleHelp, Copy, Check, Store, Globe, Download, Tag } from 'lucide-react';
import Button from '@/components/ui/Button.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { relativeTime } from '@/lib/aiCore.mjs';
import { activeLanguage } from '@/lib/intl.mjs';
import { channelKey, deriveBadge, downloadActions, versionInfoText } from '@/lib/versionCard.mjs';

// "SoftGlaze version": the running version, where it came from, whether a newer one exists, and the
// ways to get one. variant 'dashboard' is the card; 'settings' sits inside Settings > Updates and adds
// "Copy version info". The newer-version check reads the website's release file in main (report only;
// nothing is installed from here). Links open through main by key, never by URL.
// On a signed build with electron-updater active, its own states (downloading n%, ready) win.
export default function VersionCard({ variant = 'dashboard' }) {
  const { t } = useTranslation('versionCard');
  const [info, setInfo] = useState(null);
  const [check, setCheck] = useState(null);
  const [checking, setChecking] = useState(false);
  const [updater, setUpdater] = useState(null);
  const [limited, setLimited] = useState(false);
  const [copied, setCopied] = useState(false);
  const [, setTick] = useState(0);
  const [installing, setInstalling] = useState(false);
  const liveRef = useRef(true);

  const runCheck = useCallback(async () => {
    setChecking(true);
    try {
      const r = await softglazeApi.updater.checkRelease();
      if (!liveRef.current) return;
      setLimited(Boolean(r && r.rateLimited));
      setCheck(r || { ok: false, status: 'unknown' });
    } catch (e) {
      if (liveRef.current) setCheck({ ok: false, status: 'unknown', checkedAt: Date.now() });
    } finally {
      if (liveRef.current) setChecking(false);
    }
  }, []);

  useEffect(() => {
    liveRef.current = true;
    softglazeApi.updater.versionInfo().then((i) => {
      if (!liveRef.current) return;
      setInfo(i);
      if (i && i.channel !== 'store') runCheck();
    }).catch(() => {});
    softglazeApi.updater.getState().then((s) => { if (liveRef.current) setUpdater(s); }).catch(() => {});
    const off = softglazeApi.updater.onEvent((s) => { if (liveRef.current) setUpdater(s); });
    const timer = setInterval(() => setTick((n) => n + 1), 30000);
    return () => { liveRef.current = false; clearInterval(timer); if (typeof off === 'function') off(); };
  }, [runCheck]);

  const open = (key) => softglazeApi.updater.openLink(key).catch(() => {});
  const channel = info ? info.channel : 'website';
  const channelLabel = t(`version.${channelKey(channel)}`);
  const badge = deriveBadge({ check, checking, updater });
  const actions = downloadActions(channel);
  const isStore = channel === 'store';
  const checkedAt = check && check.checkedAt;

  function copyInfo() {
    try {
      navigator.clipboard.writeText(versionInfoText(info, channelLabel));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (e) { /* clipboard blocked */ }
  }
  async function install() {
    setInstalling(true);
    try { await softglazeApi.updater.install(); } catch (e) { setInstalling(false); }
  }

  let badgeNode;
  const pill = 'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium';
  if (badge.kind === 'latest') {
    badgeNode = <span className={pill} style={{ color: 'var(--success)', background: 'color-mix(in srgb, var(--success) 10%, transparent)', borderColor: 'color-mix(in srgb, var(--success) 25%, transparent)' }}><BadgeCheck className="h-3.5 w-3.5" aria-hidden="true" />{t('version.latest')}</span>;
  } else if (badge.kind === 'update' || badge.kind === 'ready' || badge.kind === 'downloading') {
    const label = badge.kind === 'update' ? t('version.updateAvailable', { version: badge.version })
      : badge.kind === 'ready' ? t('version.ready', { version: badge.version || '' }).trim()
      : t('version.downloading', { version: badge.version || '', percent: badge.percent }).replace(/\s+,/, ',').trim();
    badgeNode = <span className={`${pill} border-primary/30 bg-primary/10 text-primary`}><Download className="h-3.5 w-3.5" aria-hidden="true" />{label}</span>;
  } else if (badge.kind === 'checking') {
    badgeNode = <span className={`${pill} border-border bg-secondary text-muted-foreground`}><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t('version.checking')}</span>;
  } else if (badge.kind === 'idle') {
    badgeNode = <span className={`${pill} border-border bg-secondary text-muted-foreground`}><CircleHelp className="h-3.5 w-3.5" aria-hidden="true" />{t('version.idle')}</span>;
  } else {
    badgeNode = <span className={`${pill} border-border bg-secondary text-muted-foreground`}><CircleHelp className="h-3.5 w-3.5" aria-hidden="true" />{badge.kind === 'updaterError' ? t('version.updaterError') : t('version.unknown')}</span>;
  }

  const Wrapper = variant === 'dashboard' ? 'section' : 'div';
  const wrapClass = variant === 'dashboard' ? 'rounded-xl border border-border bg-card p-5 animate-fade-up' : 'px-5 py-4 border-b border-border';

  return (
    <Wrapper className={wrapClass} {...(variant === 'dashboard' ? { 'aria-labelledby': 'c-version' } : {})}>
      <div className="mb-4 flex items-start gap-2.5">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg" style={{ background: 'color-mix(in srgb, var(--chart-1) 14%, transparent)', color: 'var(--chart-1)' }}>
          <Tag className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 id="c-version" className="truncate text-sm font-semibold text-foreground">{variant === 'dashboard' ? t('version.title') : t('version.aboutTitle')}</h3>
          <p className="truncate text-xs text-muted-foreground">{channelLabel}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="font-display text-2xl font-bold tracking-tight tabular-nums text-foreground">{info ? t('version.versionLine', { version: info.version }) : ' '}</p>
        <span role="status" aria-live="polite">{badgeNode}</span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {badge.kind === 'update' && check && (
          <>
            <Button variant="primary" size="sm" onClick={() => open('download')}><ArrowUpRight className="h-3.5 w-3.5" /> {t('version.download')}</Button>
            <Button variant="secondary" size="sm" onClick={() => open('changelog')}>{t('version.whatsNew')}</Button>
          </>
        )}
        {badge.kind === 'ready' && (
          <Button variant="primary" size="sm" onClick={install} disabled={installing}>
            {installing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} {t('version.restart')}
          </Button>
        )}
        <Button variant="secondary" size="sm" onClick={runCheck} disabled={checking}>
          {checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} {badge.kind === 'unknown' ? t('version.retry') : t('version.checkNow')}
        </Button>
        {badge.kind !== 'update' && (
          <button type="button" onClick={() => open('changelog')} className="rounded px-1 text-[11.5px] text-primary hover:underline">{t('version.whatsNew')}</button>
        )}
      </div>
      <p className="mt-2 text-[11.5px] text-muted-foreground">
        {limited ? t('version.rateLimited') : checkedAt ? t('version.lastChecked', { when: relativeTime(checkedAt, Date.now(), activeLanguage()) }) : t('version.neverChecked')}
      </p>

      <div className="mt-4 border-t border-border pt-4">
        {isStore && <p className="mb-2 text-xs text-muted-foreground">{t('version.storeUpdates')}</p>}
        {channel === 'owner' && <p className="mb-2 text-xs text-muted-foreground">{t('version.ownerNote')}</p>}
        <div className="flex flex-wrap items-center gap-2">
          {isStore ? (
            <Button variant="secondary" size="sm" onClick={() => open('storeApp')}><Store className="h-3.5 w-3.5" /> {t('version.openStore')}</Button>
          ) : (
            <>
              {actions.store && <Button variant="secondary" size="sm" onClick={() => open('storeWeb')}><Store className="h-3.5 w-3.5" /> {t('version.getStore')}</Button>}
              {actions.website && <Button variant="secondary" size="sm" onClick={() => open('download')}><Globe className="h-3.5 w-3.5" /> {t('version.getWebsite')}</Button>}
            </>
          )}
          {variant === 'settings' && info && (
            <Button variant="secondary" size="sm" onClick={copyInfo}>
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} {copied ? t('version.copied') : t('version.copy')}
            </Button>
          )}
        </div>
      </div>
    </Wrapper>
  );
}
