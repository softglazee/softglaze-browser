import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Download, FileUp, Info, Trash2, Upload, Wand2 } from 'lucide-react';
import ToolFrame, { Panel, Field, fieldCls, areaCls, CopyButton, Check2, Chip, downloadText, readTextFile } from '@/components/tools/ToolFrame.jsx';
import ProfilePicker, { useToolProfiles } from '@/components/tools/ProfilePicker.jsx';
import ConfirmDialog from '@/components/tools/ConfirmDialog.jsx';
import ReportBar from '@/components/tools/ReportBar.jsx';
import { prepareCookieConverter } from '@/lib/toolReports.mjs';
import Button from '@/components/ui/Button.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { usePermissions } from '@/lib/usePermissions.js';
import { convertCookies, serialize, OUTPUT_FORMATS, EXAMPLE_NETSCAPE } from '../../../shared/tools/cookie-converter.mjs';

const EXT = { netscape: 'txt', json: 'json', softglaze: 'json', editthiscookie: 'json', header: 'txt' };

export default function CookieConverterPage() {
  const { t, i18n } = useTranslation('tools');
  const tEn = i18n.getFixedT('en', 'tools');
  const denyEdit = usePermissions().deny('profiles.edit');
  const [{ loading, profiles, running }] = useToolProfiles();
  const [text, setText] = useState('');
  const [output, setOutput] = useState('softglaze');
  const [domain, setDomain] = useState('');
  const [dropExpired, setDropExpired] = useState(false);
  const [profileId, setProfileId] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [importing, setImporting] = useState(false);
  const [done, setDone] = useState(null);
  const [error, setError] = useState('');
  const [fileError, setFileError] = useState('');
  const fileRef = useRef(null);

  const res = useMemo(() => convertCookies(text, { input: 'auto', output, domain, dropExpired }), [text, output, domain, dropExpired]);
  const count = res.cookies.length;
  const profile = profiles.find((p) => String(p.id) === String(profileId)) || null;
  const msgText = (m) => t(`cookieConverter.msg.${m.code}`, { ...m.params, defaultValue: m.code });
  const where = (m) => (m.line ? t('common.line', { n: m.line }) : m.index ? t('cookieConverter.item', { n: m.index }) : '');

  const onFile = async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    setFileError('');
    try { setText(await readTextFile(f)); setDone(null); }
    catch (err) { setFileError(err.message === 'too_large' ? t('common.fileTooLarge') : t('common.fileUnreadable')); }
  };

  const doImport = async () => {
    setImporting(true); setError('');
    try {
      // The app's own importer reads this JSON shape (cookie-converter.mjs toSoftglaze).
      const r = await softglazeApi.profiles.importCookies(Number(profileId), serialize(res.cookies, 'softglaze'), 'json');
      setDone({ imported: r.imported, parsed: r.parsed, profile: profile ? profile.title : '' });
      setConfirm(false);
    } catch (e) { setError((e && e.message) || t('common.failed')); setConfirm(false); }
    finally { setImporting(false); }
  };

  const problems = [...res.errors.map((m) => ({ ...m, bad: true })), ...res.warnings];
  const s = res.stats;
  return (
    <ToolFrame title={t('cookieConverter.title')} description={t('cookieConverter.description')}>
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel
          title={t('cookieConverter.inputTitle')}
          hint={t('cookieConverter.inputHint')}
          action={<>
            <Button size="sm" variant="ghost" onClick={() => { setText(EXAMPLE_NETSCAPE); setDone(null); }}><Wand2 className="h-3.5 w-3.5" aria-hidden="true" />{t('common.example')}</Button>
            <Button size="sm" variant="ghost" onClick={() => fileRef.current && fileRef.current.click()}><FileUp className="h-3.5 w-3.5" aria-hidden="true" />{t('common.chooseFile')}</Button>
            <Button size="sm" variant="ghost" disabled={!text} onClick={() => { setText(''); setDone(null); }}><Trash2 className="h-3.5 w-3.5" aria-hidden="true" />{t('common.clear')}</Button>
            <input ref={fileRef} type="file" accept=".txt,.json,.csv,text/*,application/json" className="sr-only" tabIndex={-1} onChange={onFile} aria-label={t('common.chooseFile')} />
          </>}
        >
          <textarea className={`${areaCls} min-h-[15rem]`} value={text} onChange={(e) => { setText(e.target.value); setDone(null); }} placeholder={t('cookieConverter.placeholder')} spellCheck={false} aria-label={t('cookieConverter.inputTitle')} />
          {fileError && <p role="alert" className="mt-2 text-xs text-destructive">{fileError}</p>}
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label={t('cookieConverter.output')}>
              <select className={fieldCls} value={output} onChange={(e) => setOutput(e.target.value)}>
                {OUTPUT_FORMATS.map((f) => <option key={f} value={f}>{t(`cookieConverter.formats.${f}`)}</option>)}
              </select>
            </Field>
            <Field label={t('cookieConverter.domain')} hint={t('cookieConverter.domainHint')}>
              <input className={fieldCls} value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="example.com" spellCheck={false} />
            </Field>
          </div>
          <div className="mt-4"><Check2 checked={dropExpired} onChange={setDropExpired}>{t('cookieConverter.dropExpired')}</Check2></div>
        </Panel>

        <Panel
          title={t('cookieConverter.outputTitle')}
          action={<>
            <CopyButton text={res.output} disabled={!res.output} />
            <Button size="sm" variant="secondary" disabled={!res.output} onClick={() => downloadText(`cookies.${EXT[output]}`, res.output, EXT[output] === 'json' ? 'application/json' : 'text/plain')}><Download className="h-3.5 w-3.5" aria-hidden="true" />{t('common.saveFile')}</Button>
          </>}
        >
          <textarea className={`${areaCls} min-h-[15rem]`} readOnly value={res.output} placeholder={t('cookieConverter.outputEmpty')} spellCheck={false} aria-label={t('cookieConverter.outputTitle')} />
          <div className="mt-3 flex flex-wrap gap-2" aria-live="polite">
            <Chip tone={count ? 'ok' : 'neutral'}>{t('cookieConverter.stats.output', { count })}</Chip>
            {s.inputFormat && <Chip>{t('cookieConverter.stats.format', { format: t(`cookieConverter.inputFormats.${s.inputFormat}`, { defaultValue: s.inputFormat }) })}</Chip>}
            {s.domains > 0 && <Chip>{t('cookieConverter.stats.domains', { count: s.domains })}</Chip>}
            {s.invalid > 0 && <Chip tone="bad">{t('cookieConverter.stats.invalid', { count: s.invalid })}</Chip>}
            {s.expiredKept > 0 && <Chip tone="warn">{t('cookieConverter.stats.expired', { count: s.expiredKept })}</Chip>}
          </div>
          {problems.length > 0 && (
            <details className="mt-3 rounded-md border border-border bg-secondary/40 px-3 py-2 text-xs" open={res.errors.length > 0 && count === 0}>
              <summary className="cursor-pointer font-medium text-foreground">{t('cookieConverter.problems', { count: problems.length })}</summary>
              <ul className="mt-2 max-h-40 space-y-1 overflow-auto">
                {problems.slice(0, 60).map((m, i) => (
                  <li key={i} className="flex gap-2 leading-snug">
                    {m.bad ? <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0 text-destructive" aria-hidden="true" /> : <Info className="mt-px h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />}
                    <span className="min-w-0 text-muted-foreground">{where(m) && <span className="me-1.5 font-medium text-foreground">{where(m)}</span>}{msgText(m)}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Panel>
      </div>

      <Panel className="mt-5" title={t('cookieConverter.importTitle')} hint={t('cookieConverter.importHint')}>
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="space-y-4">
            {loading ? <p className="text-xs text-muted-foreground">{t('common.loading')}</p>
              : <ProfilePicker value={profileId} onChange={(v) => { setProfileId(v); setDone(null); setError(''); }} profiles={profiles} running={running} chromiumOnly />}
            <div className="flex flex-wrap items-center gap-3">
              <Button size="sm" disabled={!profileId || count === 0 || Boolean(denyEdit)} title={denyEdit || undefined} onClick={() => setConfirm(true)}>
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />{t('cookieConverter.importButton')}
              </Button>
              <span className="text-xs text-muted-foreground">{count ? t('cookieConverter.readyCount', { count }) : t('cookieConverter.nothingToImport')}</span>
            </div>
            {done && <p role="status" className="rounded-md border border-success/30 bg-success/10 px-3 py-2 text-xs leading-relaxed text-success">{t('cookieConverter.imported', { count: done.imported, profile: done.profile })}</p>}
            {error && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs leading-relaxed text-destructive">{error}</p>}
          </div>
          <div className="space-y-2 rounded-lg border border-border bg-secondary/40 p-4 text-xs leading-relaxed text-muted-foreground">
            <p className="font-medium text-foreground">{t('cookieConverter.firefoxTitle')}</p>
            <p>{t('cookieConverter.firefoxBody')}</p>
            <p>{t('cookieConverter.runningNote')}</p>
          </div>
        </div>
      </Panel>

      <ReportBar
        disabled={!text.trim()}
        prepare={() => prepareCookieConverter({
          title: 'SoftGlaze cookie conversion',
          summary: `${count} cookies out, ${s.invalid} unreadable`,
          stats: s, outputFormat: output, cookies: res.cookies,
          messages: problems.map((m) => ({ code: m.code, bad: Boolean(m.bad), where: m.line ? `Line ${m.line}` : m.index ? `Item ${m.index}` : '', text: tEn(`cookieConverter.msg.${m.code}`, { ...m.params, defaultValue: m.code }) }))
        })}
      />

      <ConfirmDialog
        open={confirm}
        title={t('cookieConverter.confirmTitle', { count })}
        description={t('cookieConverter.confirmBody', { profile: profile ? profile.title : '' })}
        confirmLabel={t('cookieConverter.confirmButton')}
        busy={importing}
        onConfirm={doImport}
        onCancel={() => setConfirm(false)}
      />
    </ToolFrame>
  );
}
