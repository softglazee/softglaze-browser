import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { FolderSync, ShieldCheck, AlertTriangle, KeyRound, Terminal, CheckCircle2, Loader2, Globe2 } from 'lucide-react';
import { softglazeApi } from '@/lib/softglazeApi.js';

// Ids mirror src/main/migrationService.js; user-facing copy resolves through the *Key i18n fields.
const PLATFORMS = [
  { id: 'dolphin', label: 'Dolphin{anty}', placeholderKey: 'migration.platforms.dolphin.placeholder', instructionsUrl: 'https://dolphin-anty.com/docs/basic-templates-api/', warningKey: 'migration.platforms.dolphin.warning' },
  { id: 'gologin', label: 'GoLogin', placeholderKey: 'migration.platforms.gologin.placeholder', instructionsUrl: 'https://gologin.com/docs/api-reference/quick-start' },
  { id: 'multilogin', label: 'Multilogin', placeholderKey: 'migration.platforms.multilogin.placeholder', instructionsUrl: 'https://documentation.multilogin.com/docs/quick-start-guide' },
  { id: 'adspower', label: 'AdsPower', placeholderKey: 'migration.platforms.adspower.placeholder', instructionsUrl: 'https://localapi-doc-en.adspower.com/' },
  { id: 'ixbrowser', label: 'ixBrowser', placeholderKey: 'migration.platforms.ixbrowser.placeholder', instructionsUrl: 'https://ixbrowser.com/', tokenOptional: true },
  { id: 'morelogin', label: 'MoreLogin', placeholderKey: 'migration.platforms.morelogin.placeholder', instructionsUrl: 'https://guide.morelogin.com/api-reference/local-api', tokenOptional: true },
  { id: 'octo', label: 'Octo Browser', placeholderKey: 'migration.platforms.octo.placeholder', instructionsUrl: 'https://docs.octobrowser.net/api/profiles.md' },
  { id: 'incogniton', label: 'Incogniton', placeholderKey: 'migration.platforms.incogniton.placeholder', instructionsUrl: 'https://api-docs.incogniton.com/', tokenOptional: true },
  { id: 'kameleo', label: 'Kameleo', placeholderKey: 'migration.platforms.kameleo.placeholder', instructionsUrl: 'https://developer.kameleo.io/', tokenOptional: true },
  { id: 'undetectable', label: 'Undetectable.io', placeholderKey: 'migration.platforms.undetectable.placeholder', instructionsUrl: 'https://api-docs.undetectable.io/', tokenOptional: true }
];

const LEVEL_CLASS = {
  info: 'text-foreground/70',
  success: 'text-emerald-400',
  warn: 'text-amber-400',
  error: 'text-red-400'
};

export default function MigrationSettings() {
  const { t } = useTranslation('cmpSettingsA');
  const { t: tTools } = useTranslation('tools');
  const [me, setMe] = useState(undefined); // undefined = loading
  const [platformId, setPlatformId] = useState('dolphin');
  const [token, setToken] = useState('');
  const [includeCookies, setIncludeCookies] = useState(true);
  const [running, setRunning] = useState(false);
  const [log, setLog] = useState([]); // { level, message }
  const [summary, setSummary] = useState(null);
  const [err, setErr] = useState('');
  const logRef = useRef(null);

  // Owner / Super Admin only (single-user mode counts as the owner). Sub-members
  // (admin/manager/operator) never see or call the migration tool.
  const allowed = me !== undefined && (!me || me.role === 'OWNER' || me.role === 'SUPER_ADMIN');
  const platform = PLATFORMS.find((p) => p.id === platformId) || PLATFORMS[0];
  const platformPlaceholder = t(platform.placeholderKey);
  const platformWarning = platform.warningKey ? t(platform.warningKey) : null;

  useEffect(() => {
    softglazeApi.members.current().then((m) => setMe(m || null)).catch(() => setMe(null));
  }, []);

  // Live progress stream from the main process -> terminal log.
  useEffect(() => {
    if (!allowed) return undefined;
    const unsubscribe = softglazeApi.migration.onProgress((data) => {
      if (!data || !data.message) return;
      setLog((prev) => [...prev, { level: data.level || 'info', message: data.message }]);
      if (data.phase === 'done') setSummary({ created: data.created, total: data.total, proxies: data.proxies, errors: data.errors });
    });
    return unsubscribe;
  }, [allowed]);

  // Keep the terminal scrolled to the latest line.
  useEffect(() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [log]);

  if (me === undefined) return null;
  if (!allowed) return null;

  async function startTransfer() {
    if (running) return;
    setErr('');
    setSummary(null);
    if (!token.trim() && !platform.tokenOptional) { setErr(t('migration.errors.tokenRequired', { platform: platform.label, placeholder: platformPlaceholder })); return; }
    setLog([]);
    setRunning(true);
    try {
      await softglazeApi.migration.startTransfer({ platform: platformId, token: token.trim(), includeCookies });
    } catch (e) {
      setErr(e.message || t('migration.errors.transferFailed'));
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="rounded-xl bg-card border border-border p-5">
      <div className="flex items-center gap-3 mb-1">
        <span className="w-10 h-10 rounded-lg grid place-items-center shrink-0 bg-sky-500/12 border border-sky-500/20">
          <FolderSync className="w-5 h-5 text-sky-400" />
        </span>
        <div>
          <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
            {t('migration.title')}
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-violet-500/12 text-violet-300 border border-violet-500/20">
              <ShieldCheck className="w-3 h-3" /> {t('migration.ownerOnly')}
            </span>
          </h3>
          <p className="text-xs text-muted-foreground">{t('migration.description')}</p>
        </div>
      </div>

      {err && <div className="mt-3 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-[12px] text-red-400">{err}</div>}

      <div className="mt-4 space-y-5">
        <div className="rounded-xl border border-border bg-elevated/50 p-4">
          <span className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground">{t('migration.sourcePlatform')}</span>
          <div className="mt-2 flex flex-wrap gap-2">
            {PLATFORMS.map((p) => {
              const active = p.id === platformId;
              return (
                <button
                  key={p.id}
                  type="button"
                  disabled={running}
                  onClick={() => { setPlatformId(p.id); setErr(''); }}
                  className={`h-9 px-3.5 rounded-lg text-[13px] font-medium border transition disabled:opacity-50 ${active
                    ? 'bg-primary/15 border-primary/50 text-foreground'
                    : 'bg-input-background border-border text-muted-foreground hover:border-muted-dark hover:text-foreground'}`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Dolphin free-plan cookie warning */}
        {platformWarning && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <p className="text-[12px] text-amber-300">
                <span className="font-medium">{t('migration.noteLabel')}</span> {platformWarning}{' '}
                <a href={platform.instructionsUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline decoration-amber-400/50 hover:text-amber-200">
                  <Globe2 className="w-3 h-3" /> {t('migration.instructions')}
                </a>
              </p>
            </div>
          </div>
        )}

        <div className="rounded-xl border border-border bg-elevated/50 p-4">
          <div className="flex items-center gap-2 mb-3">
            <KeyRound className="w-4 h-4 text-muted-foreground" />
            <span className="text-[13px] font-semibold text-foreground">{t('migration.tokenSectionTitle', { platform: platform.label })}</span>
            {!platformWarning && (
              <a href={platform.instructionsUrl} target="_blank" rel="noreferrer" className="ms-auto text-[11px] font-medium text-muted-foreground hover:text-foreground inline-flex items-center gap-1">
                <Globe2 className="w-3 h-3" /> {t('migration.instructions')}
              </a>
            )}
          </div>

          {/* Token and button side by side from the sm breakpoint; stacked on a narrow window, where the
              button text does not fit beside the field. */}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') startTransfer(); }}
              placeholder={platformPlaceholder}
              autoComplete="off"
              spellCheck={false}
              disabled={running}
              className="w-full min-w-0 sm:w-auto sm:flex-1 h-9 bg-input-background border border-border rounded-lg px-3 text-[13px] text-foreground outline-none focus:border-primary disabled:opacity-50 font-mono"
            />
            <button
              onClick={startTransfer}
              disabled={running || (!token.trim() && !platform.tokenOptional)}
              className="shrink-0 h-9 px-4 rounded-lg text-[13px] font-semibold text-white bg-gradient-to-br from-sky-500 to-indigo-600 hover:from-sky-400 hover:to-indigo-500 disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <FolderSync className="w-4 h-4" />}
              {running ? t('migration.transferring') : t('migration.startTransfer')}
            </button>
          </div>
          <label className="mt-3 flex items-start gap-2 text-[12px] text-foreground cursor-pointer">
            <input
              type="checkbox"
              checked={includeCookies}
              onChange={(e) => setIncludeCookies(e.target.checked)}
              disabled={running}
              className="mt-0.5 shrink-0"
            />
            <span>
              {t('migration.includeCookies')}
              <span className="block text-[11px] text-muted-foreground">{t('migration.cookiesHint')}</span>
            </span>
          </label>
          <p className="mt-2 text-[11px] text-muted-foreground">
            {t('migration.tokenFootnote')}
          </p>
          <p className="mt-2 text-[11px] text-muted-foreground">
            {t('migration.cookieFileHint')}{' '}
            <Link to="/tools/cookie-converter" className="font-medium text-foreground underline decoration-border hover:decoration-foreground">{tTools('cookieConverter.title')}</Link>
          </p>
        </div>

        {(log.length > 0 || running) && (
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground inline-flex items-center gap-1.5">
                <Terminal className="w-3 h-3" /> {t('migration.log.title')}
              </span>
              {summary && (
                <span className="text-[11px] font-medium text-emerald-400 inline-flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" /> {t('migration.log.imported', { created: summary.created, total: summary.total })}{summary.errors ? ` · ${t('migration.log.errors', { count: summary.errors })}` : ''}
                </span>
              )}
            </div>
            <div ref={logRef} className="rounded-lg bg-[#0b0f17] border border-border p-3 font-mono text-[11.5px] leading-relaxed h-44 overflow-y-auto whitespace-pre-wrap">
              {log.length === 0 ? (
                <span className="text-muted-foreground">{t('migration.log.waiting')}</span>
              ) : log.map((line, i) => (
                <div key={i} className={LEVEL_CLASS[line.level] || LEVEL_CLASS.info}>{line.message}</div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
