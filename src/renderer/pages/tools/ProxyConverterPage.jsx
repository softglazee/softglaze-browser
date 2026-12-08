import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Download, FileUp, ListPlus, Trash2, Wand2 } from 'lucide-react';
import ToolFrame, { Panel, Field, fieldCls, areaCls, CopyButton, Check2, Chip, downloadText, readTextFile } from '@/components/tools/ToolFrame.jsx';
import ConfirmDialog from '@/components/tools/ConfirmDialog.jsx';
import ReportBar from '@/components/tools/ReportBar.jsx';
import { prepareProxyConverter } from '@/lib/toolReports.mjs';
import Button from '@/components/ui/Button.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { usePermissions } from '@/lib/usePermissions.js';
import { convert, DEFAULTS, EXAMPLE, FORMATS, PROTOCOLS } from '../../../shared/tools/proxy-converter.mjs';

const KEEP = ''; // "keep each line's own protocol"
const APP_TYPE = { http: 'HTTP', https: 'HTTPS', socks4: 'SOCKS4', socks4a: 'SOCKS4', socks5: 'SOCKS5', socks5h: 'SOCKS5' };
const poolKey = (type, host, port, user) => [type, String(host).toLowerCase(), port, user || ''].join('|');

export default function ProxyConverterPage() {
  const { t } = useTranslation('tools');
  const denyManage = usePermissions().deny('proxies.manage');
  const [text, setText] = useState('');
  const [opts, setOpts] = useState({ ...DEFAULTS });
  const [pool, setPool] = useState(null); // Set of keys, null until loaded
  const [skipInPool, setSkipInPool] = useState(true);
  const [confirm, setConfirm] = useState(false);
  const [adding, setAdding] = useState(false);
  const [outcome, setOutcome] = useState(null);
  const [addError, setAddError] = useState('');
  const [fileError, setFileError] = useState('');
  const fileRef = useRef(null);
  const set = (k, v) => setOpts((o) => ({ ...o, [k]: v }));

  const res = useMemo(() => convert(text, opts), [text, opts]);
  const readable = res.rows.length;

  // The pool is read once so the preview can tell which lines are already in it (address and login; passwords are
  // masked in the window, so the app itself still skips exact duplicates when adding).
  useEffect(() => {
    let live = true;
    softglazeApi.proxies.list({ scope: 'all' }).then((rows) => {
      if (!live) return;
      setPool(new Set((Array.isArray(rows) ? rows : []).map((p) => poolKey(String(p.type).toUpperCase(), p.host, p.port, p.username))));
    }).catch(() => { if (live) setPool(new Set()); });
    return () => { live = false; };
  }, [outcome]);

  const candidates = useMemo(() => res.rows.map((r) => ({
    ...r,
    type: APP_TYPE[r.protocol] || 'HTTP',
    inPool: Boolean(pool && pool.has(poolKey(APP_TYPE[r.protocol] || 'HTTP', r.host, r.port, r.username)))
  })), [res.rows, pool]);
  const inPoolCount = candidates.filter((c) => c.inPool).length;
  const toAdd = skipInPool ? candidates.filter((c) => !c.inPool) : candidates;

  const onFile = async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    setFileError('');
    try { setText(await readTextFile(f)); setOutcome(null); }
    catch (err) { setFileError(err.message === 'too_large' ? t('common.fileTooLarge') : t('common.fileUnreadable')); }
  };

  const add = async () => {
    setAdding(true); setAddError('');
    try {
      const r = await softglazeApi.proxies.batchAdd({ items: toAdd.map((c) => ({ type: c.type, host: c.host, port: c.port, username: c.username || null, password: c.password || null })) });
      setOutcome({ created: r.created.length, duplicates: r.skipped.filter((s) => s.reason === 'DUPLICATE').length, quota: r.skipped.filter((s) => s.reason === 'QUOTA').length, errors: r.errors.length });
      setConfirm(false);
    } catch (e) { setAddError((e && e.message) || t('common.failed')); setConfirm(false); }
    finally { setAdding(false); }
  };

  const reasonText = (code) => t(`proxyConverter.reason.${code}`, { defaultValue: code });
  const mask = (p) => (p ? '•'.repeat(Math.min(8, p.length)) : '');
  const preview = toAdd.slice(0, 6);

  const counts = res.counts;
  return (
    <ToolFrame title={t('proxyConverter.title')} description={t('proxyConverter.description')}>
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel
          title={t('proxyConverter.inputTitle')}
          hint={t('proxyConverter.inputHint')}
          action={<>
            <Button size="sm" variant="ghost" onClick={() => { setText(EXAMPLE); setOutcome(null); }}><Wand2 className="h-3.5 w-3.5" aria-hidden="true" />{t('common.example')}</Button>
            <Button size="sm" variant="ghost" onClick={() => fileRef.current && fileRef.current.click()}><FileUp className="h-3.5 w-3.5" aria-hidden="true" />{t('common.chooseFile')}</Button>
            <Button size="sm" variant="ghost" disabled={!text} onClick={() => { setText(''); setOutcome(null); }}><Trash2 className="h-3.5 w-3.5" aria-hidden="true" />{t('common.clear')}</Button>
            <input ref={fileRef} type="file" accept=".txt,.csv,.json,.list,text/*" className="sr-only" tabIndex={-1} onChange={onFile} aria-label={t('common.chooseFile')} />
          </>}
        >
          <textarea
            className={`${areaCls} min-h-[17rem]`}
            value={text}
            onChange={(e) => { setText(e.target.value); setOutcome(null); }}
            placeholder={t('proxyConverter.placeholder')}
            spellCheck={false}
            aria-label={t('proxyConverter.inputTitle')}
          />
          {fileError && <p role="alert" className="mt-2 text-xs text-destructive">{fileError}</p>}
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label={t('proxyConverter.format')}>
              <select className={fieldCls} value={opts.format} onChange={(e) => set('format', e.target.value)}>
                {FORMATS.map((f) => <option key={f} value={f}>{t(`proxyConverter.formats.${f}`)}</option>)}
              </select>
            </Field>
            <Field label={t('proxyConverter.defaultProtocol')} hint={t('proxyConverter.defaultProtocolHint')}>
              <select className={fieldCls} value={opts.defaultProtocol} onChange={(e) => set('defaultProtocol', e.target.value)}>
                {PROTOCOLS.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </Field>
            <Field label={t('proxyConverter.forceProtocol')}>
              <select className={fieldCls} value={opts.forceProtocol} onChange={(e) => set('forceProtocol', e.target.value)}>
                <option value={KEEP}>{t('proxyConverter.keepOwn')}</option>
                {PROTOCOLS.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </Field>
            <Field label={t('proxyConverter.sort')}>
              <select className={fieldCls} value={opts.sort} onChange={(e) => set('sort', e.target.value)}>
                <option value="">{t('proxyConverter.sortNone')}</option>
                <option value="host">{t('proxyConverter.sortHost')}</option>
                <option value="port">{t('proxyConverter.sortPort')}</option>
                <option value="protocol">{t('proxyConverter.sortProtocol')}</option>
              </select>
            </Field>
          </div>
          <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2">
            <Check2 checked={opts.dedupe} onChange={(v) => set('dedupe', v)}>{t('proxyConverter.dedupe')}</Check2>
            <Check2 checked={opts.prefixScheme} onChange={(v) => set('prefixScheme', v)}>{t('proxyConverter.prefixScheme')}</Check2>
          </div>
        </Panel>

        <Panel
          title={t('proxyConverter.outputTitle')}
          action={<>
            <CopyButton text={res.text} disabled={!res.text} />
            <Button size="sm" variant="secondary" disabled={!res.text} onClick={() => downloadText(`proxies.${res.ext}`, res.text, res.mime)}><Download className="h-3.5 w-3.5" aria-hidden="true" />{t('common.saveFile')}</Button>
          </>}
        >
          <textarea className={`${areaCls} min-h-[17rem]`} readOnly value={res.text} placeholder={t('proxyConverter.outputEmpty')} spellCheck={false} aria-label={t('proxyConverter.outputTitle')} />
          <div className="mt-3 flex flex-wrap gap-2" aria-live="polite">
            <Chip tone={readable ? 'ok' : 'neutral'}>{t('proxyConverter.counts.output', { count: counts.output })}</Chip>
            <Chip>{t('proxyConverter.counts.read', { count: counts.total })}</Chip>
            {counts.duplicates > 0 && <Chip tone="warn">{t('proxyConverter.counts.duplicates', { count: counts.duplicates })}</Chip>}
            {counts.skipped > 0 && <Chip tone="bad">{t('proxyConverter.counts.skipped', { count: counts.skipped })}</Chip>}
            {counts.noCredentials > 0 && <Chip tone="warn">{t('proxyConverter.counts.noLogin', { count: counts.noCredentials })}</Chip>}
          </div>
          {res.errors.length > 0 && (
            <details className="mt-3 rounded-md border border-border bg-secondary/40 px-3 py-2 text-xs">
              <summary className="cursor-pointer font-medium text-foreground">{t('proxyConverter.unreadable', { count: res.errors.length })}</summary>
              <ul className="mt-2 max-h-40 space-y-1 overflow-auto">
                {res.errors.slice(0, 50).map((er) => (
                  <li key={er.line} className="flex gap-2 text-muted-foreground"><span className="shrink-0 tabular-nums">{t('common.line', { n: er.line })}</span><span className="min-w-0 break-all font-mono">{er.text}</span><span className="shrink-0 text-destructive">{reasonText(er.reason)}</span></li>
                ))}
              </ul>
            </details>
          )}
        </Panel>
      </div>

      <Panel
        className="mt-5"
        title={t('proxyConverter.poolTitle')}
        hint={t('proxyConverter.poolHint')}
        action={<Link to="/proxies" className="text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">{t('proxyConverter.openPool')}</Link>}
      >
        {readable === 0 ? (
          <p className="text-xs text-muted-foreground">{t('proxyConverter.poolEmpty')}</p>
        ) : (
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <div className="min-w-0 overflow-x-auto rounded-md border border-border">
              <table className="w-full min-w-[26rem] text-xs">
                <thead className="bg-secondary/60 text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-3 py-2 text-start font-medium">{t('proxyConverter.col.type')}</th>
                    <th scope="col" className="px-3 py-2 text-start font-medium">{t('proxyConverter.col.address')}</th>
                    <th scope="col" className="px-3 py-2 text-start font-medium">{t('proxyConverter.col.login')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border font-mono">
                  {preview.map((c, i) => (
                    <tr key={i}>
                      <td className="px-3 py-1.5">{c.type}</td>
                      <td className="px-3 py-1.5 break-all">{c.host}:{c.port}</td>
                      <td className="px-3 py-1.5 break-all">{c.username ? `${c.username}${c.password ? ` / ${mask(c.password)}` : ''}` : t('proxyConverter.noLogin')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {toAdd.length > preview.length && <p className="border-t border-border px-3 py-2 text-[11px] text-muted-foreground">{t('proxyConverter.more', { count: toAdd.length - preview.length })}</p>}
            </div>
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2">
                <Chip tone={toAdd.length ? 'ok' : 'neutral'}>{t('proxyConverter.willAdd', { count: toAdd.length })}</Chip>
                {pool && inPoolCount > 0 && <Chip tone="warn">{t('proxyConverter.alreadyIn', { count: inPoolCount })}</Chip>}
              </div>
              {pool && inPoolCount > 0 && (
                <Check2 checked={skipInPool} onChange={setSkipInPool}>{t('proxyConverter.skipInPool')}</Check2>
              )}
              <p className="text-[11px] leading-relaxed text-muted-foreground">{t('proxyConverter.poolNote')}</p>
              <Button size="sm" disabled={toAdd.length === 0 || Boolean(denyManage)} title={denyManage || undefined} onClick={() => setConfirm(true)}>
                <ListPlus className="h-3.5 w-3.5" aria-hidden="true" />{t('proxyConverter.addButton', { count: toAdd.length })}
              </Button>
              {outcome && (
                <p role="status" className="rounded-md border border-success/30 bg-success/10 px-3 py-2 text-xs leading-relaxed text-success">
                  {t('proxyConverter.done', { created: outcome.created, duplicates: outcome.duplicates, errors: outcome.errors + outcome.quota })}
                </p>
              )}
              {addError && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">{addError}</p>}
            </div>
          </div>
        )}
      </Panel>

      <ReportBar
        disabled={!text.trim()}
        ipToggle
        prepare={(reveal) => prepareProxyConverter({
          title: 'SoftGlaze proxy list conversion',
          summary: `${counts.output} proxies out of ${counts.total} lines read`,
          counts, format: opts.format, rows: res.rows, errors: res.errors.map((e) => ({ line: e.line, reason: e.reason })),
          poolSummary: [['Ready to add', toAdd.length], ['Look like pool entries', inPoolCount]]
        }, { revealIp: reveal })}
      />

      <ConfirmDialog
        open={confirm}
        title={t('proxyConverter.confirmTitle')}
        description={t('proxyConverter.confirmBody', { count: toAdd.length })}
        confirmLabel={t('proxyConverter.confirmButton', { count: toAdd.length })}
        busy={adding}
        onConfirm={add}
        onCancel={() => setConfirm(false)}
      />
    </ToolFrame>
  );
}
