import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Download, FileSpreadsheet, Info, Plus, Trash2, X } from 'lucide-react';
import ToolFrame, { Panel, Field, fieldCls, areaCls, CopyButton, Check2, Chip, downloadText } from '@/components/tools/ToolFrame.jsx';
import Button from '@/components/ui/Button.jsx';
import ReportBar from '@/components/tools/ReportBar.jsx';
import { prepareProfileCsv } from '@/lib/toolReports.mjs';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { usePermissions } from '@/lib/usePermissions.js';
import {
  COLUMNS, OS_VALUES, BROWSER_VALUES, PROTOCOL_VALUES, MAX_ROWS, MIN_DATA_ROWS, emptyRow, isRowEmpty, generateNames, fillColumn,
  parseProxyList, attachProxies, validateRows, buildCsv, pasteBlock
} from '../../../shared/tools/profile-csv-core.mjs';

const LISTS = { os: OS_VALUES, browser: BROWSER_VALUES, protocol: PROTOCOL_VALUES };
const starter = () => Array.from({ length: 5 }, emptyRow);
const WIDTH = { wide: 'min-w-[11rem]' };

export default function ProfileCsvPage() {
  const { t, i18n } = useTranslation('tools');
  const tEn = i18n.getFixedT('en', 'tools');
  const navigate = useNavigate();
  const denyCreate = usePermissions().deny('profiles.create');
  const [rows, setRows] = useState(starter);
  const [names, setNames] = useState({ prefix: 'Shop', start: 1, count: 10 });
  const [fill, setFill] = useState({ key: 'os', value: 'Windows', onlyEmpty: false });
  const [proxyText, setProxyText] = useState('');
  const [proxyProto, setProxyProto] = useState('HTTP');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const labels = COLUMNS.map((c) => t(`profileCsv.cols.${c.key}`));
  const filled = rows.filter((r) => !isRowEmpty(r)).length;
  const forImport = useMemo(() => validateRows(rows, { minRows: 1 }), [rows]);
  const forFile = useMemo(() => validateRows(rows), [rows]);
  const fileOk = forFile.errors.length === 0;
  const csv = useMemo(() => (forImport.errors.length === 0 ? buildCsv(rows) : ''), [rows, forImport]);
  const cellIssue = (n, key) => forImport.errors.some((e) => e.row === n && e.col === key) ? 'bad' : forImport.warnings.some((e) => e.row === n && e.col === key) ? 'warn' : '';

  // Edits a copy of the grid; the function may return a short note to show under the grid.
  const mutate = (fn) => { const next = rows.map((r) => ({ ...r })); const msg = fn(next); setRows(next); if (typeof msg === 'string') setNote(msg); };
  const setCell = (i, key, v) => { mutate((g) => { g[i][key] = v; return ''; }); };
  const addRows = (n) => mutate((g) => { for (let k = 0; k < n && g.length < MAX_ROWS; k += 1) g.push(emptyRow()); });
  const removeRow = (i) => mutate((g) => { g.splice(i, 1); if (!g.length) g.push(emptyRow()); });

  const onPaste = (e, i, c) => {
    const text = e.clipboardData && e.clipboardData.getData('text');
    if (!text || !/[\t\n]/.test(text.replace(/\n$/, ''))) return; // a plain value pastes as usual
    e.preventDefault();
    mutate((g) => { const r = pasteBlock(g, text, i, c, labels); return r.cut ? t('profileCsv.pasteCut', { max: MAX_ROWS }) : t('profileCsv.pasted', { count: r.rows }); });
  };

  const makeNames = () => {
    const list = generateNames({ prefix: names.prefix.trim() || 'Profile', start: names.start, count: names.count });
    mutate((g) => {
      // Fill the first rows without a title, then add rows; rows that have a title are kept.
      let at = 0;
      for (const title of list) {
        while (at < g.length && String(g[at].title || '').trim()) at += 1;
        if (at >= g.length) g.push(emptyRow());
        g[at].title = title; at += 1;
      }
      return t('profileCsv.namesMade', { count: list.length });
    });
  };

  const doFill = () => { mutate((g) => t('profileCsv.filled', { count: fillColumn(g.filter((r) => !isRowEmpty(r)), fill.key, fill.value, { onlyEmpty: fill.onlyEmpty }) })); };

  const doProxies = () => {
    const { proxies, rejects } = parseProxyList(proxyText);
    if (!proxies.length) { setNote(t('profileCsv.noProxies')); return; }
    mutate((g) => {
      const targets = g.filter((r) => !isRowEmpty(r));
      const r = attachProxies(targets.length ? targets : g, proxies, { defaultProtocol: proxyProto });
      return t('profileCsv.proxiesAttached', { rows: r.attached, proxies: proxies.length, bad: rejects.length });
    });
  };

  const importNow = async () => {
    setBusy(true); setError('');
    try {
      const preview = await softglazeApi.batch.previewProfilesFromText(csv);
      navigate('/batch-import', { state: { preview } });
    } catch (e) { setError((e && e.message) || t('common.failed')); }
    finally { setBusy(false); }
  };

  const issueText = (m) => {
    const key = m.code.startsWith('proxy_') ? `profileCsv.issue.proxy.${m.code.slice(6)}` : `profileCsv.issue.${m.code}`;
    return t(key, { ...m.params, defaultValue: m.code });
  };
  const issues = [...forImport.errors.map((m) => ({ ...m, bad: true })), ...forImport.warnings];

  return (
    <ToolFrame title={t('profileCsv.title')} description={t('profileCsv.description')}>
      <div className="grid items-start gap-5 lg:grid-cols-3">
        <Panel title={t('profileCsv.namesTitle')} hint={t('profileCsv.namesHint')}>
          <div className="grid grid-cols-3 gap-3">
            <Field label={t('profileCsv.prefix')} className="col-span-3"><input className={fieldCls} value={names.prefix} onChange={(e) => setNames((n) => ({ ...n, prefix: e.target.value }))} /></Field>
            <Field label={t('profileCsv.start')}><input className={fieldCls} type="number" value={names.start} onChange={(e) => setNames((n) => ({ ...n, start: e.target.value }))} /></Field>
            <Field label={t('profileCsv.count')}><input className={fieldCls} type="number" min="1" max={MAX_ROWS} value={names.count} onChange={(e) => setNames((n) => ({ ...n, count: e.target.value }))} /></Field>
            <div className="flex items-end"><Button size="sm" className="w-full" variant="secondary" onClick={makeNames}>{t('profileCsv.makeNames')}</Button></div>
          </div>
        </Panel>
        <Panel title={t('profileCsv.fillTitle')} hint={t('profileCsv.fillHint')}>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('profileCsv.fillColumn')}>
              <select className={fieldCls} value={fill.key} onChange={(e) => setFill((f) => ({ ...f, key: e.target.value, value: LISTS[COLUMNS.find((c) => c.key === e.target.value).list]?.[0] || '' }))}>
                {COLUMNS.filter((c) => c.key !== 'title').map((c) => <option key={c.key} value={c.key}>{t(`profileCsv.cols.${c.key}`)}</option>)}
              </select>
            </Field>
            <Field label={t('profileCsv.fillValue')}>
              {LISTS[COLUMNS.find((c) => c.key === fill.key).list] ? (
                <select className={fieldCls} value={fill.value} onChange={(e) => setFill((f) => ({ ...f, value: e.target.value }))}>{LISTS[COLUMNS.find((c) => c.key === fill.key).list].map((v) => <option key={v}>{v}</option>)}</select>
              ) : <input className={fieldCls} value={fill.value} onChange={(e) => setFill((f) => ({ ...f, value: e.target.value }))} />}
            </Field>
            <div className="col-span-2 flex flex-wrap items-center justify-between gap-3">
              <Check2 checked={fill.onlyEmpty} onChange={(v) => setFill((f) => ({ ...f, onlyEmpty: v }))}>{t('profileCsv.onlyEmpty')}</Check2>
              <Button size="sm" variant="secondary" onClick={doFill}>{t('profileCsv.fillApply')}</Button>
            </div>
          </div>
        </Panel>
        <Panel title={t('profileCsv.proxiesTitle')} hint={t('profileCsv.proxiesHint')}>
          <textarea className={`${areaCls} min-h-[5.5rem]`} value={proxyText} onChange={(e) => setProxyText(e.target.value)} placeholder="203.0.113.10:8080:user:pass" spellCheck={false} aria-label={t('profileCsv.proxiesTitle')} />
          <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
            <Field label={t('profileCsv.defaultProtocol')} className="w-32">
              <select className={fieldCls} value={proxyProto} onChange={(e) => setProxyProto(e.target.value)}>{PROTOCOL_VALUES.map((v) => <option key={v}>{v}</option>)}</select>
            </Field>
            <Button size="sm" variant="secondary" disabled={!proxyText.trim()} onClick={doProxies}>{t('profileCsv.attach')}</Button>
          </div>
        </Panel>
      </div>

      <Panel
        className="mt-5"
        title={t('profileCsv.gridTitle')}
        hint={t('profileCsv.gridHint')}
        bodyClassName="p-0"
        action={<>
          <Chip tone={filled ? 'ok' : 'neutral'}>{t('profileCsv.rowsCount', { count: filled })}</Chip>
          <Button size="sm" variant="ghost" onClick={() => addRows(5)} disabled={rows.length >= MAX_ROWS}><Plus className="h-3.5 w-3.5" aria-hidden="true" />{t('profileCsv.addRows')}</Button>
          <Button size="sm" variant="ghost" onClick={() => { setRows(starter()); setNote(''); }}><Trash2 className="h-3.5 w-3.5" aria-hidden="true" />{t('common.clear')}</Button>
        </>}
      >
        <div className="max-h-[26rem] overflow-auto">
          <table className="w-full border-separate border-spacing-0 text-xs">
            <thead className="sticky top-0 z-10 bg-secondary text-muted-foreground">
              <tr>
                <th scope="col" className="w-10 border-b border-border px-2 py-2 text-center font-medium">#</th>
                {COLUMNS.map((c) => <th key={c.key} scope="col" className={`border-b border-border px-2 py-2 text-start font-medium ${WIDTH[c.width] || 'min-w-[8rem]'}`}>{t(`profileCsv.cols.${c.key}`)}</th>)}
                <th scope="col" className="w-9 border-b border-border"><span className="sr-only">{t('profileCsv.removeRow')}</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i} className="group">
                  <td className="border-b border-border/60 px-2 text-center tabular-nums text-muted-foreground">{i + 1}</td>
                  {COLUMNS.map((c, ci) => {
                    const issue = cellIssue(i + 1, c.key);
                    const ring = issue === 'bad' ? 'ring-1 ring-inset ring-destructive' : issue === 'warn' ? 'ring-1 ring-inset ring-warning' : '';
                    const cls = `h-8 w-full bg-transparent px-2 text-xs text-foreground focus:bg-input-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary ${ring}`;
                    return (
                      <td key={c.key} className="border-b border-border/60 p-0">
                        {c.list ? (
                          <select className={cls} aria-label={`${t(`profileCsv.cols.${c.key}`)} ${i + 1}`} value={row[c.key]} onChange={(e) => setCell(i, c.key, e.target.value)}>
                            <option value="" />
                            {LISTS[c.list].map((v) => <option key={v} value={v}>{v}</option>)}
                          </select>
                        ) : (
                          <input className={cls} aria-label={`${t(`profileCsv.cols.${c.key}`)} ${i + 1}`} value={row[c.key]} spellCheck={false} onChange={(e) => setCell(i, c.key, e.target.value)} onPaste={(e) => onPaste(e, i, ci)} />
                        )}
                      </td>
                    );
                  })}
                  <td className="border-b border-border/60 text-center">
                    <button type="button" onClick={() => removeRow(i)} className="grid h-8 w-8 place-items-center rounded text-muted-foreground opacity-60 hover:bg-secondary hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary" aria-label={t('profileCsv.removeRowN', { n: i + 1 })}><X className="h-3.5 w-3.5" /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {note && <p role="status" className="border-t border-border px-5 py-2.5 text-xs text-muted-foreground">{note}</p>}
      </Panel>

      <div className="mt-5 grid items-start gap-5 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <Panel title={t('profileCsv.checkTitle')} action={issues.length ? <Chip tone={forImport.errors.length ? 'bad' : 'warn'}>{t('profileCsv.issuesCount', { count: issues.length })}</Chip> : <Chip tone={filled ? 'ok' : 'neutral'}>{filled ? t('profileCsv.allGood') : t('profileCsv.nothingYet')}</Chip>}>
          {issues.length === 0 ? (
            <p className="text-xs leading-relaxed text-muted-foreground">{filled ? t('profileCsv.allGoodBody') : t('profileCsv.nothingYetBody')}</p>
          ) : (
            <ul className="max-h-48 space-y-1.5 overflow-auto text-xs">
              {issues.slice(0, 80).map((m, i) => (
                <li key={i} className="flex gap-2 leading-snug">
                  {m.bad ? <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0 text-destructive" aria-hidden="true" /> : <Info className="mt-px h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />}
                  <span className="min-w-0 text-muted-foreground">{m.row > 0 && <span className="me-1.5 font-medium text-foreground">{t('profileCsv.rowN', { n: m.row })}</span>}{issueText(m)}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title={t('profileCsv.finishTitle')} hint={t('profileCsv.finishHint')}>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={forImport.errors.length > 0 || filled === 0 || Boolean(denyCreate)} title={denyCreate || undefined} isLoading={busy} onClick={importNow}>
              <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />{t('profileCsv.importNow')}
            </Button>
            <Button size="sm" variant="secondary" disabled={!csv || !fileOk} onClick={() => downloadText('softglaze-profiles.csv', `\uFEFF${csv}`, 'text/csv')}><Download className="h-3.5 w-3.5" aria-hidden="true" />{t('profileCsv.saveCsv')}</Button>
            <CopyButton text={csv} disabled={!csv} />
          </div>
          <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">{t('profileCsv.finishNote', { min: MIN_DATA_ROWS })}</p>
          {error && <p role="alert" className="mt-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p>}
        </Panel>
      </div>
      <ReportBar
        disabled={filled === 0}
        ipToggle
        prepare={(reveal) => prepareProfileCsv({
          title: 'SoftGlaze bulk profile table',
          summary: `${filled} profiles, ${forImport.errors.length} errors, ${forImport.warnings.length} warnings`,
          rows,
          issues: issues.map((m) => ({ code: m.code, row: m.row, bad: Boolean(m.bad), text: tEn(m.code.startsWith('proxy_') ? `profileCsv.issue.proxy.${m.code.slice(6)}` : `profileCsv.issue.${m.code}`, { ...m.params, defaultValue: m.code }) }))
        }, { revealIp: reveal })}
      />
    </ToolFrame>
  );
}
