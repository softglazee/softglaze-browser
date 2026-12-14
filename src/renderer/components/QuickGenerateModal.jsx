import Select from '@/components/ui/Select.jsx';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, Wand2, X, Loader2, Server, ListPlus, Ban, Link2, AlertTriangle, CheckCircle2, Zap, Turtle, ShieldCheck, ShieldAlert, Gift, Square } from 'lucide-react';
import { useDialog } from '@/lib/useDialog.js';
import { countBuckets } from '@/lib/proxyBuckets.mjs';
import { healthyFreeProxies } from '@/lib/freeProxies.mjs';
import { quickGenNumber, quickGenPastedLines, quickGenPlannedCount, quickGenProgressView, quickGenUniqueCandidates } from '@/lib/quickGenProgress.mjs';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { providerTagLabel, pulledProviderNames } from '@/lib/providerTags.mjs';
import { optionLabel } from '@/lib/profileOptionLabels.mjs';
import { PROVIDERS, loadCustomProviders, onProvidersChanged, useProvidersVersion } from '@/components/ProxyProviders.jsx';

const inputCls = 'w-full h-10 bg-background border border-border rounded-lg px-3 text-[13px] text-foreground outline-none focus:border-primary transition-colors';
const labelCls = 'block text-[11px] font-medium text-muted mb-1.5';
// Hide the native arrow and paint an inset chevron, matching the app's other selects.
const chevronStyle = { backgroundImage: "url(\"data:image/svg+xml;charset=utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%239aa0aa' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E\")", backgroundRepeat: 'no-repeat', backgroundPosition: 'right 0.7rem center', backgroundSize: '1rem' };
const selectCls = inputCls + ' appearance-none pe-9 cursor-pointer';

// Common desktop sizes for "One size for all"; the server accepts 1024x640 to 7680x4320.
const SCREEN_PRESETS = ['1920x1080', '1366x768', '1536x864', '1600x900', '1440x900', '1680x1050', '1920x1200', '2560x1440', '3840x2160'];
const CPU_CORE_CHOICES = ['2', '4', '6', '8', '10', '12', '16'];
const RAM_CHOICES = ['2', '4', '8', '16', '32'];
// Every Advanced choice starts on today's behaviour: nothing is changed on the generated profiles.
const DEFAULT_ADVANCED = Object.freeze({
  languageType: 'Based on IP', languageCustom: '', timezoneType: 'Based on IP', timezoneCustom: '', webrtc: 'Forward',
  canvasNoise: 'default', webglImageNoise: 'default', audioContextNoise: 'default', clientRectsNoise: 'default',
  doNotTrack: 'Default', cpuCores: 'random', ramGb: 'random', hardwareAcceleration: 'Default'
});

// One row of mutually exclusive choices, in the look of the proxy quality rows below.
function Choice({ value, onChange, options, label }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-background p-1">
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={value === o.id} onClick={() => onChange(o.id)}
          className={`h-7 px-2.5 rounded-md text-[11.5px] font-medium transition-colors ${value === o.id ? 'bg-primary/15 text-primary' : 'text-muted hover:text-foreground'}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

// A provider tag shows its Proxy providers name, as on the Proxy pool page (Decodo (Smartproxy), Node4, ...);
// a tag no connector has any more shows the vendor name its proxies were pulled with.
const PROVIDER_NAMES = { ...Object.fromEntries(PROVIDERS.map((p) => [p.key, p.name])), apify: 'Apify', custom: 'Custom' };
onProvidersChanged(() => {
  for (const k of Object.keys(PROVIDER_NAMES)) delete PROVIDER_NAMES[k];
  Object.assign(PROVIDER_NAMES, Object.fromEntries(PROVIDERS.map((p) => [p.key, p.name])), { apify: 'Apify', custom: 'Custom' });
});

// proxies is the paid pool; freeProxies (the Free proxies page) is a separate source that is never
// the default and is used only when its tile is chosen.
export default function QuickGenerateModal({ osPlatforms = [], groups = [], proxies = [], freeProxies = [], proxyGroups = [], onClose, onGenerate, onCreateGroup }) {
  const { t } = useTranslation('cmpModalsC');
  const { t: tp } = useTranslation('profiles'); // the editor's own labels for the shared fingerprint words
  useProvidersVersion();
  useEffect(() => { loadCustomProviders(); }, []);
  const [count, setCount] = useState(5);
  const [baseName, setBaseName] = useState('Profile');
  const [groupId, setGroupId] = useState('ungrouped');
  const [newGroupName, setNewGroupName] = useState('');
  const [os, setOs] = useState(osPlatforms[0]?.id || 'Windows');
  const [randomize, setRandomize] = useState(true);
  const [screenMode, setScreenMode] = useState('random'); // random | host | fixed
  const [screenPreset, setScreenPreset] = useState('1920x1080'); // a SCREEN_PRESETS entry or 'custom'
  const [screenW, setScreenW] = useState('1920');
  const [screenH, setScreenH] = useState('1080');
  const [stackedWindows, setStackedWindows] = useState(false); // open every window in the deck
  const [tagsText, setTagsText] = useState(''); // optional, comma-separated; main cleans and applies them
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [adv, setAdv] = useState({ ...DEFAULT_ADVANCED });
  const setAdvKey = (k, v) => setAdv((prev) => ({ ...prev, [k]: v }));
  const [browser, setBrowser] = useState('auto'); // auto (follow Settings) | chrome | engine | firefox
  const [startupUrls, setStartupUrls] = useState('');
  const [proxyMode, setProxyMode] = useState('none'); // none | pool | free | paste
  const [assignUnique, setAssignUnique] = useState(true); // pool/free: 1:1 unique vs round-robin reuse
  const [proxySource, setProxySource] = useState(''); // '' all | group:<id> | provider:<key>
  const [proxySpeed, setProxySpeed] = useState('any'); // any | fast | slow (by measured latency)
  const [proxyBlacklist, setProxyBlacklist] = useState('any'); // any | clean | blacklisted
  const [pasted, setPasted] = useState('');
  const [busy, setBusy] = useState(false);
  const { dialogRef } = useDialog({ onClose, closeOnEscape: !busy });
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  // Live frames from main while the run checks proxies and creates profiles (see batchGenerateHandler).
  const [frame, setFrame] = useState(null);
  // The number of profiles main reported it is creating (its 'create' frame), for the preview's names.
  const [mainToCreate, setMainToCreate] = useState(null);
  const [stopping, setStopping] = useState(false);
  const runIdRef = useRef(null);
  const offProgressRef = useRef(null);
  const [err, setErr] = useState('');
  const [result, setResult] = useState(null);
  const [savingGroup, setSavingGroup] = useState(false);

  const stopListening = () => { if (offProgressRef.current) { offProgressRef.current(); offProgressRef.current = null; } };
  useEffect(() => stopListening, []);

  // Stops the proxy check at once, or the creation before its next profile; what was already
  // created is kept and the result says so.
  function stop() {
    if (!busy || stopping || !runIdRef.current) return;
    setStopping(true);
    softglazeApi.profiles.cancelBatchGenerate(runIdRef.current).catch(() => {});
  }

  // Free proxies whose last check passed; the server checks them live again before use.
  const healthyFree = healthyFreeProxies(freeProxies);
  const proxyModes = [
    { id: 'none', label: t('quickGenerate.proxyModeDirect'), icon: Ban },
    { id: 'pool', label: t('quickGenerate.proxyModePool', { count: proxies.length }), icon: Server },
    { id: 'free', label: t('quickGenerate.proxyModeFree', { count: healthyFree.length }), icon: Gift },
    { id: 'paste', label: t('quickGenerate.proxyModePaste'), icon: ListPlus }
  ];
  const start = 1;
  // Android and iOS profiles are Chromium only; main refuses Firefox for them too.
  const mobileOs = /android|ios|mobile/i.test(String(os));
  const browserChoices = [
    { id: 'auto', label: t('quickGenerate.browserAuto'), hint: t('quickGenerate.browserHintAuto') },
    { id: 'chrome', label: t('quickGenerate.browserChrome'), hint: t('quickGenerate.browserHintChrome') },
    { id: 'engine', label: t('quickGenerate.browserEngine'), hint: t('quickGenerate.browserHintEngine') },
    { id: 'firefox', label: t('quickGenerate.browserFirefox'), hint: t('quickGenerate.browserHintFirefox'), disabled: mobileOs }
  ];
  const activeBrowser = browser === 'firefox' && mobileOs ? 'auto' : browser;
  // The chosen fixed size as { width, height }, or null when the custom numbers are not a usable size.
  const fixedSize = (() => {
    if (screenPreset !== 'custom') { const [w, h] = screenPreset.split('x').map(Number); return { width: w, height: h }; }
    const w = Number(screenW); const h = Number(screenH);
    return Number.isInteger(w) && Number.isInteger(h) && w >= 1024 && w <= 7680 && h >= 640 && h <= 4320 ? { width: w, height: h } : null;
  })();
  const advTri = [{ id: 'default', label: tp('fp.hwDefault') }, { id: 'on', label: tp('fp.hwOn') }, { id: 'off', label: tp('fp.hwOff') }];
  const optChoices = (values) => values.map((v) => ({ id: v, label: optionLabel(tp, v) }));
  // main pads the names to the number of profiles it creates, which is fewer than asked when each profile
  // needs its own proxy and fewer are usable: 10 asked with 9 proxies gives -1 to -9. So the preview counts
  // what main can use (pasted lines, or unused proxies of the chosen source), and main's own number once it
  // reports it, before the first profile is created.
  const uniqueProxyRun = (proxyMode === 'pool' || proxyMode === 'free') && assignUnique;
  const availableProxies = proxyMode === 'paste'
    ? quickGenPastedLines(pasted).length
    : uniqueProxyRun
      ? quickGenUniqueCandidates(proxyMode === 'free' ? freeProxies : proxies, proxyMode === 'free' ? { free: true } : { source: proxySource, speed: proxySpeed, blacklist: proxyBlacklist }).length
      : null;
  const planned = quickGenPlannedCount({ count, available: availableProxies, toCreate: mainToCreate });
  // The number main gives the profile at `index` of this run (the same padding rule as main).
  const pad = (index) => quickGenNumber(start, index, planned);

  // Distinct providers present in the pool (for "create from <provider> proxies").
  const providerCounts = {};
  for (const p of proxies) { if (p.provider) providerCounts[p.provider] = (providerCounts[p.provider] || 0) + 1; }
  const providers = Object.entries(providerCounts);
  const pulledNames = pulledProviderNames(proxies);

  // Same thresholds as the Proxy Pool page, so Fast/Slow and Clean/Blacklisted counts show up front.
  const q = countBuckets(proxies);

  // Map the UI proxy choice to the server-side assignment mode.
  function resolveProxyMode() {
    if (proxyMode === 'none') return 'direct';
    if (proxyMode === 'paste') return 'paste'; // unique-by-line
    return assignUnique ? 'unique' : 'pool'; // pool and free
  }

  // Creates and selects the group at once; without onCreateGroup the group is created on generate.
  async function saveNewGroup() {
    const name = newGroupName.trim();
    if (!name || !onCreateGroup || savingGroup) return;
    setSavingGroup(true); setErr('');
    try {
      const g = await onCreateGroup(name);
      if (g && g.id != null) { setGroupId(String(g.id)); setNewGroupName(''); }
    } catch (e) { setErr(e.message || t('quickGenerate.errCreateGroup')); }
    finally { setSavingGroup(false); }
  }

  async function submit() {
    setErr(''); setResult(null);
    const n = Number(count);
    if (!Number.isFinite(n) || n < 1 || n > 500) return setErr(t('quickGenerate.errQuantityRange'));
    if (!baseName.trim()) return setErr(t('quickGenerate.errBaseName'));
    if (groupId === '__new__' && !newGroupName.trim()) return setErr(t('quickGenerate.errNewGroupName'));
    if (browser === 'firefox' && mobileOs) return setErr(t('quickGenerate.browserFirefoxMobile'));
    if (screenMode === 'fixed' && !mobileOs && !fixedSize) return setErr(t('quickGenerate.screenInvalid'));
    if (adv.languageType === 'Custom' && !adv.languageCustom.trim()) return setErr(t('quickGenerate.advLanguageInvalid'));
    if (adv.timezoneType === 'Custom' && !adv.timezoneCustom.trim()) return setErr(t('quickGenerate.advTimezoneInvalid'));
    if (proxyMode === 'pool' && proxies.length === 0) return setErr(t('quickGenerate.errNoPoolProxies'));
    if (proxyMode === 'free' && healthyFree.length === 0) return setErr(t('quickGenerate.errNoFreeProxies'));
    if (proxyMode === 'paste' && !pasted.trim()) return setErr(t('quickGenerate.errNoPasted'));
    const runId = `qgen-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    runIdRef.current = runId;
    setFrame(null); setStopping(false); setMainToCreate(null);
    // Listen before the run starts so its first frames are not missed; only this run's frames count.
    stopListening();
    const off = softglazeApi.profiles.onBatchGenerateProgress((f) => {
      if (!f || f.runId !== runId) return;
      setFrame(f);
      if (f.phase === 'create' && Number(f.toCreate) >= 1) setMainToCreate(Number(f.toCreate));
    });
    offProgressRef.current = typeof off === 'function' ? off : null;
    setBusy(true); setProgress({ done: 0, total: n });
    try {
      const r = await onGenerate(
        {
          runId,
          count: n,
          baseName: baseName.trim(),
          startIndex: start,
          groupId: groupId === '__new__' ? null : groupId,
          newGroupName: groupId === '__new__' ? newGroupName.trim() : '',
          os,
          browser: activeBrowser,
          screenMode: mobileOs ? 'random' : screenMode,
          screenSize: screenMode === 'fixed' && fixedSize ? fixedSize : null,
          advanced: adv,
          tags: tagsText,
          windowMode: stackedWindows ? 'stacked' : 'auto',
          randomize,
          startupUrls: startupUrls.trim(),
          proxyMode: resolveProxyMode(),
          proxySource: proxyMode === 'pool' ? proxySource : (proxyMode === 'free' ? 'free' : ''),
          proxySpeed: proxyMode === 'pool' ? proxySpeed : 'any',
          proxyBlacklist: proxyMode === 'pool' ? proxyBlacklist : 'any',
          pasted
        },
        (done, total) => setProgress({ done, total })
      );
      // Show the result (the shortfall, a cancel, failures) instead of closing silently.
      if (r && (r.proxyLimited || r.cancelled || (Array.isArray(r.errors) && r.errors.length))) {
        setResult(r); setBusy(false);
      } else {
        onClose();
      }
    } catch (e) { setErr(e.message || t('quickGenerate.errGeneration')); setBusy(false); }
    finally { setStopping(false); stopListening(); }
  }

  // Until the first frame arrives the view is 'start': 0 of the N requested.
  const view = quickGenProgressView(frame, { requested: progress.total, uniqueProxies: (proxyMode === 'pool' || proxyMode === 'free') && assignUnique });
  const pct = view.percent;
  const resultWarn = result && (result.proxyLimited || result.cancelled || (Array.isArray(result.errors) && result.errors.length));

  return (
    <div className="fixed inset-0 z-50 bg-black/60 grid place-items-center p-4" onMouseDown={() => !busy && onClose()}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={t('quickGenerate.ariaLabel')} tabIndex={-1} className="w-full max-w-[500px] max-h-[92vh] overflow-y-auto bg-card border border-border rounded-2xl shadow-2xl shadow-black/50" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-border sticky top-0 bg-card z-10">
          <div className="flex items-center gap-2"><Wand2 className="w-4 h-4 text-primary" /><h2 className="font-display text-[15px] font-semibold">{t('quickGenerate.title')}</h2></div>
          <button onClick={() => (busy ? stop() : onClose())} disabled={stopping} aria-label={busy ? t('quickGenerate.stop') : t('quickGenerate.cancel')} title={busy ? t('quickGenerate.stop') : undefined} className="w-8 h-8 grid place-items-center rounded-lg text-muted hover:bg-secondary hover:text-foreground disabled:opacity-50"><X className="w-4 h-4" /></button>
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-3 gap-3">
            <div><label className={labelCls}>{t('quickGenerate.quantity')}</label><input type="number" min={1} max={500} className={inputCls} value={count} onChange={(e) => setCount(e.target.value)} /></div>
            <div className="col-span-2"><label className={labelCls}>{t('quickGenerate.baseName')}</label><input className={inputCls} value={baseName} onChange={(e) => setBaseName(e.target.value)} placeholder="Profile" /></div>
          </div>
          <p className="text-[11px] text-muted-dark -mt-2">{t('quickGenerate.createsPrefix')} <span className="font-mono text-muted">{baseName || 'Profile'}-{pad(0)}</span>{planned > 1 && <>, <span className="font-mono text-muted">{baseName || 'Profile'}-{pad(1)}</span></>}{planned > 2 && ' …'}</p>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>{t('quickGenerate.group')}</label>
              <Select className={selectCls} style={chevronStyle} value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                <option value="ungrouped">{t('quickGenerate.ungrouped')}</option>
                {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                <option value="__new__">{t('quickGenerate.createNewGroup')}</option>
              </Select>
            </div>
            <div>
              <label className={labelCls}>{t('quickGenerate.operatingSystem')}</label>
              <Select className={selectCls} style={chevronStyle} value={os} onChange={(e) => setOs(e.target.value)}>
                {osPlatforms.map((o) => <option key={o.id} value={o.id}>{o.id}</option>)}
              </Select>
            </div>
          </div>

          <div role="group" aria-labelledby="qg-browser-label">
            <label id="qg-browser-label" className={labelCls}>{t('quickGenerate.browser')}</label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {browserChoices.map((b) => (
                <button key={b.id} type="button" aria-pressed={activeBrowser === b.id} disabled={b.disabled || busy} title={b.disabled ? t('quickGenerate.browserFirefoxMobile') : undefined} onClick={() => setBrowser(b.id)} className={`p-2.5 rounded-lg border text-[11.5px] leading-tight transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${activeBrowser === b.id ? 'border-primary bg-primary/10 text-foreground' : 'border-border bg-background text-muted hover:border-muted'}`}>
                  {b.label}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-muted-dark mt-1.5">{mobileOs ? t('quickGenerate.browserFirefoxMobile') : browserChoices.find((b) => b.id === activeBrowser).hint}</p>
          </div>

          <div role="group" aria-labelledby="qg-screen-label">
            <label id="qg-screen-label" className={labelCls}>{t('quickGenerate.screenSize')}</label>
            <Choice label={t('quickGenerate.screenSize')} value={mobileOs ? 'random' : screenMode} onChange={(v) => !mobileOs && setScreenMode(v)}
              options={[{ id: 'random', label: t('quickGenerate.screenRandom') }, { id: 'host', label: t('quickGenerate.screenHost') }, { id: 'fixed', label: t('quickGenerate.screenFixed') }]} />
            {!mobileOs && screenMode === 'fixed' && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Select className={selectCls + ' !w-auto min-w-[150px]'} style={chevronStyle} aria-label={t('quickGenerate.screenFixed')} value={screenPreset} onChange={(e) => setScreenPreset(e.target.value)}>
                  {SCREEN_PRESETS.map((r) => <option key={r} value={r}>{r.replace('x', ' x ')}</option>)}
                  <option value="custom">{t('quickGenerate.screenCustom')}</option>
                </Select>
                {screenPreset === 'custom' && (
                  <>
                    <input type="number" min={1024} max={7680} className={inputCls + ' !w-24'} aria-label={t('quickGenerate.screenWidth')} placeholder={t('quickGenerate.screenWidth')} value={screenW} onChange={(e) => setScreenW(e.target.value)} />
                    <span className="text-muted-dark text-[12px]">x</span>
                    <input type="number" min={640} max={4320} className={inputCls + ' !w-24'} aria-label={t('quickGenerate.screenHeight')} placeholder={t('quickGenerate.screenHeight')} value={screenH} onChange={(e) => setScreenH(e.target.value)} />
                  </>
                )}
              </div>
            )}
            {!mobileOs && screenMode === 'fixed' && screenPreset === 'custom' && !fixedSize && <p role="alert" className="text-[11px] text-red-400 mt-1.5">{t('quickGenerate.screenInvalid')}</p>}
            <p className="text-[11px] text-muted-dark mt-1.5">{mobileOs ? t('quickGenerate.screenMobile') : t(`quickGenerate.screenHint_${screenMode}`)}</p>
          </div>

          {groupId === '__new__' && (
            <div>
              <label className={labelCls}>{t('quickGenerate.newGroupName')}</label>
              <div className="flex gap-2">
                <input
                  className={inputCls}
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveNewGroup(); } }}
                  placeholder={t('quickGenerate.newGroupPlaceholder')}
                  autoFocus
                />
                {onCreateGroup && (
                  <button type="button" onClick={saveNewGroup} disabled={savingGroup || !newGroupName.trim()} className="h-10 px-3 rounded-lg bg-primary hover:bg-primary-hover text-white font-semibold text-[12.5px] flex items-center gap-1.5 disabled:opacity-50 shrink-0 transition-colors">
                    {savingGroup ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : t('quickGenerate.save')}
                  </button>
                )}
              </div>
              <p className="text-[11px] text-muted-dark mt-1">{t('quickGenerate.newGroupHint')}</p>
            </div>
          )}

          <label className="flex items-center gap-2.5 text-[12.5px] text-foreground cursor-pointer">
            <input type="checkbox" checked={randomize} onChange={(e) => setRandomize(e.target.checked)} className="accent-[#6366f1]" />
            {t('quickGenerate.uniqueFingerprint')} <span className="text-muted-dark">{t('quickGenerate.uniqueFingerprintDetail')}</span>
          </label>

          <div>
            <label className={labelCls}><Link2 className="inline w-3 h-3 me-1 -mt-0.5" />{t('quickGenerate.startupLinks')} <span className="text-muted-dark">{t('quickGenerate.startupLinksHint')}</span></label>
            <textarea rows={2} className={inputCls + ' h-auto py-2 text-[12px] resize-none'} value={startupUrls} onChange={(e) => setStartupUrls(e.target.value)} placeholder={'https://facebook.com\nhttps://mail.google.com'} />
          </div>

          <div>
            <label htmlFor="qg-tags" className={labelCls}>{t('quickGenerate.tags')} <span className="text-muted-dark">{t('quickGenerate.tagsHint')}</span></label>
            <input id="qg-tags" className={inputCls} maxLength={400} value={tagsText} onChange={(e) => setTagsText(e.target.value)} placeholder={t('quickGenerate.tagsPlaceholder')} />
          </div>

          <label className="flex items-start gap-2.5 text-[12.5px] text-foreground cursor-pointer">
            <input type="checkbox" checked={stackedWindows} onChange={(e) => setStackedWindows(e.target.checked)} className="accent-[#6366f1] mt-0.5" />
            <span>{t('quickGenerate.stackedWindows')} <span className="text-muted-dark">{t('quickGenerate.stackedWindowsHint')}</span></span>
          </label>

          <div className="rounded-lg border border-border">
            <button type="button" aria-expanded={showAdvanced} aria-controls="qg-advanced" onClick={() => setShowAdvanced((v) => !v)} className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-[12.5px] font-medium text-foreground">
              {t('quickGenerate.advanced')}
              <ChevronDown className={`w-4 h-4 text-muted transition-transform ${showAdvanced ? 'rotate-180' : ''}`} aria-hidden="true" />
            </button>
            {showAdvanced && (
              <div id="qg-advanced" className="px-3 pb-3 space-y-3 border-t border-border pt-3">
                <p className="text-[11px] text-muted-dark">{t('quickGenerate.advancedHint')}</p>
                {[
                  { k: 'languageType', label: tp('fp.language'), opts: optChoices(['Based on IP', 'Custom']), custom: 'languageCustom', ph: 'en-US,en;q=0.9', bad: t('quickGenerate.advLanguageInvalid') },
                  { k: 'timezoneType', label: tp('fp.timezone'), opts: optChoices(['Based on IP', 'Real', 'Custom']), custom: 'timezoneCustom', ph: tp('fp.timezonePlaceholder'), bad: t('quickGenerate.advTimezoneInvalid') }
                ].map((row) => (
                  <div key={row.k}>
                    <span className="block text-[11px] text-muted-dark mb-1">{row.label}</span>
                    <Choice label={row.label} value={adv[row.k]} onChange={(v) => setAdvKey(row.k, v)} options={row.opts} />
                    {adv[row.k] === 'Custom' && <input className={inputCls + ' mt-1.5'} aria-label={row.label} placeholder={row.ph} value={adv[row.custom]} onChange={(e) => setAdvKey(row.custom, e.target.value)} />}
                  </div>
                ))}
                <div><span className="block text-[11px] text-muted-dark mb-1">{tp('fp.webrtc')}</span><Choice label={tp('fp.webrtc')} value={adv.webrtc} onChange={(v) => setAdvKey('webrtc', v)} options={optChoices(['Forward', 'Replace', 'Real', 'Disabled'])} /></div>
                {[['canvasNoise', 'fp.canvasNoise'], ['webglImageNoise', 'fp.webglImageNoise'], ['audioContextNoise', 'fp.audioContextNoise'], ['clientRectsNoise', 'fp.clientRectsNoise']].map(([k, key]) => (
                  <div key={k}><span className="block text-[11px] text-muted-dark mb-1">{tp(key)}</span><Choice label={tp(key)} value={adv[k]} onChange={(v) => setAdvKey(k, v)} options={advTri} /></div>
                ))}
                <div><span className="block text-[11px] text-muted-dark mb-1">{tp('fp.doNotTrack')}</span><Choice label={tp('fp.doNotTrack')} value={adv.doNotTrack} onChange={(v) => setAdvKey('doNotTrack', v)} options={optChoices(['Default', 'Open', 'Close'])} /></div>
                <div>
                  <span className="block text-[11px] text-muted-dark mb-1">{tp('fp.cpuCores')}</span>
                  <Choice label={tp('fp.cpuCores')} value={adv.cpuCores} onChange={(v) => setAdvKey('cpuCores', v)} options={[{ id: 'random', label: optionLabel(tp, 'Random') }, ...CPU_CORE_CHOICES.map((v) => ({ id: v, label: v }))]} />
                </div>
                <div>
                  <span className="block text-[11px] text-muted-dark mb-1">{tp('fp.ram')}</span>
                  <Choice label={tp('fp.ram')} value={adv.ramGb} onChange={(v) => setAdvKey('ramGb', v)} options={[{ id: 'random', label: optionLabel(tp, 'Random') }, ...RAM_CHOICES.map((v) => ({ id: v, label: tp('fp.gbUnit', { value: v }) }))]} />
                </div>
                <div><span className="block text-[11px] text-muted-dark mb-1">{tp('fp.hardwareAcceleration')}</span><Choice label={tp('fp.hardwareAcceleration')} value={adv.hardwareAcceleration} onChange={(v) => setAdvKey('hardwareAcceleration', v)} options={[{ id: 'Default', label: tp('fp.hwDefault') }, { id: 'On', label: tp('fp.hwOn') }, { id: 'Off', label: tp('fp.hwOff') }]} /></div>
              </div>
            )}
          </div>

          <div>
            <label className={labelCls}>{t('quickGenerate.proxy')}</label>
            <div className="grid grid-cols-4 gap-2">
              {proxyModes.map((m) => (
                <button key={m.id} type="button" aria-pressed={proxyMode === m.id} onClick={() => setProxyMode(m.id)} className={`flex flex-col items-center gap-1.5 p-2.5 rounded-lg border text-[11.5px] transition-colors ${proxyMode === m.id ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted hover:border-muted-dark'}`}>
                  <m.icon className="w-4 h-4" />{m.label}
                </button>
              ))}
            </div>
          </div>

          {proxyMode === 'pool' && (proxyGroups.length > 0 || providers.length > 0) && (
            <div>
              <label className={labelCls}>{t('quickGenerate.proxySource')}</label>
              <Select className={selectCls} style={chevronStyle} value={proxySource} onChange={(e) => setProxySource(e.target.value)}>
                <option value="">{t('quickGenerate.allProxies', { count: proxies.length })}</option>
                {proxyGroups.length > 0 && (
                  <optgroup label={t('quickGenerate.optgroupGroups')}>
                    {proxyGroups.map((g) => <option key={`g${g.id}`} value={`group:${g.id}`}>{g.name} ({g.proxyCount ?? 0})</option>)}
                  </optgroup>
                )}
                {providers.length > 0 && (
                  <optgroup label={t('quickGenerate.optgroupByProvider')}>
                    {providers.map(([k, c]) => <option key={`p${k}`} value={`provider:${k}`}>{providerTagLabel(k, PROVIDER_NAMES, pulledNames)} ({c})</option>)}
                  </optgroup>
                )}
              </Select>
            </div>
          )}

          {proxyMode === 'pool' && (
            <div className="space-y-2">
              <label className={labelCls}>{t('quickGenerate.quality')}</label>
              <div className="flex items-center gap-2">
                <span className="w-16 shrink-0 text-[11px] text-muted-dark">{t('quickGenerate.qSpeed')}</span>
                <div className="flex-1 flex items-center gap-1 rounded-lg border border-border bg-background p-1">
                  {[
                    { key: 'any', label: t('quickGenerate.qAny'), icon: null },
                    { key: 'fast', label: t('quickGenerate.qFast'), icon: Zap, n: q.fast },
                    { key: 'slow', label: t('quickGenerate.qSlow'), icon: Turtle, n: q.slow }
                  ].map((o) => (
                    <button key={o.key} type="button" onClick={() => setProxySpeed(o.key)}
                      className={`flex-1 inline-flex items-center justify-center gap-1 h-7 rounded-md text-[11.5px] font-medium transition-colors ${proxySpeed === o.key ? (o.key === 'fast' ? 'bg-sky-500/15 text-sky-400' : o.key === 'slow' ? 'bg-orange-500/15 text-orange-400' : 'bg-secondary text-foreground') : 'text-muted hover:text-foreground'}`}>
                      {o.icon && <o.icon className="w-3 h-3" />}{o.label}{typeof o.n === 'number' ? <span className="opacity-60">{o.n}</span> : null}
                    </button>
                  ))}
                </div>
              </div>
              {/* Blocklist status comes from the DNSBL health check */}
              <div className="flex items-center gap-2">
                <span className="w-16 shrink-0 text-[11px] text-muted-dark">{t('quickGenerate.qBlocklist')}</span>
                <div className="flex-1 flex items-center gap-1 rounded-lg border border-border bg-background p-1">
                  {[
                    { key: 'any', label: t('quickGenerate.qAny'), icon: null },
                    { key: 'clean', label: t('quickGenerate.qClean'), icon: ShieldCheck, n: q.clean },
                    { key: 'blacklisted', label: t('quickGenerate.qBlacklisted'), icon: ShieldAlert, n: q.blacklisted }
                  ].map((o) => (
                    <button key={o.key} type="button" onClick={() => setProxyBlacklist(o.key)}
                      className={`flex-1 inline-flex items-center justify-center gap-1 h-7 rounded-md text-[11.5px] font-medium transition-colors ${proxyBlacklist === o.key ? (o.key === 'blacklisted' ? 'bg-amber-500/15 text-amber-400' : o.key === 'clean' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-secondary text-foreground') : 'text-muted hover:text-foreground'}`}>
                      {o.icon && <o.icon className="w-3 h-3" />}{o.label}{typeof o.n === 'number' ? <span className="opacity-60">{o.n}</span> : null}
                    </button>
                  ))}
                </div>
              </div>
              <p className="text-[11px] text-muted-dark">{t('quickGenerate.qualityHint')}</p>
            </div>
          )}

          {proxyMode === 'free' && (
            <div role="note" className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2.5 text-[12px] text-warning">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
              <span>{t('quickGenerate.freeWarn')}{healthyFree.length === 0 ? <span className="block mt-1">{t('quickGenerate.freeNone')}</span> : null}</span>
            </div>
          )}

          {(proxyMode === 'pool' || proxyMode === 'free') && (
            <label className="flex items-start gap-2.5 text-[12px] text-foreground cursor-pointer bg-background border border-border rounded-lg px-3 py-2.5">
              <input type="checkbox" checked={assignUnique} onChange={(e) => setAssignUnique(e.target.checked)} className="accent-[#6366f1] mt-0.5" />
              <span>
                <span className="font-medium">{t('quickGenerate.assignUnique')}</span>
                <span className="block text-[11px] text-muted-dark">{t('quickGenerate.assignUniqueDetail')}</span>
              </span>
            </label>
          )}

          {proxyMode === 'paste' && (
            <div>
              <label className={labelCls}>{t('quickGenerate.proxiesLabel')} <span className="text-muted-dark">{t('quickGenerate.proxiesLabelHint')}</span></label>
              <textarea rows={4} className={inputCls + ' h-auto py-2 font-mono text-[12px] resize-none'} value={pasted} onChange={(e) => setPasted(e.target.value)} placeholder={'74.222.7.54:7957\n74.81.46.200:6288:user:pass'} />
            </div>
          )}

          {err && <p className="text-[12px] text-red-400">{err}</p>}

          {result && (
            <div role="status" className={`flex items-start gap-2 rounded-lg px-3 py-2.5 text-[12px] ${resultWarn ? 'bg-amber-500/10 border border-amber-500/30 text-amber-300' : 'bg-emerald-500/10 border border-emerald-500/30 text-emerald-300'}`}>
              {resultWarn ? <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /> : <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />}
              <span>{result.message}</span>
            </div>
          )}

          {busy && (
            <div role="status" aria-live="polite">
              <div className="flex items-center justify-between gap-3 text-[11.5px] text-muted mb-1.5">
                <span>{stopping ? t('quickGenerate.stopping') : view.phase === 'check' ? t('quickGenerate.checkingProxies') : view.phase === 'start' ? t('quickGenerate.generating') : t('quickGenerate.creatingProfiles')}</span>
                <span className="font-mono">{view.phase === 'check'
                  ? t('quickGenerate.checkCounter', { checked: view.checked, total: view.total, working: view.working })
                  : `${view.done}/${view.total}`}</span>
              </div>
              <div className="h-1.5 rounded-full bg-background overflow-hidden"><div className="h-full bg-primary transition-all duration-200" style={{ width: `${pct}%` }} /></div>
              {view.shortfall && (
                <p className="mt-2 flex items-start gap-1.5 text-[11.5px] text-amber-300"><AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />{t('quickGenerate.shortfall', { requested: view.shortfall.requested, available: view.shortfall.available })}</p>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-border sticky bottom-0 bg-card">
          {busy ? (
            <button onClick={stop} disabled={stopping} className="h-9 px-3 rounded-lg text-[12.5px] text-muted hover:bg-secondary disabled:opacity-50 inline-flex items-center gap-1.5">
              {stopping ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Square className="w-3.5 h-3.5" />}{stopping ? t('quickGenerate.stopping') : t('quickGenerate.stop')}
            </button>
          ) : (
            <button onClick={onClose} className="h-9 px-3 rounded-lg text-[12.5px] text-muted hover:bg-secondary">{result ? t('quickGenerate.done') : t('quickGenerate.cancel')}</button>
          )}
          {!result && (
            <button onClick={submit} disabled={busy} className="h-9 px-4 rounded-lg bg-primary hover:bg-primary-hover text-white font-semibold text-[12.5px] flex items-center gap-2 disabled:opacity-60 shadow-glow transition-colors">
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}{busy ? t('quickGenerate.generating') : t('quickGenerate.generate', { count: Number(count) || 0 })}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
