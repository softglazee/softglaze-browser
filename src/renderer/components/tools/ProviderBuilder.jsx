import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Download, Wand2 } from 'lucide-react';
import { Panel, Field, fieldCls, areaCls, CopyButton, Check2, Chip, downloadText } from '@/components/tools/ToolFrame.jsx';
import ReportBar from '@/components/tools/ReportBar.jsx';
import Combobox from '@/components/ui/Combobox.jsx';
import Button from '@/components/ui/Button.jsx';
import { countryName } from '@/lib/countries.mjs';
import { prepareUsernameBuilder } from '@/lib/toolReports.mjs';
import { COUNTRY_CODES, buildRows, formatRow, normalise, protocolsOf } from '../../../shared/tools/username-providers.mjs';

const FORMATS = ['hpup', 'upat', 'url'];
const FORMAT_KEY = { hpup: 'hostportuserpass', upat: 'userpass@hostport', url: 'url' };

const initial = (spec) => ({
  base: '', password: '', pool: spec.pools ? spec.pools[0].id : '', protocol: '', country: '', state: '', city: '', mode: 'rotating', named: '', ttl: '', count: '3', host: '', port: '',
  extras: Object.fromEntries((spec.extras || []).map((x) => [x.id, x.def]))
});

// The named providers of the website's username builder (23 gateways, grammar ported from the app's connectors).
// `spec` comes from shared/tools/username-providers.mjs; every login line is built by buildRows, the same function the
// website uses, and test/tools/username-providers.test.mjs checks it against the connectors in src/main.
export default function ProviderBuilder({ spec }) {
  const { t, i18n } = useTranslation('tools');
  const tEn = i18n.getFixedT('en', 'tools');
  const lang = i18n.language;
  const [raw, setRaw] = useState(() => initial(spec));
  const [format, setFormat] = useState('hpup');
  const set = (k, v) => setRaw((r) => ({ ...r, [k]: v }));
  const setExtra = (id, v) => setRaw((r) => ({ ...r, extras: { ...r.extras, [id]: v } }));

  const norm = useMemo(() => normalise(spec, raw), [spec, raw]);
  const protocols = protocolsOf(spec, { pool: norm.pool, extras: norm.extras });
  const result = useMemo(() => buildRows(spec, raw), [spec, raw]);
  const typed = spec.noBase || raw.base.trim() !== '' || raw.password.trim() !== '';
  const errors = !typed && result.errors.includes('baseRequired') ? [] : result.errors;
  const rows = errors.length ? [] : result.rows;
  const text = rows.map((r) => formatRow(r, format)).join('\n');
  const sticky = raw.mode === 'sticky' && !spec.rotatingOnly;
  const gw = spec.gateway(norm);
  const countries = useMemo(() => {
    const c = new Intl.Collator(lang);
    return [{ value: '', label: t('username.prov.ui.anyCountry') }, ...COUNTRY_CODES.map((code) => ({ value: code, label: `${countryName(code, lang)} (${code})` })).sort((a, b) => c.compare(a.label, b.label))];
  }, [lang, t]);
  const poolLabel = (p, tr = t) => tr(`username.prov.pool.${p.label}`, { defaultValue: p.label });
  const errText = (code, tr = t) => tr(`username.prov.err.${code}`, { hint: spec.baseHint || spec.example.base, list: code === 'mobileCountries' ? 'US, GB, FR, NL, PL, GE' : '', defaultValue: code });

  const example = () => setRaw((r) => ({ ...r, base: spec.example.base, password: spec.example.password, country: spec.geo.country ? '' : 'US', state: '', city: '', ttl: '', named: '', count: '3', mode: spec.rotatingOnly ? 'rotating' : 'sticky' }));
  const reset = () => setRaw(initial(spec));

  return (
    <>
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title={spec.name} hint={t('username.prov.ui.notes', { name: spec.name })} action={<>
          <Button size="sm" variant="ghost" onClick={example}><Wand2 className="h-3.5 w-3.5" aria-hidden="true" />{t('username.prov.ui.example')}</Button>
          <Button size="sm" variant="ghost" onClick={reset}>{t('common.clear')}</Button>
        </>}>
          <div className="grid gap-3 sm:grid-cols-2">
            {spec.pools && (
              <Field label={t('username.prov.ui.pool')} className="sm:col-span-2">
                <select className={fieldCls} value={norm.pool} onChange={(e) => set('pool', e.target.value)}>{spec.pools.map((p) => <option key={p.id} value={p.id}>{poolLabel(p)}</option>)}</select>
              </Field>
            )}
            {!spec.noBase && <Field label={t('username.prov.ui.base')} className="sm:col-span-2"><input className={`${fieldCls} font-mono`} value={raw.base} onChange={(e) => set('base', e.target.value)} placeholder={spec.baseHint || spec.example.base} spellCheck={false} /></Field>}
            <Field label={t('username.prov.ui.password')} hint={t('username.prov.ui.passwordHelp')} className="sm:col-span-2"><input className={fieldCls} type="password" autoComplete="off" value={raw.password} onChange={(e) => set('password', e.target.value)} /></Field>
            {!spec.geo.country && <Field label={t('username.prov.ui.country')}><Combobox value={raw.country} onChange={(v) => set('country', v)} options={countries} label={t('username.prov.ui.country')} placeholder={t('username.prov.ui.anyCountry')} /></Field>}
            {spec.geo.state && <Field label={t('username.prov.ui.state')}><input className={fieldCls} value={raw.state} onChange={(e) => set('state', e.target.value)} /></Field>}
            {spec.geo.city && <Field label={t('username.prov.ui.city')}><input className={fieldCls} value={raw.city} onChange={(e) => set('city', e.target.value)} /></Field>}
            {!spec.rotatingOnly && (
              <fieldset className="sm:col-span-2">
                <legend className="mb-1.5 text-xs font-medium text-foreground">{t('username.prov.ui.session')}</legend>
                <div className="flex flex-wrap gap-x-6 gap-y-2">
                  {['rotating', 'sticky'].map((m) => (
                    <label key={m} className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
                      <input type="radio" name={`mode-${spec.id}`} checked={raw.mode === m} onChange={() => set('mode', m)} className="accent-[var(--primary)]" />{t(`username.prov.ui.${m}`)}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            {sticky && spec.ttl && <Field label={t('username.prov.ui.ttl')}><input className={fieldCls} type="number" min={spec.ttl.min || 1} max={spec.ttl.max || undefined} value={raw.ttl} onChange={(e) => set('ttl', e.target.value)} placeholder={spec.ttl.def ? t('username.prov.ui.ttlDefault', { n: spec.ttl.def }) : t('username.prov.ui.ttlOptional')} /></Field>}
            {sticky && spec.sid.named !== false && spec.sid.style !== 'ports' && spec.sid.style !== 'none' && <Field label={t('username.prov.ui.named')} hint={t('username.prov.ui.namedHelp')}><input className={fieldCls} value={raw.named} onChange={(e) => set('named', e.target.value)} /></Field>}
            {sticky && spec.sid.style !== 'none' && <Field label={t('username.prov.ui.count')}><input className={fieldCls} type="number" min="1" max={spec.sid.max ? Math.min(spec.sid.max, 500) : 500} value={raw.count} onChange={(e) => set('count', e.target.value)} /></Field>}
            {(spec.extras || []).map((x) => x.type === 'check' ? (
              <div key={x.id} className="sm:col-span-2"><Check2 checked={norm.extras[x.id] === true} onChange={(v) => setExtra(x.id, v)}>{t(`username.prov.ui.${x.id}`)}</Check2></div>
            ) : (
              <Field key={x.id} label={t(`username.prov.ui.${x.id}`)}>
                <select className={fieldCls} value={norm.extras[x.id]} onChange={(e) => setExtra(x.id, e.target.value)}>{x.options.map((v) => <option key={v} value={v}>{v === '' ? t('username.prov.ui.none') : t(`username.prov.region.${v}`, { defaultValue: v })}</option>)}</select>
              </Field>
            ))}
            <Field label={t('username.prov.ui.protocol')}>
              <select className={fieldCls} value={norm.protocol} disabled={protocols.length === 1} onChange={(e) => set('protocol', e.target.value)}>{protocols.map((p) => <option key={p} value={p}>{p === 'socks5' ? 'SOCKS5' : p.toUpperCase()}</option>)}</select>
            </Field>
            <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-3 sm:col-span-2">
              <Field label={t('username.prov.ui.host')} hint={t('username.prov.ui.gatewayHelp')}><input className={fieldCls} value={raw.host} onChange={(e) => set('host', e.target.value)} placeholder={gw.host} spellCheck={false} /></Field>
              <Field label={t('username.prov.ui.port')}><input className={fieldCls} inputMode="numeric" value={raw.port} onChange={(e) => set('port', e.target.value.replace(/\D/g, '').slice(0, 5))} placeholder={String(gw.port)} /></Field>
            </div>
          </div>
          {errors.length > 0 && (
            <ul role="alert" className="mt-4 space-y-1.5 text-xs text-destructive">
              {errors.map((c) => <li key={c} className="flex gap-2"><AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span>{errText(c)}</span></li>)}
            </ul>
          )}
        </Panel>

        <Panel title={t('username.prov.ui.notes', { name: spec.name })}>
          <ul className="list-disc space-y-2 ps-5 text-xs leading-relaxed text-muted-foreground">
            {spec.notes.map((n, i) => <li key={i}>{t(`username.prov.note.${n.k}`, { ...(n.v || {}), defaultValue: n.k })}</li>)}
          </ul>
        </Panel>
      </div>

      <Panel className="mt-5" title={t('username.outputTitle')} action={<>
        <select className={`${fieldCls} !h-8 !w-auto text-xs`} value={format} onChange={(e) => setFormat(e.target.value)} aria-label={t('username.format')}>
          {FORMATS.map((x) => <option key={x} value={x}>{t(`username.formats.${FORMAT_KEY[x]}`)}</option>)}
        </select>
        <CopyButton text={text} disabled={!text} />
        <Button size="sm" variant="secondary" disabled={!text} onClick={() => downloadText(`${spec.id}-proxy-logins.txt`, `${text}\n`)}><Download className="h-3.5 w-3.5" aria-hidden="true" />{t('common.saveFile')}</Button>
      </>}>
        <div className="mb-3 flex flex-wrap gap-2" aria-live="polite">
          <Chip tone={rows.length ? 'ok' : 'neutral'}>{rows.length === 1 ? t('username.prov.ui.countOne') : t('username.prov.ui.countMany', { n: rows.length })}</Chip>
        </div>
        <textarea className={`${areaCls} min-h-[10rem]`} readOnly value={text} placeholder={typed ? '' : t('username.prov.ui.empty')} spellCheck={false} aria-label={t('username.outputTitle')} />
        {typed && raw.password.trim() === '' && rows.length > 0 && <p className="mt-2 text-xs text-muted-foreground">{t('username.prov.ui.passwordPlaceholder')}</p>}
      </Panel>

      <ReportBar
        disabled={!rows.length}
        ipToggle
        prepare={(reveal) => prepareUsernameBuilder({
          title: `SoftGlaze proxy logins: ${spec.name}`,
          summary: `${rows.length} logins for ${spec.name}`,
          template: `provider: ${spec.name}${spec.pools ? ` (${poolLabel(spec.pools.find((p) => p.id === norm.pool) || spec.pools[0], tEn)})` : ''}`,
          count: rows.length, sample: rows.slice(0, 5).map((r) => r.username), format: tEn(`username.formats.${FORMAT_KEY[format]}`),
          host: rows[0] ? rows[0].host : gw.host, port: rows[0] ? rows[0].port : gw.port, protocol: norm.protocol, hasPassword: raw.password.trim() !== '',
          codeCase: sticky ? 'sticky session' : 'rotating', sessionLength: '-', charset: '-', problems: errors.map((c) => errText(c, tEn))
        }, { revealIp: reveal })}
      />
    </>
  );
}
