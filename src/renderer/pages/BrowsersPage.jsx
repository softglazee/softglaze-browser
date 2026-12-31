import { useEffect, useState, useCallback, useRef } from 'react';
import { Download, Check, Loader2, RefreshCcw, Cloud, Globe, Flame, HardDrive, Pause, Play, AlertTriangle, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { rowDownload } from '@/lib/browserRows.mjs';
import PageGuideButton from '@/components/guide/PageGuideButton.jsx';

function MiniStat({ icon: Icon, label, value, color }) {
  return (
    <div className="rounded-xl p-4 relative overflow-hidden group animate-fade-up" style={{ background: `color-mix(in srgb, ${color} 8%, var(--card))`, border: `1px solid color-mix(in srgb, ${color} 20%, transparent)` }}>
      <div className="absolute -top-5 -inset-e-5 w-16 h-16 rounded-full opacity-10 group-hover:opacity-20 transition-opacity" style={{ background: color, filter: 'blur(18px)' }} />
      <div className="relative z-10 flex items-center gap-3">
        <div className="w-9 h-9 rounded-lg grid place-items-center shrink-0" style={{ background: `color-mix(in srgb, ${color} 16%, transparent)`, border: `1px solid color-mix(in srgb, ${color} 28%, transparent)` }}>
          <Icon className="w-[18px] h-[18px]" style={{ color }} />
        </div>
        <div className="min-w-0">
          <p className="text-[18px] font-bold text-foreground font-display leading-none">{value}</p>
          <p className="text-[11px] text-muted-foreground mt-1 truncate">{label}</p>
        </div>
      </div>
    </div>
  );
}

// One downloadable/installed engine version row (shared by Chrome + Firefox).
function VersionRow({ label, versionText, installed, download, accent, old, onDownload, onPause, onResume }) {
  const { t } = useTranslation('browsers');
  const d = rowDownload(installed, download);
  const downloading = d && (d.state === 'downloading' || d.state === 'extracting' || d.state === 'installing' || d.state === 'verifying' || d.state === 'queued');
  const paused = d && d.state === 'paused';
  const interrupted = d && d.state === 'interrupted';
  const failed = d && d.state === 'error';
  const canPause = d && (d.state === 'downloading' || d.state === 'queued');
  const stateLabel = d ? (d.state === 'extracting' || d.state === 'installing' || d.state === 'verifying' ? t('row.installing') : d.state === 'queued' ? t('row.queued') : `${d.percent || 0}%`) : '';
  const barColor = (paused || interrupted) ? '#f59e0b' : 'var(--primary)';
  return (
    <div className="flex items-center gap-3 px-4 py-3 rounded-lg bg-elevated border border-border">
      <div className="w-9 h-9 rounded-lg grid place-items-center shrink-0" style={{ background: installed ? 'color-mix(in srgb, #10b981 12%, transparent)' : `color-mix(in srgb, ${accent} 12%, transparent)`, border: `1px solid ${installed ? 'color-mix(in srgb, #10b981 22%, transparent)' : `color-mix(in srgb, ${accent} 22%, transparent)`}` }}>
        {installed ? <HardDrive className="w-[18px] h-[18px] text-emerald-400" /> : <Cloud className="w-[18px] h-[18px]" style={{ color: accent }} />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-foreground">{label}</span>
          <span className="text-[11px] font-mono text-muted-foreground">{versionText}</span>
          {old && <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/20">{t('row.old')}</span>}
        </div>
        {(downloading || paused || interrupted) && (
          <div className="mt-1.5 flex items-center gap-2">
            <div className="flex-1 h-1.5 rounded-full bg-card overflow-hidden max-w-[280px]">
              <div className="h-full rounded-full transition-all duration-300" style={{ width: `${d.percent || 0}%`, background: barColor }} />
            </div>
            <span className="text-[11px] text-muted-foreground">
              {paused ? t('row.pausedPercent', { percent: d.percent || 0 }) : interrupted ? t('row.interruptedPercent', { percent: d.percent || 0 }) : stateLabel}
            </span>
          </div>
        )}
        {failed && <p className="text-[11px] text-red-400 mt-1 truncate">{d.error}</p>}
      </div>
      {installed ? (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 shrink-0">
          <Check className="w-3.5 h-3.5" /> {t('row.ready')}
        </span>
      ) : (paused || interrupted) ? (
        <div className="flex items-center gap-1.5 shrink-0">
          <span className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10px] font-semibold border ${interrupted ? 'bg-amber-500/10 text-amber-400 border-amber-500/20' : 'bg-secondary text-muted-foreground border-border'}`}>
            {interrupted ? <AlertTriangle className="w-3 h-3" /> : <Pause className="w-3 h-3" />} {interrupted ? t('row.interrupted') : t('row.paused')}
          </span>
          <button onClick={onResume} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold text-white shadow-lg" style={{ background: `linear-gradient(135deg, ${accent}, color-mix(in srgb, ${accent} 70%, #000))`, boxShadow: `0 8px 20px -8px ${accent}` }}>
            <Play className="w-3.5 h-3.5" /> {t('row.resume')}
          </button>
        </div>
      ) : downloading ? (
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-medium text-muted-foreground">
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> {d.state === 'extracting' || d.state === 'installing' || d.state === 'verifying' ? t('row.installingShort') : t('row.downloading')}
          </span>
          {canPause && (
            <button onClick={onPause} title={t('row.pauseDownload')} className="inline-flex items-center justify-center w-7 h-7 rounded-lg border border-border text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors">
              <Pause className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      ) : (
        <button onClick={onDownload} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold text-white shrink-0 shadow-lg" style={{ background: `linear-gradient(135deg, ${accent}, color-mix(in srgb, ${accent} 70%, #000))`, boxShadow: `0 8px 20px -8px ${accent}` }}>
          <Download className="w-3.5 h-3.5" /> {failed ? t('row.retry') : t('row.download')}
        </button>
      )}
    </div>
  );
}

export default function BrowsersPage() {
  const { t } = useTranslation('browsers');
  const [items, setItems] = useState([]);          // Chrome versions
  const [ffItems, setFfItems] = useState([]);      // Firefox versions
  const [firefox, setFirefox] = useState(null);    // Firefox detection status { installed, path }
  const [antidetect, setAntidetect] = useState(null); // fingerprint-chromium engine status (the default version)
  const [engines, setEngines] = useState([]);      // fingerprint-chromium catalog: every version this OS has
  const [loading, setLoading] = useState(true);
  const [ffLoading, setFfLoading] = useState(true);
  const [err, setErr] = useState('');
  const [showAllChrome, setShowAllChrome] = useState(false);
  const [showAllFirefox, setShowAllFirefox] = useState(false);
  const mounted = useRef(true);

  const load = useCallback(async () => {
    setErr('');
    try {
      const [res, ff, ad, ffList, engineList] = await Promise.all([
        softglazeApi.browsers.listAvailable(),
        softglazeApi.browsers.firefoxStatus().catch(() => ({ installed: false })),
        softglazeApi.browsers.antidetectEngineStatus().catch(() => null),
        softglazeApi.browsers.firefoxList().catch(() => ({ items: [] })),
        softglazeApi.browsers.antidetectEngineList().catch(() => null)
      ]);
      if (!mounted.current) return;
      if (Array.isArray(engineList)) setEngines(engineList.filter((e) => e.available));
      setItems(Array.isArray(res?.items) ? res.items : []);
      setFirefox(ff);
      setAntidetect(ad);
      setFfItems(Array.isArray(ffList?.items) ? ffList.items : []);
    } catch (e) {
      setErr(e.message || t('errors.catalogUnreachable'));
    } finally {
      if (mounted.current) { setLoading(false); setFfLoading(false); }
    }
  }, []);

  useEffect(() => { mounted.current = true; load(); return () => { mounted.current = false; }; }, [load]);

  // Poll download progress for both engines; reload counts as soon as one finishes.
  useEffect(() => {
    const id = setInterval(async () => {
      try {
        const [chromeRes, ffRes, adRes, engineRes] = await Promise.all([
          softglazeApi.browsers.downloadStatus().catch(() => ({ downloads: [] })),
          softglazeApi.browsers.firefoxDownloadStatus().catch(() => ({ downloads: [] })),
          softglazeApi.browsers.antidetectEngineStatus().catch(() => null),
          softglazeApi.browsers.antidetectEngineList().catch(() => null)
        ]);
        if (adRes) setAntidetect(adRes);
        if (Array.isArray(engineRes)) setEngines(engineRes.filter((e) => e.available));
        let anyDone = false;

        const cList = chromeRes?.downloads || [];
        if (cList.length) {
          const byMajor = new Map(cList.map((d) => [d.major, d]));
          setItems((prev) => prev.map((it) => {
            const d = byMajor.get(it.major);
            if (!d) return it;
            if (d.state === 'done' && !it.installed) anyDone = true;
            return { ...it, download: d, installed: it.installed || d.state === 'done' };
          }));
        }

        const fList = ffRes?.downloads || [];
        if (fList.length) {
          const byMajor = new Map(fList.map((d) => [d.major, d]));
          setFfItems((prev) => prev.map((it) => {
            const d = byMajor.get(it.major);
            if (!d) return it;
            if (d.state === 'done' && !it.installed) anyDone = true;
            return { ...it, download: d, installed: it.installed || d.state === 'done' };
          }));
        }

        if (anyDone) load();
      } catch (e) { /* ignore poll errors */ }
    }, 1500);
    return () => clearInterval(id);
  }, [load]);

  async function startChromeDownload(version) {
    setErr('');
    setItems((prev) => prev.map((it) => (it.version === version ? { ...it, download: { state: 'queued', percent: 0 } } : it)));
    try { await softglazeApi.browsers.download(version); }
    catch (e) { setErr(e.message || t('errors.downloadFailed')); }
  }

  async function startFirefoxDownload(major) {
    setErr('');
    setFfItems((prev) => prev.map((it) => (it.major === major ? { ...it, download: { state: 'queued', percent: 0, major } } : it)));
    try { await softglazeApi.browsers.firefoxDownload(String(major)); }
    catch (e) { setErr(e.message || t('errors.downloadFailed')); }
  }

  async function startAntidetectDownload(version) {
    setErr('');
    setEngines((prev) => prev.map((e) => (e.version === version ? { ...e, status: { ...e.status, state: 'resolving', percent: 0, error: null } } : e)));
    try { await softglazeApi.browsers.antidetectEngineDownloadVersion(version); }
    catch (e) { setErr(e.message || t('errors.downloadFailed', 'Download failed.')); }
  }

  async function pauseChrome(version) {
    setItems((prev) => prev.map((it) => (it.version === version ? { ...it, download: { ...(it.download || {}), state: 'paused' } } : it)));
    try { await softglazeApi.browsers.pauseDownload(version); } catch (e) { setErr(e.message || t('errors.pauseFailed')); }
  }
  async function resumeChrome(version) {
    setErr('');
    setItems((prev) => prev.map((it) => (it.version === version ? { ...it, download: { ...(it.download || {}), state: 'queued' } } : it)));
    try { await softglazeApi.browsers.resumeDownload(version); } catch (e) { setErr(e.message || t('errors.resumeFailed')); }
  }
  async function pauseFirefox(major) {
    setFfItems((prev) => prev.map((it) => (it.major === major ? { ...it, download: { ...(it.download || {}), state: 'paused' } } : it)));
    try { await softglazeApi.browsers.firefoxPauseDownload(String(major)); } catch (e) { setErr(e.message || t('errors.pauseFailed')); }
  }
  async function resumeFirefox(major) {
    setErr('');
    setFfItems((prev) => prev.map((it) => (it.major === major ? { ...it, download: { ...(it.download || {}), state: 'queued' } } : it)));
    try { await softglazeApi.browsers.firefoxResumeDownload(String(major)); } catch (e) { setErr(e.message || t('errors.resumeFailed')); }
  }

  const chromeInstalled = items.filter((i) => i.installed).length;
  const ffInstalled = ffItems.filter((i) => i.installed).length;
  const ffAvailable = ffItems.length - ffInstalled;
  // The system-detected Firefox counts as ready even if not a versioned install.
  const ffReady = ffInstalled + (firefox?.installed ? 1 : 0);

  // By default show only installed or downloading versions plus the latest few, keeping list order;
  // "Show all" reveals the rest.
  const RELEVANT_LIMIT = 6;
  const relevantOnly = (list) => {
    const anchored = list.filter((it) => it.installed || (it.download && it.download.state));
    let pad = Math.max(0, RELEVANT_LIMIT - anchored.length);
    return list.filter((it) => {
      if (it.installed || (it.download && it.download.state)) return true;
      if (pad > 0) { pad -= 1; return true; }
      return false;
    });
  };
  const visibleChrome = showAllChrome ? items : relevantOnly(items);
  const visibleFirefox = showAllFirefox ? ffItems : relevantOnly(ffItems);

  return (
    <div className="space-y-6 pb-10">
      <div data-guide="page" className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="mb-1 flex flex-wrap items-center gap-x-3"><p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">{t('header.eyebrow')}</p><PageGuideButton /></div>
          <h1 className="text-2xl sm:text-3xl font-bold text-foreground font-display tracking-tight">{t('header.title')}</h1>
          <p className="text-xs text-muted-foreground mt-1">{t('header.subtitle')}</p>
        </div>
        <button onClick={load} className="inline-flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg border border-border text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors">
          <RefreshCcw className="w-3.5 h-3.5" /> {t('header.refresh')}
        </button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <MiniStat icon={Check} label={t('stats.chromeInstalled')} value={chromeInstalled} color="#10b981" />
        <MiniStat icon={Cloud} label={t('stats.chromeAvailable')} value={Math.max(0, items.length - chromeInstalled)} color="#3b82f6" />
        <MiniStat icon={Flame} label={t('stats.firefoxInstalled')} value={ffReady} color="#f59e0b" />
        <MiniStat icon={Cloud} label={t('stats.firefoxAvailable')} value={ffAvailable} color="#fb7185" />
      </div>

      {err && <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-sm text-red-400">{err}</div>}

      {/* fingerprint-chromium: the Chromium build that spoofs fingerprints natively */}
      <div className="rounded-xl bg-card border border-border overflow-hidden animate-fade-up">
        <div className="flex items-center gap-2.5 px-5 py-4 border-b border-border">
          <div className="w-10 h-10 rounded-lg grid place-items-center" style={{ background: 'color-mix(in srgb, #06b6d4 12%, transparent)', border: '1px solid color-mix(in srgb, #06b6d4 22%, transparent)' }}>
            <ShieldCheck className="w-5 h-5 text-cyan-400" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-semibold text-foreground">{t('engine.heading')}</h3>
              {(engines.some((e) => e.installed) || antidetect?.installed)
                ? <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"><Check className="w-3 h-3" /> {t('engine.installed')}</span>
                : <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/20">{t('engine.notInstalled')}</span>}
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">{t('engine.description')}</p>
          </div>
        </div>
        <div className="p-4">
          <ul className="space-y-2">
            {engines.map((en) => {
              const st = en.status || {};
              const busy = ['resolving', 'downloading', 'verifying', 'extracting'].includes(st.state);
              return (
                <li key={en.version} className="flex items-center gap-3 px-4 py-3 rounded-lg bg-elevated border border-border">
                  <div className="w-9 h-9 rounded-lg grid place-items-center shrink-0" style={{ background: en.installed ? 'color-mix(in srgb, #10b981 12%, transparent)' : 'color-mix(in srgb, #06b6d4 12%, transparent)', border: `1px solid ${en.installed ? 'color-mix(in srgb, #10b981 22%, transparent)' : 'color-mix(in srgb, #06b6d4 22%, transparent)'}` }}>
                    {en.installed ? <HardDrive className="w-[18px] h-[18px] text-emerald-400" /> : <Cloud className="w-[18px] h-[18px] text-cyan-400" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-foreground">fingerprint-chromium</span>
                      <span className="text-[11px] font-mono text-muted-foreground">{en.version}</span>
                      {en.isDefault && <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-cyan-500/10 text-cyan-400 border border-cyan-500/20">{t('engine.defaultBadge')}</span>}
                    </div>
                    {!en.installed && busy && (
                      <div className="mt-1.5 flex items-center gap-2">
                        <div className="flex-1 h-1.5 rounded-full bg-card overflow-hidden max-w-[280px]">
                          <div className="h-full rounded-full transition-all duration-300" style={{ width: `${st.percent || 0}%`, background: 'var(--primary)' }} />
                        </div>
                        <span className="text-[11px] text-muted-foreground">{st.state === 'extracting' ? t('engine.progressInstalling') : st.state === 'verifying' ? t('engine.progressVerifying') : `${st.percent || 0}%`}</span>
                      </div>
                    )}
                    {st.state === 'error' && !en.installed && <p className="text-[11px] text-red-400 mt-1 truncate">{st.error}</p>}
                  </div>
                  {en.installed ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 shrink-0"><Check className="w-3.5 h-3.5" /> {t('row.ready')}</span>
                  ) : busy ? (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] text-muted-foreground shrink-0"><Loader2 className="w-3.5 h-3.5 animate-spin" /> {st.state === 'extracting' ? t('engine.installing') : st.state === 'verifying' ? t('engine.verifying') : t('engine.downloading')}</span>
                  ) : (
                    <button onClick={() => startAntidetectDownload(en.version)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold text-white shadow-lg shrink-0" style={{ background: 'linear-gradient(135deg, #06b6d4, color-mix(in srgb, #06b6d4 70%, #000))', boxShadow: '0 8px 20px -8px #06b6d4' }}>
                      <Download className="w-3.5 h-3.5" /> {t('engine.download', { size: Math.round((en.size || 0) / 1e6) })}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {/* Quiet note while only an older engine is installed. */}
          {engines.some((e) => e.installed) && engines.some((e) => e.isDefault && !e.installed) && (
            <p className="text-xs text-foreground mt-3 leading-relaxed" role="status">{t('engine.newerEngine', { version: engines.find((e) => e.isDefault).version })}</p>
          )}
          <p className="text-xs text-muted-foreground mt-3 leading-relaxed">{t('engine.versionsNote')}</p>
        </div>
      </div>

      <div className="rounded-xl bg-card border border-border overflow-hidden animate-fade-up">
        <div className="flex items-start gap-3 px-5 py-4 border-b border-border">
          <div className="w-10 h-10 rounded-lg grid place-items-center shrink-0" style={{ background: 'color-mix(in srgb, #f59e0b 14%, transparent)', border: '1px solid color-mix(in srgb, #f59e0b 24%, transparent)' }}>
            <Flame className="w-5 h-5 text-amber-400" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-semibold text-foreground">{t('firefox.heading')}</h3>
              {firefox?.installed
                ? <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"><Check className="w-3 h-3" /> {t('firefox.ready')}</span>
                : <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/20">{t('firefox.notDetected')}</span>}
              <span className="text-[11px] text-muted-foreground">{t('counts.installedAvailable', { installed: ffReady, available: ffAvailable })}</span>
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              {firefox?.installed
                ? t('firefox.detectedDesc', { path: firefox.path })
                : t('firefox.notDetectedDesc')}
            </p>
          </div>
        </div>
        <div className="p-4 space-y-2 max-h-[44vh] overflow-y-auto">
          {ffLoading ? (
            <div className="flex flex-col items-center justify-center gap-3 py-10 text-muted-foreground">
              <Loader2 className="w-6 h-6 animate-spin text-amber-400" />
              <span className="text-sm">{t('firefox.fetching')}</span>
            </div>
          ) : ffItems.length === 0 ? (
            <div className="text-center py-10 text-sm text-muted-foreground">{t('firefox.empty')}</div>
          ) : visibleFirefox.map((it) => (
            <VersionRow
              key={it.major}
              label={t('row.versionLabel', { brand: 'Firefox', major: it.major })}
              versionText={it.version}
              old={it.old}
              installed={it.installed}
              download={it.download}
              accent="#f59e0b"
              onDownload={() => startFirefoxDownload(it.major)}
              onPause={() => pauseFirefox(it.major)}
              onResume={() => resumeFirefox(it.major)}
            />
          ))}
          {!ffLoading && ffItems.length > visibleFirefox.length && !showAllFirefox && (
            <button type="button" onClick={() => setShowAllFirefox(true)}
              className="w-full text-center py-2 text-[12px] font-medium text-amber-500 hover:text-amber-400 hover:bg-amber-500/5 rounded-lg transition">
              {t('browsers.showAll', { defaultValue: 'Show all {{n}} versions', n: ffItems.length })}
            </button>
          )}
          {!ffLoading && showAllFirefox && ffItems.length > RELEVANT_LIMIT && (
            <button type="button" onClick={() => setShowAllFirefox(false)}
              className="w-full text-center py-2 text-[12px] font-medium text-muted-foreground hover:text-foreground hover:bg-secondary rounded-lg transition">
              {t('browsers.showLess', { defaultValue: 'Show less' })}
            </button>
          )}
        </div>
      </div>

      <div className="rounded-xl bg-card border border-border overflow-hidden animate-fade-up">
        <div className="flex items-center gap-2.5 px-5 py-4 border-b border-border">
          <div className="w-10 h-10 rounded-lg grid place-items-center" style={{ background: 'color-mix(in srgb, #3b82f6 12%, transparent)', border: '1px solid color-mix(in srgb, #3b82f6 22%, transparent)' }}>
            <Globe className="w-5 h-5 text-blue-400" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-semibold text-foreground">{t('chromium.heading')}</h3>
              <span className="text-[11px] text-muted-foreground">{t('counts.installedAvailable', { installed: chromeInstalled, available: Math.max(0, items.length - chromeInstalled) })}</span>
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">{t('chromium.subtitle')}</p>
          </div>
        </div>
        <div className="p-4 space-y-2 max-h-[44vh] overflow-y-auto">
          {loading ? (
            <div className="flex flex-col items-center justify-center gap-3 py-10 text-muted-foreground">
              <Loader2 className="w-6 h-6 animate-spin text-primary" />
              <span className="text-sm">{t('chromium.fetching')}</span>
            </div>
          ) : items.length === 0 ? (
            <div className="text-center py-10 text-sm text-muted-foreground">{t('chromium.empty')}</div>
          ) : visibleChrome.map((it) => (
            <VersionRow
              key={it.version}
              label={t('row.versionLabel', { brand: 'Chrome', major: it.major })}
              versionText={it.installedVersion || it.version}
              installed={it.installed}
              download={it.download}
              accent="#8b5cf6"
              onDownload={() => startChromeDownload(it.version)}
              onPause={() => pauseChrome(it.version)}
              onResume={() => resumeChrome(it.version)}
            />
          ))}
          {!loading && items.length > visibleChrome.length && !showAllChrome && (
            <button type="button" onClick={() => setShowAllChrome(true)}
              className="w-full text-center py-2 text-[12px] font-medium text-primary hover:text-primary/80 hover:bg-primary/5 rounded-lg transition">
              {t('browsers.showAll', { defaultValue: 'Show all {{n}} versions', n: items.length })}
            </button>
          )}
          {!loading && showAllChrome && items.length > RELEVANT_LIMIT && (
            <button type="button" onClick={() => setShowAllChrome(false)}
              className="w-full text-center py-2 text-[12px] font-medium text-muted-foreground hover:text-foreground hover:bg-secondary rounded-lg transition">
              {t('browsers.showLess', { defaultValue: 'Show less' })}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
