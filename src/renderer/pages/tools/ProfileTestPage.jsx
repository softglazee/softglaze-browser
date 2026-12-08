import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, CheckCircle2, CircleSlash, ExternalLink, Loader2, Play, Wrench } from 'lucide-react';
import ToolFrame, { Panel, Chip } from '@/components/tools/ToolFrame.jsx';
import ReportBar from '@/components/tools/ReportBar.jsx';
import { prepareProfileTest, ipList } from '@/lib/toolReports.mjs';
import ProfilePicker, { useToolProfiles } from '@/components/tools/ProfilePicker.jsx';
import ConfirmDialog from '@/components/tools/ConfirmDialog.jsx';
import Button from '@/components/ui/Button.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { usePermissions } from '@/lib/usePermissions.js';
import { countryName } from '@/lib/countries.mjs';
import { analyzeProfileTest, savedMode } from '@/lib/profileTest.mjs';
import { formatOffset, offsetMinutes } from '../../../shared/tools/timezone-matcher.mjs';
import tzData from '../../../shared/tools/timezone-matcher.data.json';
import { cn } from '@/lib/utils.js';

const TEST_PAGE = 'https://browser.softglaze.com/tools/fingerprint-check';
const ICON = { ok: CheckCircle2, warn: AlertTriangle, skip: CircleSlash };
const TONE = { ok: 'text-success', warn: 'text-warning', skip: 'text-muted-foreground' };

function errorText(t, e) {
  if (e && e.code === 'FIREFOX_UNSUPPORTED') return t('profileTest.errFirefox');
  return (e && e.message) || t('common.failed');
}

export default function ProfileTestPage() {
  const { t, i18n } = useTranslation('tools');
  const denyEdit = usePermissions().deny('profiles.edit');
  const [{ loading, profiles, running }, setList] = useToolProfiles();
  const [profileId, setProfileId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [confirm, setConfirm] = useState(null); // { kind: 'timezone' | 'languages' }
  const [applying, setApplying] = useState(false);
  const [applied, setApplied] = useState(null); // { kind, restartNeeded }
  const [opening, setOpening] = useState(false);

  const selected = useMemo(() => profiles.find((p) => String(p.id) === String(profileId)) || null, [profiles, profileId]);
  const isRunning = Boolean(profileId) && running.has(String(profileId));
  const analysis = useMemo(() => (result && result.running ? analyzeProfileTest(result, tzData) : null), [result]);

  const run = useCallback(async () => {
    if (!profileId) return;
    setBusy(true); setError(''); setApplied(null);
    try {
      const res = await softglazeApi.tools.testProfile(Number(profileId), { launch: true });
      setResult(res);
      setList((s) => ({ ...s, running: new Set([...s.running, String(profileId)]) }));
    } catch (e) { setResult(null); setError(errorText(t, e)); }
    finally { setBusy(false); }
  }, [profileId, setList, t]);

  const applyFix = async () => {
    if (!confirm || !analysis) return;
    setApplying(true); setError('');
    try {
      const payload = { id: Number(profileId) };
      if (confirm.kind === 'timezone') payload.timezone = analysis.fixes.timezone;
      else payload.languages = analysis.fixes.languages.header;
      const res = await softglazeApi.tools.applyProfileLocale(payload);
      setApplied({ kind: confirm.kind, restartNeeded: Boolean(res && res.restartNeeded) });
      setConfirm(null);
    } catch (e) { setError(errorText(t, e)); setConfirm(null); }
    finally { setApplying(false); }
  };

  const openFull = async () => {
    setOpening(true); setError('');
    try { await softglazeApi.tools.openTestPage(Number(profileId), TEST_PAGE); }
    catch (e) { setError(errorText(t, e)); }
    finally { setOpening(false); }
  };

  const lang = i18n.language;
  const geo = analysis && analysis.geo;
  const countryText = geo && geo.countryCode ? `${countryName(geo.countryCode, lang)} (${geo.countryCode})` : t('common.unknown');
  const checkText = (c, reveal = true, tr = t) => {
    const L = tr === t ? lang : 'en';
    const d = c.data || {};
    if (c.status === 'skip') return tr(`profileTest.checks.${c.id}.skip`);
    switch (c.id) {
      case 'timezone': return c.status === 'ok' ? tr('profileTest.checks.timezone.ok', { zone: d.browser }) : tr('profileTest.checks.timezone.warn', { browser: d.browser, ip: d.ip });
      case 'language': return c.status === 'ok' ? tr('profileTest.checks.language.ok', { country: countryName(d.country, L), languages: (d.languages || []).join(', ') }) : tr('profileTest.checks.language.warn', { country: countryName(d.country, L), languages: (d.languages || []).join(', ') });
      case 'webrtc': return c.status === 'ok' ? tr('profileTest.checks.webrtc.ok') : tr('profileTest.checks.webrtc.warn', { ips: ipList(d.different, reveal).join(', ') });
      case 'os': return c.status === 'ok' ? tr('profileTest.checks.os.ok', { os: d.uaOs }) : tr('profileTest.checks.os.warn', { os: d.uaOs, platform: d.platform || '-', hints: d.hintsOs || '-' });
      case 'headless': return c.status === 'ok' ? tr('profileTest.checks.headless.ok') : tr('profileTest.checks.headless.warn', { hints: (d.hints || []).join(', ') });
      default: return '';
    }
  };

  const groups = useMemo(() => {
    if (!analysis) return [];
    const f = analysis.facts; const g = analysis.geo; const env = (result && result.env) || {};
    const dash = '-';
    return [
      { title: t('profileTest.groups.network'), rows: [
        [t('profileTest.facts.ip'), g ? g.ip : dash],
        [t('profileTest.facts.country'), g && g.countryCode ? countryText : dash],
        [t('profileTest.facts.place'), g ? [g.city, g.region].filter(Boolean).join(', ') || dash : dash],
        [t('profileTest.facts.org'), (g && g.org) || dash],
        [t('profileTest.facts.webrtc'), f.webrtcIps.length ? f.webrtcIps.join(', ') : t('profileTest.facts.none')]
      ] },
      { title: t('profileTest.groups.timeLanguage'), rows: [
        [t('profileTest.facts.timezone'), f.timezone ? `${f.timezone} (UTC${formatOffset(offsetMinutes(f.timezone))})` : dash],
        [t('profileTest.facts.languages'), f.languages.length ? f.languages.join(', ') : dash]
      ] },
      { title: t('profileTest.groups.system'), rows: [
        [t('profileTest.facts.ua'), env.userAgent || dash],
        [t('profileTest.facts.platform'), f.platform || dash],
        [t('profileTest.facts.hints'), f.hints ? `${f.hints.platform || dash} ${f.hints.platformVersion || ''} · ${(f.hints.brands || []).map((b) => `${b.brand} ${b.version}`).join(', ')}`.trim() : t('profileTest.facts.noHints')],
        [t('profileTest.facts.screen'), f.screen ? `${f.screen.width} × ${f.screen.height}` : dash],
        [t('profileTest.facts.cpu'), `${f.cores ?? dash} / ${f.memory ?? dash} GB`]
      ] },
      { title: t('profileTest.groups.graphics'), rows: [
        [t('profileTest.facts.webglVendor'), (f.webgl && f.webgl.vendor) || dash],
        [t('profileTest.facts.webglRenderer'), (f.webgl && f.webgl.renderer) || dash]
      ] }
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis, result, lang, t]);

  // The report input (English labels, secrets and, by default, full IPs left out): see lib/toolReports.mjs.
  const tEn = i18n.getFixedT('en', 'tools');
  const prepareReport = (reveal) => {
    const f = analysis.facts; const env = (result && result.env) || {};
    return prepareProfileTest({
      title: `SoftGlaze profile test: ${result.profile.title}`,
      profileTitle: result.profile.title,
      summary: `${analysis.summary.warn} of ${analysis.summary.judged} checks found a mismatch`,
      geo: analysis.geo,
      ua: env.userAgent,
      facts: {
        countryText: geo && geo.countryCode ? `${countryName(geo.countryCode, 'en')} (${geo.countryCode})` : '',
        webrtcIps: f.webrtcIps, timezone: f.timezone, languages: f.languages, platform: f.platform,
        hintsText: f.hints ? `${f.hints.platform || ''} ${f.hints.platformVersion || ''} ${(f.hints.brands || []).map((b) => `${b.brand} ${b.version}`).join(', ')}`.trim() : 'not available',
        screenText: f.screen ? `${f.screen.width} x ${f.screen.height}` : '', cpuText: `${f.cores ?? '-'} / ${f.memory ?? '-'} GB`,
        webglVendor: f.webgl && f.webgl.vendor, webglRenderer: f.webgl && f.webgl.renderer
      },
      checks: analysis.checks.map((c) => ({ id: c.id, label: tEn(`profileTest.checks.${c.id}.name`), status: c.status, text: checkText(c, reveal, tEn) }))
    }, { revealIp: reveal });
  };

  const fixFor = (id) => {
    if (!analysis) return null;
    if (id === 'timezone' && analysis.fixes.timezone) return { kind: 'timezone', label: t('profileTest.fixTimezone', { zone: analysis.fixes.timezone }) };
    if (id === 'language' && analysis.fixes.languages) return { kind: 'languages', label: t('profileTest.fixLanguages') };
    return null;
  };

  const modeWord = (m) => t(`profileTest.mode.${m}`);
  const confirmBody = () => {
    if (!confirm || !analysis) return null;
    const prof = result.profile;
    const field = confirm.kind === 'timezone' ? 'timezone' : 'language';
    const cur = savedMode(prof, field);
    const before = cur.mode === 'custom' ? cur.value : modeWord(cur.mode);
    const after = confirm.kind === 'timezone' ? analysis.fixes.timezone : analysis.fixes.languages.header;
    return (
      <>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
          <dt className="text-muted-foreground">{t('profileTest.confirm.profile')}</dt><dd className="break-words font-medium text-foreground">{prof.title}</dd>
          <dt className="text-muted-foreground">{t('profileTest.confirm.now')}</dt><dd className="break-words font-mono text-foreground">{before}</dd>
          <dt className="text-muted-foreground">{t('profileTest.confirm.after')}</dt><dd className="break-words font-mono text-foreground">{after}</dd>
        </dl>
        <p className="text-xs leading-relaxed text-muted-foreground">{t('profileTest.confirm.note')}</p>
      </>
    );
  };

  return (
    <ToolFrame
      title={t('profileTest.title')}
      description={t('profileTest.description')}
      privacy={t('profileTest.privacy')}
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Panel title={t('profileTest.pickTitle')} hint={t('profileTest.pickHint')}>
          {loading ? (
            <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t('common.loading')}</p>
          ) : (
            <div className="space-y-4">
              <ProfilePicker value={profileId} onChange={(v) => { setProfileId(v); setResult(null); setError(''); setApplied(null); }} profiles={profiles} running={running} chromiumOnly />
              {selected && !isRunning && <p className="text-xs leading-relaxed text-muted-foreground">{t('profileTest.willOpen')}</p>}
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" onClick={run} disabled={!profileId || busy} isLoading={busy}>
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />{isRunning ? t('profileTest.runRunning') : t('profileTest.runLaunch')}
                </Button>
                {busy && <span className="text-xs text-muted-foreground" role="status">{t('profileTest.working')}</span>}
              </div>
              {error && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs leading-relaxed text-destructive">{error}</p>}
            </div>
          )}
        </Panel>

        <Panel title={t('profileTest.howTitle')}>
          <ol className="space-y-2.5 text-xs leading-relaxed text-muted-foreground">
            {[1, 2, 3].map((n) => (
              <li key={n} className="flex gap-3">
                <span className="mt-px grid h-5 w-5 shrink-0 place-items-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary">{n}</span>
                <span>{t(`profileTest.how${n}`)}</span>
              </li>
            ))}
          </ol>
        </Panel>
      </div>

      {analysis && (
        <div className="mt-5 space-y-5" aria-live="polite">
          <Panel
            title={t('profileTest.resultTitle', { profile: result.profile.title })}
            action={<>
              <Chip tone={analysis.summary.warn ? 'warn' : 'ok'}>{t('profileTest.summary', { warn: analysis.summary.warn, judged: analysis.summary.judged })}</Chip>
              <Button size="sm" variant="secondary" onClick={run} disabled={busy}>{t('profileTest.again')}</Button>
            </>}
          >
            {applied && (
              <p role="status" className="mb-4 rounded-md border border-success/30 bg-success/10 px-3 py-2 text-xs leading-relaxed text-success">
                {applied.restartNeeded ? t('profileTest.appliedRestart') : t('profileTest.applied')}
              </p>
            )}
            <ul className="divide-y divide-border">
              {analysis.checks.map((c) => {
                const Icon = ICON[c.status];
                const fix = c.status === 'warn' ? fixFor(c.id) : null;
                return (
                  <li key={c.id} className="flex flex-wrap items-start gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0">
                    <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', TONE[c.status])} aria-hidden="true" />
                    <div className="min-w-[14rem] flex-1">
                      <p className="text-sm font-medium text-foreground">{t(`profileTest.checks.${c.id}.name`)} <span className="sr-only">{t(`profileTest.status.${c.status}`)}</span></p>
                      <p className="mt-0.5 break-words text-xs leading-relaxed text-muted-foreground">{checkText(c)}</p>
                    </div>
                    {fix && (
                      <Button size="sm" variant="secondary" disabled={Boolean(denyEdit)} title={denyEdit || undefined} onClick={() => setConfirm({ kind: fix.kind })}>
                        <Wrench className="h-3.5 w-3.5" aria-hidden="true" />{fix.label}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
            {analysis.checks.some((c) => c.status === 'warn' && !fixFor(c.id) && (c.id === 'webrtc' || c.id === 'os' || c.id === 'headless')) && (
              <p className="mt-4 text-xs leading-relaxed text-muted-foreground">{t('profileTest.noFixNote')}</p>
            )}
          </Panel>

          <Panel title={t('profileTest.reportsTitle')} hint={t('profileTest.reportsHint')} action={
            <Button size="sm" variant="secondary" onClick={openFull} isLoading={opening}>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />{t('profileTest.openFull')}
            </Button>
          }>
            <div className="grid gap-x-8 gap-y-6 md:grid-cols-2">
              {groups.map((g) => (
                <section key={g.title} className="min-w-0">
                  <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{g.title}</h3>
                  <dl className="grid grid-cols-[minmax(6rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
                    {g.rows.map(([k, v]) => (
                      <div key={k} className="contents">
                        <dt className="text-muted-foreground">{k}</dt>
                        <dd className="break-words font-mono text-foreground [overflow-wrap:anywhere]">{v}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}
            </div>
          </Panel>
          <ReportBar prepare={prepareReport} ipToggle />
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirm)}
        title={confirm ? (confirm.kind === 'timezone' ? t('profileTest.confirm.titleTimezone') : t('profileTest.confirm.titleLanguages')) : ''}
        description={t('profileTest.confirm.description')}
        confirmLabel={t('profileTest.confirm.apply')}
        busy={applying}
        onConfirm={applyFix}
        onCancel={() => setConfirm(null)}
      >
        {confirmBody()}
      </ConfirmDialog>
    </ToolFrame>
  );
}
