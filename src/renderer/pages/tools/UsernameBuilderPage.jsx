import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, FileUp, Save, Trash2, Upload, Wand2 } from 'lucide-react';
import ToolFrame, { Panel, Field, fieldCls, areaCls, CopyButton, Chip, downloadText, readTextFile } from '@/components/tools/ToolFrame.jsx';
import ReportBar from '@/components/tools/ReportBar.jsx';
import ProviderBuilder from '@/components/tools/ProviderBuilder.jsx';
import { PROVIDERS, PROVIDER_BY_ID } from '../../../shared/tools/username-providers.mjs';
import Combobox from '@/components/ui/Combobox.jsx';
import Button from '@/components/ui/Button.jsx';
import { countryName } from '@/lib/countries.mjs';
import { prepareUsernameBuilder } from '@/lib/toolReports.mjs';
import {
  PLACEHOLDERS, CHARSETS, CASES, FORMATS, DEFAULT_TEMPLATE, MAX_COUNT, buildBatch, checkTemplate, detectTemplate, formatRow,
  exportTemplates, importTemplates, upsertTemplate, cleanSaved
} from '../../../shared/tools/username-template.mjs';
import tzData from '../../../shared/tools/timezone-matcher.data.json';

const KEY = 'sg.tools.usernameTemplates';
const load = () => { try { const r = importTemplates(localStorage.getItem(KEY) || ''); return r.templates || []; } catch (e) { return []; } };
const persist = (list) => { try { localStorage.setItem(KEY, exportTemplates(list)); } catch (e) { /* storage blocked: kept for this session only */ } };

export default function UsernameBuilderPage() {
  const { t, i18n } = useTranslation('tools');
  const tEn = i18n.getFixedT('en', 'tools');
  const lang = i18n.language;
  const [prov, setProv] = useState('custom');
  const [saved, setSaved] = useState(load);
  const [pick, setPick] = useState('');
  const [name, setName] = useState('');
  const [template, setTemplate] = useState(DEFAULT_TEMPLATE);
  const [f, setF] = useState({ user: '', country: 'us', state: '', city: '', zone: '', minutes: '10', codeCase: 'lower', sessionLength: 8, charset: 'alnum', count: 10, host: '', port: '', protocol: 'http', password: '', format: 'hostportuserpass' });
  const [example, setExample] = useState('');
  const [note, setNote] = useState('');
  const fileRef = useRef(null);
  const set = (k, v) => setF((s) => ({ ...s, [k]: v }));
  useEffect(() => { persist(saved); }, [saved]);

  const countries = useMemo(() => {
    const c = new Intl.Collator(lang);
    return Object.keys(tzData.c).map((code) => ({ value: code.toLowerCase(), label: `${countryName(code, lang)} (${code})` })).sort((a, b) => c.compare(a.label, b.label));
  }, [lang]);

  const problems = useMemo(() => checkTemplate(template), [template]);
  const batch = useMemo(() => buildBatch({ ...f, template }), [f, template]);
  const rows = batch.rows;
  const text = rows.map((r) => formatRow(r, f.format)).join('\n');
  const detected = useMemo(() => detectTemplate(example, { country: f.country, user: f.user }), [example, f.country, f.user]);
  const problemText = (p) => t(`username.problem.${p.code}`, { name: p.name || '' });

  const applyDetected = () => {
    setTemplate(detected.template);
    setF((s) => ({ ...s, user: detected.user || s.user, country: (detected.values.country || s.country || '').toLowerCase(), state: detected.values.state || s.state, city: detected.values.city || s.city, zone: detected.values.zone || s.zone, minutes: detected.values.minutes || s.minutes }));
    setNote(t('username.detectedApplied'));
  };
  const insert = (name) => setTemplate((x) => `${x}${x && !/[-_.:]$/.test(x) ? '-' : ''}{${name}}`);

  const saveCurrent = () => {
    const c = cleanSaved({ name: name.trim() || t('username.untitled'), template, codeCase: f.codeCase, sessionLength: f.sessionLength, charset: f.charset, host: f.host, port: f.port, protocol: f.protocol });
    if (!c) return;
    setSaved((l) => upsertTemplate(l, c)); setPick(c.name); setName(c.name); setNote(t('username.saved', { name: c.name }));
  };
  const useSaved = (n) => {
    setPick(n);
    const s = saved.find((x) => x.name === n);
    if (!s) return;
    setName(s.name); setTemplate(s.template);
    setF((x) => ({ ...x, codeCase: s.codeCase, sessionLength: s.sessionLength, charset: s.charset, host: s.host, port: s.port, protocol: s.protocol }));
  };
  const remove = () => { setSaved((l) => l.filter((x) => x.name !== pick)); setPick(''); setNote(t('username.removed')); };
  const onImport = async (e) => {
    const file = e.target.files && e.target.files[0]; e.target.value = '';
    if (!file) return;
    try {
      const r = importTemplates(await readTextFile(file, 1024 * 1024));
      if (r.error) { setNote(t(`username.importError.${r.error}`)); return; }
      setSaved((l) => r.templates.reduce((acc, x) => upsertTemplate(acc, x), l));
      setNote(t('username.imported', { count: r.templates.length, skipped: r.skipped }));
    } catch (err) { setNote(t('common.fileUnreadable')); }
  };

  const providerOptions = [{ value: 'custom', label: t('username.customProvider') }, ...PROVIDERS.map((p) => ({ value: p.id, label: p.name }))];
  return (
    <ToolFrame title={t('username.title')} description={t('username.description')} privacy={t('username.privacy')}>
      <Panel title={t('username.providerLabel')} className="mb-5">
        <div className="max-w-md">
          <Combobox value={prov} onChange={setProv} options={providerOptions} label={t('username.providerLabel')} placeholder={t('username.customProvider')} />
        </div>
      </Panel>
      {prov !== 'custom' ? <ProviderBuilder key={prov} spec={PROVIDER_BY_ID[prov]} /> : (<>
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title={t('username.templateTitle')} hint={t('username.templateHint')}>
          <div className="space-y-4">
            <Field label={t('username.template')}>
              <input className={`${fieldCls} font-mono`} value={template} onChange={(e) => setTemplate(e.target.value)} spellCheck={false} aria-invalid={problems.length > 0} />
            </Field>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('username.insert')}>
              {PLACEHOLDERS.map((p) => (
                <button key={p} type="button" onClick={() => insert(p)} className="rounded-md border border-border bg-secondary px-2 py-1 font-mono text-[11px] text-secondary-foreground hover:bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">{`{${p}}`}</button>
              ))}
            </div>
            {problems.length > 0 && <ul role="alert" className="space-y-1 text-xs text-destructive">{problems.map((p, i) => <li key={i}>{problemText(p)}</li>)}</ul>}

            <div className="rounded-lg border border-border bg-secondary/40 p-3">
              <Field label={t('username.example')} hint={t('username.exampleHint')}>
                <input className={`${fieldCls} font-mono`} value={example} onChange={(e) => setExample(e.target.value)} placeholder="cust123-country-us-session-ab12cd34-lifetime-10" spellCheck={false} />
              </Field>
              {example.trim() && (
                <div className="mt-3 flex flex-wrap items-center gap-2 text-xs" aria-live="polite">
                  {detected.template ? (<>
                    <span className="font-mono text-foreground break-all">{detected.template}</span>
                    {detected.found.map((n) => <Chip key={n} tone="ok">{n}</Chip>)}
                    <Button size="sm" variant="secondary" onClick={applyDetected}><Wand2 className="h-3.5 w-3.5" aria-hidden="true" />{t('username.useDetected')}</Button>
                  </>) : <span className="text-muted-foreground">{t('username.nothingDetected')}</span>}
                </div>
              )}
            </div>

            <div className="rounded-lg border border-border bg-secondary/40 p-3">
              <p className="mb-2 text-xs font-medium text-foreground">{t('username.savedTitle')}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t('username.savedPick')}>
                  <Combobox value={pick} onChange={useSaved} placeholder={saved.length ? t('username.chooseSaved') : t('username.noneSaved')} label={t('username.savedPick')} disabled={saved.length === 0} options={saved.map((s) => ({ value: s.name, label: s.name }))} />
                </Field>
                <Field label={t('username.saveAs')}><input className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} /></Field>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={saveCurrent} disabled={problems.length > 0}><Save className="h-3.5 w-3.5" aria-hidden="true" />{t('username.save')}</Button>
                <Button size="sm" variant="ghost" onClick={remove} disabled={!pick}><Trash2 className="h-3.5 w-3.5" aria-hidden="true" />{t('username.remove')}</Button>
                <Button size="sm" variant="ghost" onClick={() => downloadText('softglaze-username-templates.json', exportTemplates(saved), 'application/json')} disabled={saved.length === 0}><Download className="h-3.5 w-3.5" aria-hidden="true" />{t('username.export')}</Button>
                <Button size="sm" variant="ghost" onClick={() => fileRef.current && fileRef.current.click()}><FileUp className="h-3.5 w-3.5" aria-hidden="true" />{t('username.import')}</Button>
                <input ref={fileRef} type="file" accept=".json,application/json" className="sr-only" tabIndex={-1} onChange={onImport} aria-label={t('username.import')} />
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">{t('username.savedNote')}</p>
              {note && <p role="status" className="mt-2 text-xs text-muted-foreground">{note}</p>}
            </div>
          </div>
        </Panel>

        <Panel title={t('username.valuesTitle')} hint={t('username.valuesHint')}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('username.fields.user')}><input className={fieldCls} value={f.user} onChange={(e) => set('user', e.target.value)} spellCheck={false} /></Field>
            <Field label={t('username.fields.country')}><Combobox value={f.country} onChange={(v) => set('country', v)} placeholder={t('timezone.chooseCountry')} label={t('username.fields.country')} options={countries} /></Field>
            <Field label={t('username.fields.state')}><input className={fieldCls} value={f.state} onChange={(e) => set('state', e.target.value)} /></Field>
            <Field label={t('username.fields.city')}><input className={fieldCls} value={f.city} onChange={(e) => set('city', e.target.value)} /></Field>
            <Field label={t('username.fields.zone')}><input className={fieldCls} value={f.zone} onChange={(e) => set('zone', e.target.value)} /></Field>
            <Field label={t('username.fields.minutes')}><input className={fieldCls} type="number" min="1" value={f.minutes} onChange={(e) => set('minutes', e.target.value)} /></Field>
            <Field label={t('username.fields.codeCase')}>
              <select className={fieldCls} value={f.codeCase} onChange={(e) => set('codeCase', e.target.value)}>{CASES.map((c) => <option key={c} value={c}>{t(`username.case.${c}`)}</option>)}</select>
            </Field>
            <Field label={t('username.fields.count')}><input className={fieldCls} type="number" min="1" max={MAX_COUNT} value={f.count} onChange={(e) => set('count', e.target.value)} /></Field>
            <Field label={t('username.fields.sessionLength')}><input className={fieldCls} type="number" min="1" max="64" value={f.sessionLength} onChange={(e) => set('sessionLength', e.target.value)} /></Field>
            <Field label={t('username.fields.charset')}>
              <select className={fieldCls} value={f.charset} onChange={(e) => set('charset', e.target.value)}>{Object.keys(CHARSETS).map((c) => <option key={c} value={c}>{t(`username.charset.${c}`)}</option>)}</select>
            </Field>
            <Field label={t('username.fields.host')}><input className={fieldCls} value={f.host} onChange={(e) => set('host', e.target.value)} placeholder="gate.example.com" spellCheck={false} /></Field>
            <Field label={t('username.fields.port')}><input className={fieldCls} inputMode="numeric" value={f.port} onChange={(e) => set('port', e.target.value.replace(/\D/g, '').slice(0, 5))} placeholder="7000" /></Field>
            <Field label={t('username.fields.protocol')}>
              <select className={fieldCls} value={f.protocol} onChange={(e) => set('protocol', e.target.value)}>{['http', 'https', 'socks5', 'socks4'].map((p) => <option key={p} value={p}>{p}</option>)}</select>
            </Field>
            <Field label={t('username.fields.password')} hint={t('username.passwordHint')}><input className={fieldCls} type="password" autoComplete="off" value={f.password} onChange={(e) => set('password', e.target.value)} /></Field>
          </div>
        </Panel>
      </div>

      <Panel className="mt-5" title={t('username.outputTitle')} hint={t('username.outputHint')} action={<>
        <select className={`${fieldCls} !h-8 !w-auto text-xs`} value={f.format} onChange={(e) => set('format', e.target.value)} aria-label={t('username.format')}>
          {FORMATS.map((x) => <option key={x} value={x}>{t(`username.formats.${x}`)}</option>)}
        </select>
        <CopyButton text={text} disabled={!text} />
        <Button size="sm" variant="secondary" disabled={!text} onClick={() => downloadText('softglaze-usernames.txt', `${text}\n`)}><Download className="h-3.5 w-3.5" aria-hidden="true" />{t('common.saveFile')}</Button>
      </>}>
        <div className="mb-3 flex flex-wrap gap-2" aria-live="polite">
          <Chip tone={rows.length ? 'ok' : 'neutral'}>{t('username.counts.rows', { count: rows.length })}</Chip>
          {rows[0] && <Chip>{t('username.counts.length', { count: rows[0].username.length })}</Chip>}
        </div>
        <textarea className={`${areaCls} min-h-[10rem]`} readOnly value={text} placeholder={t('username.outputEmpty')} spellCheck={false} aria-label={t('username.outputTitle')} />
      </Panel>

      <ReportBar
        disabled={!rows.length}
        ipToggle
        prepare={(reveal) => prepareUsernameBuilder({
          title: 'SoftGlaze proxy username batch',
          summary: `${rows.length} usernames from template ${template}`,
          template, count: rows.length, sample: rows.slice(0, 5).map((r) => r.username), format: tEn(`username.formats.${f.format}`),
          host: f.host, port: f.port, protocol: f.protocol, hasPassword: Boolean(f.password), codeCase: f.codeCase, sessionLength: f.sessionLength, charset: f.charset,
          problems: problems.map((p) => tEn(`username.problem.${p.code}`, { name: p.name || '' }))
        }, { revealIp: reveal })}
      />
      </>)}
    </ToolFrame>
  );
}
