import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, ArrowLeft, ArrowRight, BookOpen, CheckCircle2, Cloud, FlaskConical, HelpCircle, Image as ImageIcon, KeyRound, List, Loader2, Network, ShieldCheck, Trash2, X } from 'lucide-react';

import Button from '@/components/ui/Button.jsx';
import CustomProviderGuide from '@/components/CustomProviderGuide.jsx';
import { Card } from '@/components/ui/Card.jsx';
import Switch from '@/components/ui/Switch.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { cn } from '@/lib/utils.js';
import { applyExample, sectionForStep, usesExampleValues } from '@/lib/customProviderGuide.mjs';
import {
  AUTH_MODES, LOGO_ACCEPT, LOGO_MAX_BYTES, PLACEHOLDERS, PROTOCOL_CHOICES, STEPS,
  applyPatternPreview, checkStep, draftCredentials, draftFingerprint, draftFromView, draftToDefinition, emptyDraft, stepOfField
} from '@/lib/customProviderUi.mjs';

// The "Add custom provider" page: four steps (name and logo, type, settings, test and save). Main
// validates and stores everything; this form only collects it, shows the test preview and puts each
// error next to its field. Styles follow the Proxy providers page (same inputs, cards and buttons).

const inputCls = 'w-full h-10 bg-background border border-border rounded px-3 text-sm text-foreground placeholder:text-muted-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary transition aria-[invalid=true]:border-red-500';
// The same select look as the pull form: no native arrow, a chevron on the inline-end side.
const selectCls = `${inputCls} appearance-none pe-9 cursor-pointer`;
const chevronStyle = { backgroundImage: "url(\"data:image/svg+xml;charset=utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%239aa0aa' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E\")", backgroundRepeat: 'no-repeat', backgroundPosition: 'right 0.7rem center', backgroundSize: '1rem' };
const textareaCls = 'w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary transition aria-[invalid=true]:border-red-500';
const labelCls = 'mb-1.5 flex items-center gap-1.5 text-[12px] font-semibold text-foreground';
const hintCls = 'mt-1 text-[11.5px] text-muted-foreground leading-relaxed';
const sectionCls = 'rounded-xl border border-border bg-card/40 p-4 space-y-4';
const sectionTitleCls = 'flex items-center gap-2 text-[13px] font-semibold text-foreground';
const errCls = 'mt-1 flex items-start gap-1.5 text-[12px] text-red-400';

// A labelled field: the label is tied to the control, the hint and the error are announced with it.
// tip = a key under "help" in customProvider.json: a small ? button next to the label opens a short
// explanation with an example value, and a link into the guide.
function Field({ id, label, hint, error, optional, required, children, className, tip, onGuide, guideSection }) {
  const { t } = useTranslation('customProvider');
  const [tipOpen, setTipOpen] = useState(false);
  return (
    <div className={className}>
      <label htmlFor={id} className={labelCls}>
        {label}
        {required && <span className="font-normal text-muted-foreground">({t('required')})</span>}
        {optional && <span className="font-normal text-muted-foreground">({t('optional')})</span>}
        {tip && (
          <button type="button" aria-expanded={tipOpen} aria-controls={`${id}-tip`} aria-label={t('help.toggle', { name: label })} onClick={(e) => { e.preventDefault(); setTipOpen((o) => !o); }} className="rounded-full text-muted-foreground transition hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
            <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </label>
      {children}
      {tip && tipOpen && (
        <div id={`${id}-tip`} role="note" className="mt-1.5 space-y-1 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-[12px] leading-relaxed text-foreground/90">
          <p>{t(`help.${tip}.text`)}</p>
          <p><span className="font-semibold">{t('help.example')}:</span> <span className="font-mono break-all" dir="ltr">{t(`help.${tip}.example`)}</span></p>
          {onGuide && <button type="button" onClick={() => onGuide(guideSection)} className="font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded">{t('help.readMore')}</button>}
        </div>
      )}
      {hint && <p id={`${id}-hint`} className={hintCls}>{hint}</p>}
      {error && <p id={`${id}-err`} role="alert" className={errCls}><AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />{error}</p>}
    </div>
  );
}

const TEMPLATE_ICONS = { gateway: Network, api: Cloud, list: List };

export default function CustomProviderBuilder({ initial, imported = null, onClose, onSaved, denyReason = null }) {
  const { t } = useTranslation('customProvider');
  const uid = useId();
  const [draft, setDraft] = useState(() => (initial ? draftFromView(initial) : imported ? imported.draft : emptyDraft('gateway')));
  const [step, setStep] = useState(imported ? 2 : 0);
  const [error, setError] = useState(null); // { field, code, message, params }
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState(null); // { fingerprint, result }
  const [saving, setSaving] = useState(false);
  const [anyway, setAnyway] = useState(false);
  const [logoError, setLogoError] = useState('');
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideSection, setGuideSection] = useState('which');
  const [exampleOn, setExampleOn] = useState(false);
  const headingRef = useRef(null);
  const editing = Boolean(draft.id);
  const idOf = (name) => `${uid}-${name}`;

  // Focus the step heading when the step changes, so a keyboard or screen reader user lands on it.
  useEffect(() => { if (headingRef.current) headingRef.current.focus(); }, [step]);

  const openGuide = (section) => { setGuideSection(section || sectionForStep(step, draft.template)); setGuideOpen(true); };
  const fillExample = () => { setDraft((d) => applyExample(d)); setExampleOn(true); setError(null); setTest(null); };
  const gtip = (section) => ({ onGuide: openGuide, guideSection: section });

  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));
  const setIn = (group, patch) => setDraft((d) => ({ ...d, [group]: { ...d[group], ...patch } }));

  const errText = (e) => {
    if (!e) return '';
    const params = { ...(e.params || {}), message: e.message, hint: e.params && e.params.status === 401 ? '' : '' };
    if (e.code === 'HTTP_STATUS') params.hint = e.message.replace(/^.*?HTTP \d+\.\s*/, '');
    return t(`errors.${e.code}`, { defaultValue: e.message, ...params });
  };
  const fieldErr = (...fields) => (error && fields.includes(error.field) ? errText(error) : '');
  const ariaFor = (id, ...fields) => {
    const bad = Boolean(fieldErr(...fields));
    return { id, 'aria-invalid': bad || undefined, 'aria-describedby': [bad ? `${id}-err` : '', `${id}-hint`].filter(Boolean).join(' ') || undefined };
  };

  const fingerprint = useMemo(() => draftFingerprint(draft), [draft]);
  const testFresh = test && test.fingerprint === fingerprint;
  const testOk = Boolean(testFresh && test.result && test.result.ok);

  function go(next) {
    setError(null);
    setStep(Math.max(0, Math.min(STEPS.length - 1, next)));
  }
  function next() {
    const bad = checkStep(draft, step);
    if (bad) { setError({ ...bad, message: '', params: {} }); return; }
    go(step + 1);
  }
  // A step label is a button, so a user can jump back; jumping ahead checks the steps in between.
  function jump(target) {
    if (target <= step) { go(target); return; }
    for (let s = step; s < target; s += 1) {
      const bad = checkStep(draft, s);
      if (bad) { setStep(s); setError({ ...bad, message: '', params: {} }); return; }
    }
    go(target);
  }
  function showError(e) {
    setError(e);
    setStep(stepOfField(e.field));
  }

  function readLogo(file) {
    setLogoError('');
    if (!file) return;
    if (file.size > LOGO_MAX_BYTES) { setLogoError(t('errors.LOGO_TOO_BIG')); return; }
    if (!LOGO_ACCEPT.split(',').includes(file.type)) { setLogoError(t('errors.LOGO_FORMAT')); return; }
    const reader = new FileReader();
    reader.onload = () => set({ logo: String(reader.result || ''), logoName: file.name, logoPreview: String(reader.result || ''), hasLogo: true });
    reader.onerror = () => setLogoError(t('errors.LOGO_FORMAT'));
    reader.readAsDataURL(file);
  }

  async function runTest() {
    setTesting(true); setError(null);
    const fp = fingerprint;
    try {
      const res = await softglazeApi.proxies.testCustomProvider({
        id: draft.id || undefined, definition: draftToDefinition({ ...draft, logo: undefined }), credentials: draftCredentials(draft),
        options: { count: 5 }
      });
      setTest({ fingerprint: fp, result: res });
      if (res && !res.ok && res.error) {
        // A problem with a field goes to the field's step; one about the login stays with the test.
        if (res.error.field && stepOfField(res.error.field) !== 3 && !['token', 'password', 'username', 'country', 'proxyType'].includes(res.error.field)) showError(res.error);
        else setError(res.error);
      }
    } catch (e) {
      setTest({ fingerprint: fp, result: { ok: false, error: { code: 'ERROR', field: '', message: e && e.message ? e.message : String(e), params: {} } } });
    } finally { setTesting(false); }
  }

  async function save() {
    setSaving(true); setError(null);
    try {
      const res = await softglazeApi.proxies.saveCustomProvider({
        id: draft.id || undefined, definition: draftToDefinition(draft), credentials: draftCredentials(draft)
      });
      if (res && res.ok) { onSaved(res.provider); return; }
      if (res && res.error) showError(res.error);
    } catch (e) {
      setError({ field: '', code: 'ERROR', message: e && e.message ? e.message : String(e), params: {} });
    } finally { setSaving(false); }
  }

  // ---- steps ----
  const initials = (draft.name.trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('') || '?').toUpperCase();
  const stepIdentity = (
    <div className="space-y-5">
      <Field id={idOf('name')} label={t('identity.name.label')} hint={t('identity.name.hint')} error={fieldErr('name')} required>
        <input {...ariaFor(idOf('name'), 'name')} className={inputCls} value={draft.name} maxLength={60} autoComplete="off" placeholder={t('identity.name.placeholder')} onChange={(e) => set({ name: e.target.value })} />
      </Field>

      <div>
        <span id={idOf('logo-label')} className={labelCls}>{t('identity.logo.label')} <span className="font-normal text-muted-foreground">({t('optional')})</span></span>
        <div className="flex flex-wrap items-center gap-4">
          <span className="w-14 h-14 rounded-xl grid place-items-center border border-border bg-background overflow-hidden shrink-0" role="img" aria-label={draft.logoPreview ? t('identity.logo.preview') : t('identity.logo.fallback')}>
            {draft.logoPreview
              ? <img src={draft.logoPreview} alt="" className="w-full h-full object-contain" />
              : <span className="text-base font-bold text-muted-foreground" aria-hidden="true">{initials}</span>}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-2 text-xs px-3 py-1.5 rounded font-medium bg-secondary border border-border hover:border-border-strong cursor-pointer focus-within:ring-2 focus-within:ring-primary">
              <ImageIcon className="w-4 h-4" aria-hidden="true" />
              {draft.logoPreview ? t('identity.logo.replace') : t('identity.logo.choose')}
              <input type="file" accept={LOGO_ACCEPT} className="sr-only" aria-labelledby={idOf('logo-label')} aria-describedby={idOf('logo-hint')} onChange={(e) => { readLogo(e.target.files && e.target.files[0]); e.target.value = ''; }} />
            </label>
            {draft.logoPreview && (
              <Button type="button" variant="ghost" size="sm" onClick={() => set({ logo: '', logoName: '', logoPreview: '', hasLogo: false })}><Trash2 className="w-4 h-4" aria-hidden="true" />{t('identity.logo.remove')}</Button>
            )}
          </div>
        </div>
        <p id={idOf('logo-hint')} className={hintCls}>{t('identity.logo.hint')}</p>
        {(logoError || fieldErr('logo')) && <p role="alert" className={errCls}><AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />{logoError || fieldErr('logo')}</p>}
      </div>

      <Field id={idOf('dash')} label={t('identity.dashboard.label')} hint={t('identity.dashboard.hint')} error={fieldErr('dashboardUrl')} optional>
        <input {...ariaFor(idOf('dash'), 'dashboardUrl')} type="url" className={cn(inputCls, 'font-mono')} value={draft.dashboardUrl} autoComplete="off" placeholder={t('identity.dashboard.placeholder')} onChange={(e) => set({ dashboardUrl: e.target.value })} />
      </Field>

      <Field id={idOf('note')} label={t('identity.note.label')} hint={t('identity.note.hint')} optional>
        <textarea id={idOf('note')} aria-describedby={`${idOf('note')}-hint`} className={textareaCls} rows={2} maxLength={280} value={draft.note} onChange={(e) => set({ note: e.target.value })} />
      </Field>
    </div>
  );

  const stepType = (
    <fieldset className="space-y-3">
      <legend className="text-[13px] font-semibold text-foreground mb-2">{t('type.legend')}</legend>
      <div role="radiogroup" aria-label={t('type.legend')} className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        {['gateway', 'api', 'list'].map((key) => {
          const Icon = TEMPLATE_ICONS[key];
          const on = draft.template === key;
          return (
            <label key={key} className={cn('flex flex-col gap-2 rounded-xl border p-4 cursor-pointer transition-colors focus-within:ring-2 focus-within:ring-primary', on ? 'border-primary bg-primary/10' : 'border-border bg-card/40 hover:border-border-strong')}>
              <span className="flex items-center gap-2 text-[13.5px] font-semibold text-foreground">
                <input type="radio" name={idOf('template')} value={key} checked={on} onChange={() => set({ template: key })} className="accent-[var(--primary)]" />
                <Icon className="w-4 h-4 text-primary" aria-hidden="true" />{t(`type.${key}.title`)}
              </span>
              <span className="text-[12.5px] text-muted-foreground leading-relaxed">{t(`type.${key}.help`)}</span>
              <span className="text-[11.5px] font-mono text-muted-foreground/90 leading-relaxed break-words">{t(`type.${key}.example`)}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );

  const credHint = editing ? `${t('login.stored')} ${t('login.keepSaved')}` : t('login.stored');
  const secretPlaceholder = editing ? '••••••••' : '';

  const patternValues = { user: 'bob', country: 'US', country_lower: 'us', session: 'abc123', ttl: '30', city: 'Paris', region: 'IDF' };
  const stepGateway = (
    <div className="space-y-4">
      <section className={sectionCls} aria-labelledby={idOf('gw-title')}>
        <h3 id={idOf('gw-title')} className={sectionTitleCls}><Network className="w-4 h-4 text-sky-400" aria-hidden="true" />{t('gateway.connection')}</h3>
        <div className="grid grid-cols-1 sm:grid-cols-[1fr_140px_140px] gap-4">
          <Field id={idOf('gwhost')} tip="gwHost" {...gtip('gateway')} label={t('gateway.host.label')} hint={t('gateway.host.hint')} error={fieldErr('gateway.host')} required>
            <input {...ariaFor(idOf('gwhost'), 'gateway.host')} className={cn(inputCls, 'font-mono')} value={draft.gw.host} autoComplete="off" placeholder="gate.example.com" onChange={(e) => setIn('gw', { host: e.target.value })} />
          </Field>
          <Field id={idOf('gwhttp')} tip="httpPort" {...gtip('gateway')} label={t('gateway.httpPort.label')} error={fieldErr('gateway.httpPort')}>
            <input {...ariaFor(idOf('gwhttp'), 'gateway.httpPort')} inputMode="numeric" className={cn(inputCls, 'font-mono')} value={draft.gw.httpPort} placeholder="8080" onChange={(e) => setIn('gw', { httpPort: e.target.value.replace(/[^0-9]/g, '').slice(0, 5) })} />
          </Field>
          <Field id={idOf('gwsocks')} tip="socksPort" {...gtip('gateway')} label={t('gateway.socksPort.label')} error={fieldErr('gateway.socksPort')}>
            <input {...ariaFor(idOf('gwsocks'), 'gateway.socksPort')} inputMode="numeric" className={cn(inputCls, 'font-mono')} value={draft.gw.socksPort} placeholder="1080" onChange={(e) => setIn('gw', { socksPort: e.target.value.replace(/[^0-9]/g, '').slice(0, 5) })} />
          </Field>
        </div>
        <p className={hintCls}>{t('gateway.portsHint')}</p>

        <Field id={idOf('pattern')} tip="pattern" {...gtip('gateway')} label={t('gateway.pattern.label')} hint={t('gateway.pattern.hint')} error={fieldErr('gateway.usernamePattern')} required>
          <input {...ariaFor(idOf('pattern'), 'gateway.usernamePattern')} className={cn(inputCls, 'font-mono')} value={draft.gw.usernamePattern} autoComplete="off" spellCheck={false} placeholder="{user}-country-{country}[-session-{session}]" onChange={(e) => setIn('gw', { usernamePattern: e.target.value })} />
        </Field>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('gateway.placeholders')}>
          {PLACEHOLDERS.map((name) => (
            <button key={name} type="button" title={t(`gateway.ph.${name}`)} aria-label={t('gateway.pattern.insert', { name: `{${name}}` })} onClick={() => setIn('gw', { usernamePattern: `${draft.gw.usernamePattern}{${name}}` })} className="px-2 py-1 rounded border border-border bg-secondary text-[11.5px] font-mono text-foreground hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">{`{${name}}`}</button>
          ))}
        </div>
        <details className="text-[12px]">
          <summary className="cursor-pointer text-primary font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded">{t('gateway.placeholders')}</summary>
          <dl className="mt-2 grid grid-cols-1 sm:grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            {PLACEHOLDERS.map((name) => (
              <div key={name} className="contents"><dt className="font-mono text-foreground">{`{${name}}`}</dt><dd className="text-muted-foreground">{t(`gateway.ph.${name}`)}</dd></div>
            ))}
          </dl>
        </details>
        <div className="rounded-lg border border-border bg-background/40 px-3 py-2.5 space-y-1" aria-live="polite">
          <p className="text-[11.5px] font-semibold text-muted-foreground">{t('gateway.preview.title')}</p>
          <p className="text-[11.5px] text-muted-foreground">{t('gateway.preview.hint')}</p>
          <p className="font-mono text-[12.5px] text-foreground break-all">{applyPatternPreview(draft.gw.usernamePattern, patternValues) || '…'}</p>
          <p className="text-[11.5px] text-muted-foreground">{t('gateway.preview.noCountry')}</p>
          <p className="font-mono text-[12.5px] text-foreground break-all">{applyPatternPreview(draft.gw.usernamePattern, { user: 'bob' }) || '…'}</p>
        </div>
      </section>

      <section className={sectionCls} aria-labelledby={idOf('login-title')}>
        <h3 id={idOf('login-title')} className={sectionTitleCls}><KeyRound className="w-4 h-4 text-violet-400" aria-hidden="true" />{t('gateway.login')}</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field id={idOf('user')} tip="username" {...gtip('gateway')} label={t('gateway.username.label')} hint={t('gateway.username.hint')} error={fieldErr('username')}>
            <input {...ariaFor(idOf('user'), 'username')} className={cn(inputCls, 'font-mono')} value={draft.cred.username} autoComplete="off" onChange={(e) => setIn('cred', { username: e.target.value })} />
          </Field>
          <Field id={idOf('pass')} label={t('gateway.password.label')} error={fieldErr('password')}>
            <input {...ariaFor(idOf('pass'), 'password')} type="password" className={cn(inputCls, 'font-mono')} value={draft.cred.password} autoComplete="new-password" placeholder={secretPlaceholder} onChange={(e) => setIn('cred', { password: e.target.value })} />
          </Field>
        </div>
        <p className={hintCls}>{credHint}</p>
      </section>
    </div>
  );

  const a = draft.api;
  const needsAuthName = a.authMode === 'header' || a.authMode === 'query';
  const stepApi = (
    <div className="space-y-4">
      <section className={sectionCls} aria-labelledby={idOf('api-title')}>
        <h3 id={idOf('api-title')} className={sectionTitleCls}><Cloud className="w-4 h-4 text-sky-400" aria-hidden="true" />{t('api.request')}</h3>
        <div className="grid grid-cols-1 sm:grid-cols-[1fr_120px] gap-4">
          <Field id={idOf('apiurl')} tip="apiUrl" {...gtip('api')} label={t('api.url.label')} hint={t('api.url.hint')} error={fieldErr('api.url')} required>
            <input {...ariaFor(idOf('apiurl'), 'api.url')} type="url" className={cn(inputCls, 'font-mono')} value={a.url} autoComplete="off" placeholder="https://api.example.com/v1/proxies" onChange={(e) => setIn('api', { url: e.target.value })} />
          </Field>
          <Field id={idOf('apimethod')} label={t('api.method.label')}>
            <select id={idOf('apimethod')} className={selectCls} style={chevronStyle} value={a.method} onChange={(e) => setIn('api', { method: e.target.value })}><option value="GET">GET</option><option value="POST">POST</option></select>
          </Field>
        </div>
        {a.method === 'POST' && (
          <Field id={idOf('apibody')} label={t('api.body.label')} hint={t('api.body.hint')} optional>
            <textarea id={idOf('apibody')} aria-describedby={`${idOf('apibody')}-hint`} className={cn(textareaCls, 'font-mono')} rows={3} maxLength={2000} value={a.body} onChange={(e) => setIn('api', { body: e.target.value })} />
          </Field>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field id={idOf('authmode')} tip="authMode" {...gtip('api')} label={t('api.auth.mode')}>
            <select id={idOf('authmode')} className={selectCls} style={chevronStyle} value={a.authMode} onChange={(e) => setIn('api', { authMode: e.target.value })}>
              {AUTH_MODES.map((m) => <option key={m} value={m}>{t(`api.auth.${m}`)}</option>)}
            </select>
          </Field>
          {needsAuthName && (
            <Field id={idOf('authname')} tip="authName" {...gtip('api')} label={a.authMode === 'header' ? t('api.auth.nameHeader') : t('api.auth.nameQuery')} hint={t('api.auth.nameHint')} error={fieldErr('api.authName')} required>
              <input {...ariaFor(idOf('authname'), 'api.authName')} className={cn(inputCls, 'font-mono')} value={a.authName} autoComplete="off" placeholder={a.authMode === 'header' ? 'X-API-Key' : 'api_key'} onChange={(e) => setIn('api', { authName: e.target.value })} />
            </Field>
          )}
          {a.authMode !== 'none' && (
            <Field id={idOf('key')} tip="key" {...gtip('api')} label={a.authMode === 'basic' ? t('api.key.labelBasic') : t('api.key.label')} hint={credHint} error={fieldErr('token')} className={needsAuthName ? 'sm:col-span-2' : ''}>
              <input {...ariaFor(idOf('key'), 'token')} type="password" className={cn(inputCls, 'font-mono')} value={draft.cred.token} autoComplete="new-password" placeholder={secretPlaceholder} onChange={(e) => setIn('cred', { token: e.target.value })} />
            </Field>
          )}
        </div>
      </section>

      <section className={sectionCls} aria-labelledby={idOf('resp-title')}>
        <h3 id={idOf('resp-title')} className={sectionTitleCls}><List className="w-4 h-4 text-emerald-400" aria-hidden="true" />{t('api.response')}</h3>
        <fieldset className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <legend className={labelCls}>{t('api.format.label')}</legend>
          {['json', 'lines'].map((f) => (
            <label key={f} className="inline-flex items-center gap-2 text-[13px] text-foreground cursor-pointer">
              <input type="radio" name={idOf('format')} checked={a.format === f} onChange={() => setIn('api', { format: f })} className="accent-[var(--primary)]" />{t(`api.format.${f}`)}
            </label>
          ))}
        </fieldset>
        {a.format === 'json' && (
          <>
            <Field id={idOf('arraypath')} tip="arrayPath" {...gtip('api')} label={t('api.arrayPath.label')} hint={t('api.arrayPath.hint')} error={fieldErr('api.arrayPath')} optional>
              <input {...ariaFor(idOf('arraypath'), 'api.arrayPath')} className={cn(inputCls, 'font-mono')} value={a.arrayPath} autoComplete="off" spellCheck={false} placeholder="data.proxies" onChange={(e) => setIn('api', { arrayPath: e.target.value })} />
            </Field>
            <fieldset>
              <legend className={labelCls}>{t('api.fields.title')}</legend>
              <p className={cn(hintCls, 'mb-3 mt-0')}>{t('api.fields.hint')}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {['host', 'port', 'username', 'password', 'protocol', 'country', 'expiry', 'id'].map((k) => (
                  <Field key={k} id={idOf(`f-${k}`)} {...(k === 'host' ? { tip: 'host', ...gtip('api') } : {})} label={t(`api.fields.${k}`)} error={fieldErr(`api.fields.${k}`)} required={k === 'host' || k === 'port'}>
                    <input {...ariaFor(idOf(`f-${k}`), `api.fields.${k}`)} className={cn(inputCls, 'font-mono')} value={a[k]} autoComplete="off" spellCheck={false} onChange={(e) => setIn('api', { [k]: e.target.value })} />
                  </Field>
                ))}
              </div>
              <Field id={idOf('f-line')} className="mt-3" label={t('api.fields.line')} hint={t('api.fields.lineHint')} error={fieldErr('api.fields.line')} optional>
                <input {...ariaFor(idOf('f-line'), 'api.fields.line')} className={cn(inputCls, 'font-mono')} value={a.line} autoComplete="off" spellCheck={false} onChange={(e) => setIn('api', { line: e.target.value })} />
              </Field>
            </fieldset>
          </>
        )}
        <Field id={idOf('defproto')} label={t('api.defaultProtocol.label')}>
          <select id={idOf('defproto')} className={selectCls} style={chevronStyle} value={a.defaultProtocol} onChange={(e) => setIn('api', { defaultProtocol: e.target.value })}>{PROTOCOL_CHOICES.map((p) => <option key={p} value={p}>{p}</option>)}</select>
        </Field>
      </section>

      <section className={sectionCls} aria-labelledby={idOf('rot-title')}>
        <h3 id={idOf('rot-title')} className={sectionTitleCls}><ShieldCheck className="w-4 h-4 text-amber-400" aria-hidden="true" />{t('api.rotate.title')}</h3>
        <p className={hintCls}>{t('api.rotate.hint')}</p>
        <div className="grid grid-cols-1 sm:grid-cols-[1fr_120px] gap-4">
          <Field id={idOf('roturl')} tip="rotateUrl" {...gtip('rotate')} label={t('api.rotate.url')} error={fieldErr('api.rotate.url')} optional>
            <input {...ariaFor(idOf('roturl'), 'api.rotate.url')} type="url" className={cn(inputCls, 'font-mono')} value={a.rotateUrl} autoComplete="off" placeholder="https://api.example.com/v1/proxies/{id}/rotate" onChange={(e) => setIn('api', { rotateUrl: e.target.value })} />
          </Field>
          <Field id={idOf('rotmethod')} label={t('api.rotate.method')}>
            <select id={idOf('rotmethod')} className={selectCls} style={chevronStyle} value={a.rotateMethod} onChange={(e) => setIn('api', { rotateMethod: e.target.value })}><option value="GET">GET</option><option value="POST">POST</option></select>
          </Field>
        </div>
      </section>
    </div>
  );

  const stepList = (
    <section className={sectionCls} aria-labelledby={idOf('list-title')}>
      <h3 id={idOf('list-title')} className={sectionTitleCls}><List className="w-4 h-4 text-sky-400" aria-hidden="true" />{t('list.link.label')}</h3>
      <Field id={idOf('link')} tip="listLink" {...gtip('list')} label={t('list.link.label')} hint={`${t('list.link.hint')} ${editing ? t('login.keepSaved') : ''}`.trim()} error={fieldErr('token')} required={!editing}>
        <input {...ariaFor(idOf('link'), 'token')} type="password" className={cn(inputCls, 'font-mono')} value={draft.cred.token} autoComplete="new-password" placeholder={editing ? '••••••••' : 'https://lists.example.com/get?key=…'} onChange={(e) => setIn('cred', { token: e.target.value })} />
      </Field>
      <Field id={idOf('listproto')} label={t('list.defaultProtocol.label')}>
        <select id={idOf('listproto')} className={selectCls} style={chevronStyle} value={draft.list.defaultProtocol} onChange={(e) => setIn('list', { defaultProtocol: e.target.value })}>{PROTOCOL_CHOICES.map((p) => <option key={p} value={p}>{p}</option>)}</select>
      </Field>
    </section>
  );

  const advanced = draft.template === 'gateway' ? null : (
    <section className={sectionCls} aria-labelledby={idOf('adv-title')}>
      <h3 id={idOf('adv-title')} className={sectionTitleCls}>{t('advanced.title')}</h3>
      <div className="flex items-start justify-between gap-4">
        <span className="min-w-0"><span className="block text-[13px] font-medium text-foreground">{t('advanced.allowHttp.label')}</span><span className="block text-[12px] text-muted-foreground">{t('advanced.allowHttp.hint')}</span></span>
        <Switch checked={draft.allowHttp} onChange={(v) => set({ allowHttp: v })} label={t('advanced.allowHttp.label')} />
      </div>
      {draft.allowHttp && <p role="alert" className="flex items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12.5px] text-[color-mix(in_srgb,var(--color-amber-500)_45%,var(--foreground))]"><AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />{t('advanced.allowHttp.warning')}</p>}
      <div className="flex items-start justify-between gap-4">
        <span className="min-w-0"><span className="block text-[13px] font-medium text-foreground">{t('advanced.allowLocal.label')}</span><span className="block text-[12px] text-muted-foreground">{t('advanced.allowLocal.hint')}</span></span>
        <Switch checked={draft.allowLocal} onChange={(v) => set({ allowLocal: v })} label={t('advanced.allowLocal.label')} />
      </div>
    </section>
  );

  const fillBar = (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-border px-4 py-3">
      <Button type="button" variant="secondary" size="sm" onClick={fillExample}><FlaskConical className="w-4 h-4" aria-hidden="true" />{t('help.fill.button')}</Button>
      <p className="min-w-[12rem] flex-1 text-[12px] text-muted-foreground">{t('help.fill.hint')}</p>
    </div>
  );
  const exampleNow = usesExampleValues(draft);
  const stepSettings = (
    <div className="space-y-4">
      {fillBar}
      {exampleOn && exampleNow && <p role="status" className="flex items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12.5px] text-[color-mix(in_srgb,var(--color-amber-500)_45%,var(--foreground))]"><AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />{t('help.fill.notice')}</p>}
      {draft.template === 'gateway' ? stepGateway : draft.template === 'api' ? stepApi : stepList}
      {advanced}
    </div>
  );

  const r = testFresh ? test.result : null;
  const stepTest = (
    <div className="space-y-4">
      <section className={sectionCls} aria-labelledby={idOf('test-title')}>
        <h3 id={idOf('test-title')} className={sectionTitleCls}><FlaskConical className="w-4 h-4 text-sky-400" aria-hidden="true" />{t('test.title')}</h3>
        <p className={hintCls}>{t('test.hint')}</p>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" onClick={runTest} isLoading={testing} disabled={Boolean(denyReason)}>{testing ? null : <FlaskConical className="w-4 h-4" aria-hidden="true" />}{testing ? t('test.running') : (test ? t('test.again') : t('test.run'))}</Button>
          {testing && <span className="inline-flex items-center gap-2 text-[12.5px] text-muted-foreground" role="status"><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />{t('test.running')}</span>}
        </div>
        {test && !testFresh && <p role="status" className="text-[12.5px] text-amber-400">{t('test.stale')}</p>}
        {r && r.ok && (
          <div role="status" className="space-y-2">
            <p className="inline-flex items-center gap-2 text-[13px] font-medium text-emerald-400"><CheckCircle2 className="w-4 h-4" aria-hidden="true" />{t('test.passed')}</p>
            <p className="text-[12.5px] text-muted-foreground">{t('test.counts', { parsed: r.parsed, skipped: r.skipped, expired: r.expired })}</p>
            {r.probe && r.probe.success && <p className="text-[12.5px] text-muted-foreground">{r.probe.ip ? t('test.probe', { ip: r.probe.ip }) : t('test.probeNoIp')}</p>}
            {r.rotate && <p className="text-[12.5px] text-muted-foreground">{t('test.rotate')}</p>}
            {(r.warnings || []).map((w) => <p key={w} className="text-[12.5px] text-amber-400">{t(`test.warn.${w}`, { defaultValue: w })}</p>)}
          </div>
        )}
        {r && r.preview && r.preview.length > 0 && (
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-start text-[12.5px]" aria-label={t('test.tableLabel')}>
              <caption className="sr-only">{t('test.showing', { count: r.preview.length })}</caption>
              <thead className="bg-surface text-muted-foreground text-[11px] uppercase tracking-wider"><tr>{['host', 'port', 'protocol', 'country', 'password'].map((c) => <th key={c} scope="col" className="px-3 py-2 text-start">{t(`test.col.${c}`)}</th>)}</tr></thead>
              <tbody className="divide-y divide-border font-mono">
                {r.preview.map((row, i) => (
                  <tr key={`${row.host}:${row.port}:${i}`}><td className="px-3 py-1.5">{row.host}</td><td className="px-3 py-1.5">{row.port}</td><td className="px-3 py-1.5">{row.protocol}</td><td className="px-3 py-1.5">{row.country || '—'}</td><td className="px-3 py-1.5 text-muted-foreground">{row.password || '—'}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {r && !r.ok && r.error && (
          <p role="alert" className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2.5 text-[13px] text-red-400"><X className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" /><span><strong className="font-semibold">{t('test.failed')}</strong> {errText(r.error)}</span></p>
        )}
      </section>

      <section className={sectionCls} aria-labelledby={idOf('save-title')}>
        <h3 id={idOf('save-title')} className={sectionTitleCls}><ShieldCheck className="w-4 h-4 text-emerald-400" aria-hidden="true" />{t('save.button')}</h3>
        {denyReason && <p role="note" className="text-[12.5px] text-muted-foreground">{denyReason}</p>}
        {exampleNow && <p role="alert" className="flex items-start gap-1.5 text-[12.5px] text-amber-400"><AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />{t('help.fill.blocked')}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" onClick={save} isLoading={saving} disabled={!testOk || exampleNow || Boolean(denyReason)}>{saving ? null : <ShieldCheck className="w-4 h-4" aria-hidden="true" />}{saving ? t('save.saving') : t('save.button')}</Button>
        </div>
        {!testOk && (
          <div className="space-y-2">
            <p className={hintCls}>{t('save.needTest')}</p>
            <label className="flex items-center gap-2 text-[12.5px] text-foreground cursor-pointer">
              <input type="checkbox" checked={anyway} onChange={(e) => setAnyway(e.target.checked)} className="accent-[var(--primary)]" />{t('save.anywayAck')}
            </label>
            <Button type="button" variant="secondary" size="sm" onClick={save} disabled={!anyway || saving || exampleNow || Boolean(denyReason)}>{t('save.anyway')}</Button>
          </div>
        )}
      </section>
    </div>
  );

  const bodies = [stepIdentity, stepType, stepSettings, stepTest];
  // A message that belongs to no field on this step (a server error) shows above the step.
  const looseError = error && !fieldErrShown(error, step) && (step === 3 ? !error.field && !(r && !r.ok) : stepOfField(error.field) === step) ? error : null;

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 px-5 py-4 border-b border-border">
        <div className="min-w-[12rem] flex-1">
          <h2 className="text-[17px] font-semibold text-foreground font-display">{editing ? t('titleEdit', { name: initial ? initial.name : draft.name }) : t('title')}</h2>
          <p className="text-[12.5px] text-muted-foreground mt-0.5">{t('subtitle')}</p>
        </div>
        <Button type="button" variant="secondary" size="sm" onClick={() => openGuide()}><BookOpen className="w-4 h-4" aria-hidden="true" />{t('guide.open')}</Button>
        <Button type="button" variant="secondary" size="sm" onClick={onClose}><ArrowLeft className="w-4 h-4 rtl:rotate-180" aria-hidden="true" />{t('close')}</Button>
      </div>

      {imported && <p role="status" className="mx-5 mt-4 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2.5 text-[12.5px] text-foreground">{t('importedNotice', { name: imported.draft.name })}{imported.warnings && imported.warnings.length ? ` ${t('importedSecretsIgnored')}` : ''}</p>}

      <nav aria-label={t('stepsLabel')} className="px-5 pt-4">
        <ol className="flex flex-wrap gap-2">
          {STEPS.map((key, i) => (
            <li key={key}>
              <button type="button" aria-current={i === step ? 'step' : undefined} onClick={() => jump(i)} className={cn('inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-[12.5px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary transition-colors', i === step ? 'border-primary bg-primary/10 text-foreground' : i < step ? 'border-border text-foreground hover:border-border-strong' : 'border-border text-muted-foreground hover:text-foreground')}>
                <span className={cn('grid place-items-center w-5 h-5 rounded-full text-[11px]', i < step ? 'bg-emerald-500/20 text-emerald-400' : 'bg-secondary')} aria-hidden="true">{i < step ? '✓' : i + 1}</span>
                {t(`steps.${key}`)}
              </button>
            </li>
          ))}
        </ol>
      </nav>

      <div className="p-5 space-y-4">
        <h3 ref={headingRef} tabIndex={-1} className="text-[15px] font-semibold text-foreground outline-none">{t('stepOf', { current: step + 1, total: STEPS.length })}: {t(`steps.${STEPS[step]}`)}</h3>
        <p className="-mt-2 text-[12.5px] text-muted-foreground"><button type="button" onClick={() => openGuide()} className="inline-flex items-center gap-1.5 rounded font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"><BookOpen className="h-3.5 w-3.5" aria-hidden="true" />{t('guide.openLong')}</button></p>
        {looseError && <p role="alert" className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2.5 text-[13px] text-red-400"><X className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />{errText(looseError)}</p>}
        {bodies[step]}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border">
          <Button type="button" variant="secondary" onClick={() => (step === 0 ? onClose() : go(step - 1))}><ArrowLeft className="w-4 h-4 rtl:rotate-180" aria-hidden="true" />{step === 0 ? t('close') : t('back')}</Button>
          {step < STEPS.length - 1 && <Button type="button" onClick={next}>{t('next')}<ArrowRight className="w-4 h-4 rtl:rotate-180" aria-hidden="true" /></Button>}
        </div>
      </div>
      <CustomProviderGuide open={guideOpen} onOpenChange={setGuideOpen} section={guideSection} template={draft.template} onUseType={(type) => { set({ template: type }); setGuideOpen(false); setStep(1); }} />
    </Card>
  );
}

// An error with a field of its own is drawn by that field's Field, so the loose banner skips it.
const SHOWN_FIELDS = new Set(['name', 'logo', 'dashboardUrl', 'gateway.host', 'gateway.httpPort', 'gateway.socksPort', 'gateway.usernamePattern', 'username', 'password', 'token', 'api.url', 'api.authName', 'api.arrayPath', 'api.rotate.url', 'api.fields.line']);
function fieldErrShown(error, step) {
  const f = error.field || '';
  return (step === 0 || step === 2) && (SHOWN_FIELDS.has(f) || f.startsWith('api.fields.'));
}
