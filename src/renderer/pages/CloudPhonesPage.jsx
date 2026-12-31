import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink, Info, Loader2, MonitorSmartphone, Play, RefreshCw, Smartphone, Square, TriangleAlert } from 'lucide-react';
import PageHeader from '@/components/PageHeader.jsx';
import Button from '@/components/ui/Button.jsx';
import Combobox from '@/components/ui/Combobox.jsx';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/Dialog.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { cn } from '@/lib/utils.js';

const call = (op, args) => softglazeApi.cloudPhones.call(op, args);
// power false: rented by the day or month, always on, nothing to start or stop.
const running = (p) => p.power !== false && (p.status === 'on' || p.status === 'starting');
const gettingReady = (p) => p.status === 'starting' || p.status === 'configuring';
const needsSetup = (p) => p.status === 'setup' || p.status === 'failed';
const noStart = (p) => ['expired', 'overdue', 'setup', 'failed', 'configuring'].includes(p.status);
const DOT = { on: 'bg-success', starting: 'bg-warning', configuring: 'bg-warning', off: 'bg-muted-foreground/50', setup: 'bg-warning', expired: 'bg-destructive', overdue: 'bg-destructive', failed: 'bg-destructive', unknown: 'bg-muted-foreground/50' };
const MAX_POLLS = 20; // 5 minutes, then only Refresh asks again
const TALL = { minHeight: 40 };

function since(iso, now, lang) {
  const m = Math.max(0, Math.floor((now - Date.parse(iso)) / 60000));
  const part = (n, unit) => new Intl.NumberFormat(lang, { style: 'unit', unit, unitDisplay: 'short' }).format(n);
  return m < 60 ? part(m, 'minute') : `${part(Math.floor(m / 60), 'hour')} ${part(m % 60, 'minute')}`;
}

// Cloud phones (phase 0, off in normal builds): the person's own phones at GeeLark, VMOS Cloud or DuoPlus. Rules live in main
// (src/main/cloudPhones/service.js); this page never holds a saved key or a screen address.
export default function CloudPhonesPage() {
  const { t, i18n } = useTranslation('cloudPhones');
  const [state, setState] = useState(null);
  const [phones, setPhones] = useState(null);
  const [listErrors, setListErrors] = useState({});
  const [shareLeft, setShareLeft] = useState(0);
  const [profiles, setProfiles] = useState([]);
  const [proxies, setProxies] = useState([]);
  const [busy, setBusy] = useState(''); // 'list' | 'all' | '<phone key>' | 'provider'
  const [msg, setMsg] = useState(null); // { tone: 'ok' | 'bad', text }
  const [keyFor, setKeyFor] = useState(null);
  const [ask, setAsk] = useState(null); // { title, body, label, danger, run }
  const [now, setNow] = useState(Date.now());

  const errText = useCallback((e) => {
    const code = String((e && e.code) || e || '').replace(/^PHONES_/, '');
    return t(`errors.${code}`, { defaultValue: t('errors.PROVIDER') });
  }, [t]);
  const names = useMemo(() => Object.fromEntries(((state && state.providers) || []).map((p) => [p.id, p])), [state]);

  const refresh = useCallback(async () => {
    setBusy('list');
    try {
      const r = await call('list');
      setPhones(r.phones); setListErrors(r.errors || {}); setShareLeft(r.shareLeft || 0); setNow(Date.now());
    } catch (e) { setPhones((p) => p || []); setMsg({ tone: 'bad', text: errText(e) }); } finally { setBusy(''); }
  }, [errText]);

  useEffect(() => {
    let live = true;
    call('state').then((s) => {
      if (!live) return;
      setState(s);
      if (!s.enabled) return;
      refresh();
      if (!s.canManage) return;
      softglazeApi.profiles.list({}).then((r) => { if (live) setProfiles(r || []); }).catch(() => {});
      softglazeApi.proxies.list({ scope: 'paid' }).then((r) => { if (live) setProxies(r || []); }).catch(() => {});
    }).catch(() => { if (live) setState({ enabled: false }); });
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The clock of "since started" moves each minute; the provider is asked only while a phone is getting ready.
  const waiting = (phones || []).some(gettingReady);
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 60000); return () => clearInterval(id); }, []);
  useEffect(() => {
    if (!waiting) return undefined;
    let polls = 0;
    const id = setInterval(() => {
      if (document.hidden) return;
      polls += 1;
      if (polls >= MAX_POLLS) clearInterval(id);
      refresh();
    }, 15000);
    return () => clearInterval(id);
  }, [waiting, refresh]);

  async function act(p, op, args, done) {
    setBusy(`${p.provider}:${p.id}`); setMsg(null);
    try {
      await call(op, { provider: p.provider, phoneId: p.id, ...args });
      if (done) setMsg({ tone: 'ok', text: t(done, { name: p.name }) });
      if (op !== 'open') await refresh();
    } catch (e) { setMsg({ tone: 'bad', text: errText(e) }); } finally { setBusy(''); }
  }
  async function stopAll() {
    setBusy('all'); setMsg(null);
    try {
      const r = await call('stopAll');
      const parts = [t('done.stoppedAll', { count: r.stopped })];
      if (r.alwaysOn) parts.push(t('done.alwaysOn', { count: r.alwaysOn }));
      if (r.failed.length) parts.push(t('done.failed', { names: r.failed.map((f) => f.name).join(', ') }));
      if (r.unread.length) parts.push(t('done.unread', { names: r.unread.map((id) => names[id]?.name || id).join(', ') }));
      setMsg({ tone: r.failed.length || r.unread.length ? 'bad' : 'ok', text: parts.join(' ') });
      await refresh();
    } catch (e) { setMsg({ tone: 'bad', text: errText(e) }); } finally { setBusy(''); }
  }
  async function disconnect(p) {
    setBusy('provider'); setMsg(null);
    try {
      const s = await call('disconnect', { provider: p.id });
      setState((o) => ({ ...o, ...s }));
      if (s.shareLeft) setMsg({ tone: 'bad', text: t('done.shareLeft') });
      await refresh();
    } catch (e) { setMsg({ tone: 'bad', text: errText(e) }); } finally { setBusy(''); }
  }

  const profileOptions = useMemo(() => [{ value: '', label: t('table.noProfile') }, ...profiles.map((p) => ({ value: String(p.id), label: p.title }))], [profiles, t]);
  const proxyOptions = useMemo(() => [{ value: 'none', label: t('table.noProxy') }, ...proxies.map((p) => ({ value: String(p.id), label: p.name, hint: `${p.type} ${p.host}` }))], [proxies, t]);

  if (!state) return <p className="p-7 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /></p>;
  if (!state.enabled) return <p className="p-7 text-sm text-muted-foreground">{t('off')}</p>;

  const list = phones || [];
  const on = list.filter(running);
  const anyConnected = state.providers.some((p) => p.connected);
  const locked = busy !== '';
  const cols = state.canManage ? 'lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_auto]' : 'lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1.1fr)_auto]';

  return (
    <div>
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={<>
          <Button variant="secondary" style={TALL} onClick={refresh} disabled={locked || !anyConnected}>
            <RefreshCw className={cn('h-4 w-4', busy === 'list' && 'animate-spin motion-reduce:animate-none')} aria-hidden="true" />{t('refresh')}
          </Button>
          <Button variant="danger" style={TALL} disabled={locked || !on.length} onClick={() => setAsk({ title: t('confirm.stopAllTitle'), body: t('confirm.stopAll'), label: t('stopAll'), danger: true, run: stopAll })}>
            <Square className="h-4 w-4" aria-hidden="true" />{on.length ? t('stopAllCount', { count: on.length }) : t('stopAll')}
          </Button>
        </>}
      />

      <div className="space-y-5">
        {on.length > 0 && (
          <p role="status" className="flex items-start gap-3 rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-foreground">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
            <span>{on.length === 1 ? t('running.one') : t('running.many', { count: on.length })}</span>
          </p>
        )}
        {shareLeft > 0 && (
          <p role="alert" className="flex items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-foreground">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
            <span>{t('shareLeft', { count: shareLeft })}</span>
          </p>
        )}
        {msg && (
          <p role={msg.tone === 'bad' ? 'alert' : 'status'} className={cn('rounded-lg border px-4 py-3 text-sm text-foreground', msg.tone === 'bad' ? 'border-destructive/40 bg-destructive/10' : 'border-success/40 bg-success/10')}>{msg.text}</p>
        )}

        {state.canManage && (
          <section aria-labelledby="cp-providers" className="rounded-xl border border-border bg-card">
            <h2 id="cp-providers" className="border-b border-border px-5 py-3.5 text-base font-semibold text-foreground">{t('providers.title')}</h2>
            <ul className="divide-y divide-border">
              {state.providers.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4">
                  <div className="min-w-0 flex-1 basis-80">
                    <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="text-sm font-semibold text-foreground">{p.name}</span>
                      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                        <span className={cn('h-2 w-2 rounded-full', p.connected ? 'bg-success' : 'bg-muted-foreground/50')} aria-hidden="true" />
                        {t(p.connected ? 'providers.connected' : 'providers.notConnected')}
                      </span>
                    </p>
                    <p className="mt-1 text-sm text-muted-foreground">{t(`providers.${p.id}`)}</p>
                    {listErrors[p.id] && <p role="alert" className="mt-1.5 text-sm text-destructive">{errText(listErrors[p.id])}</p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="ghost" style={TALL} onClick={() => window.open(p.site)}><ExternalLink className="h-4 w-4" aria-hidden="true" />{t('providers.website', { name: p.name })}</Button>
                    {p.connected && <Button variant="ghost" style={TALL} disabled={locked} onClick={() => setAsk({ title: t('confirm.disconnectTitle', { name: p.name }), body: t('confirm.disconnect'), label: t('providers.disconnect'), danger: true, run: () => disconnect(p) })}>{t('providers.disconnect')}</Button>}
                    <Button variant={p.connected ? 'secondary' : 'primary'} style={TALL} disabled={locked} onClick={() => setKeyFor(p)}>{t(p.connected ? 'providers.changeKey' : 'providers.connect')}</Button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section aria-labelledby="cp-phones" className="rounded-xl border border-border bg-card">
          <h2 id="cp-phones" className="border-b border-border px-5 py-3.5 text-base font-semibold text-foreground">{t('table.title')}</h2>
          {phones === null ? (
            <p className="px-5 py-10 text-muted-foreground"><Loader2 className="mx-auto h-5 w-5 animate-spin" aria-hidden="true" /></p>
          ) : !list.length ? (
            <div className="flex flex-col items-center px-5 py-12 text-center">
              <Smartphone className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
              <h3 className="mt-3 text-sm font-semibold text-foreground">{t(!state.canManage ? 'empty.memberTitle' : anyConnected ? 'empty.phonesTitle' : 'empty.connectTitle')}</h3>
              <p className="mt-1 text-sm text-muted-foreground">{t(!state.canManage ? 'empty.member' : anyConnected ? 'empty.phones' : 'empty.connect')}</p>
            </div>
          ) : (
            <>
              <div aria-hidden="true" className={cn('hidden gap-3 border-b border-border px-5 py-2.5 text-xs font-medium text-muted-foreground lg:grid xl:gap-4', cols)}>
                <span>{t('table.phone')}</span><span>{t('table.status')}</span><span>{t('table.profile')}</span>{state.canManage && <span>{t('table.proxy')}</span>}<span className="w-[16.5rem]">{t('table.actions')}</span>
              </div>
              <ul className="divide-y divide-border">
                {list.map((p) => {
                  const key = `${p.provider}:${p.id}`;
                  const prov = names[p.provider];
                  const isOn = running(p);
                  return (
                    <li key={key} className={cn('grid grid-cols-2 items-center gap-3 px-5 py-4 xl:gap-4', cols)}>
                      <div className="min-w-0">
                        <p dir="auto" className="truncate text-sm font-medium text-foreground rtl:text-right" title={p.name}>{p.name}</p>
                        <p dir="auto" className="mt-0.5 truncate text-xs text-muted-foreground rtl:text-right">{[prov.name, p.system, p.model].filter(Boolean).join(' · ')}</p>
                      </div>
                      <div className="min-w-0 text-sm">
                        <p className="flex items-center gap-2 text-foreground"><span className={cn('h-2 w-2 shrink-0 rounded-full', DOT[p.status])} aria-hidden="true" />{t(`status.${p.status}`)}</p>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {needsSetup(p) ? t('table.setup', { provider: prov.name })
                            : isOn && p.startedAt ? t('table.startedHere', { time: since(p.startedAt, now, i18n.language) })
                            : p.expiresAt ? t('table.until', { date: new Date(p.expiresAt).toLocaleDateString(i18n.language) })
                              : p.billing === 'minute' ? t('table.perMinute') : p.billing === 'month' ? t('table.perMonth') : ''}
                        </p>
                      </div>
                      <div className="min-w-0">
                        <p aria-hidden="true" className="mb-1 text-xs text-muted-foreground lg:hidden">{t('table.profile')}</p>
                        {state.canManage
                          ? <Combobox label={t('table.profile')} className="h-10" value={p.profileId ? String(p.profileId) : ''} options={profileOptions} disabled={locked} onChange={(v) => act(p, 'link', { profileId: v || null }, 'done.link')} />
                          : <p className="truncate text-sm text-foreground">{p.profileTitle}</p>}
                      </div>
                      {state.canManage && (
                        <div className="min-w-0">
                          <p aria-hidden="true" className="mb-1 text-xs text-muted-foreground lg:hidden">{t('table.proxy')}</p>
                          <Combobox label={t('table.proxy')} className="h-10" value={p.proxyId ? String(p.proxyId) : ''} placeholder={t('table.proxyUnknown')} options={proxyOptions} disabled={locked || p.status === 'starting' || noStart(p)} onChange={(v) => act(p, 'setProxy', { proxyId: v === 'none' ? null : v }, 'done.proxy')} />
                        </div>
                      )}
                      <div className="col-span-2 flex items-center gap-2 lg:col-span-1 lg:w-[16.5rem] [&_svg]:shrink-0">
                        {p.power === false
                          ? <span className="min-w-24 text-center text-xs text-muted-foreground">{t('table.alwaysOn')}</span>
                          : isOn
                          ? <Button variant="danger" style={TALL} className="min-w-24 whitespace-nowrap px-3" disabled={locked} onClick={() => act(p, 'stop', {}, 'done.stopped')}><Square className="h-4 w-4" aria-hidden="true" />{t('stop')}</Button>
                          : <Button style={TALL} className="min-w-24 whitespace-nowrap px-3" disabled={locked || noStart(p)} onClick={() => setAsk({ title: t('confirm.startTitle', { name: p.name }), body: t('confirm.start', { provider: prov.name }), label: t('start'), run: () => act(p, 'start', {}, 'done.started') })}><Play className="h-4 w-4" aria-hidden="true" />{t('start')}</Button>}
                        {prov.features.screen && !needsSetup(p)
                          ? <Button variant="secondary" style={TALL} className="flex-1 whitespace-nowrap lg:px-2" disabled={locked || p.status !== 'on'}
                            onClick={() => (prov.features.share ? setAsk({ title: t('confirm.screenTitle', { name: p.name }), body: t('confirm.screen', { provider: prov.name }), label: t('open'), run: () => act(p, 'open') }) : act(p, 'open'))}><MonitorSmartphone className="h-4 w-4" aria-hidden="true" />{t('open')}</Button>
                          : <Button variant="secondary" style={TALL} className="flex-1 whitespace-nowrap lg:px-2" onClick={() => window.open(prov.console)}><ExternalLink className="h-4 w-4" aria-hidden="true" />{t('openSite')}</Button>}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </section>

        <p className="flex items-start gap-3 text-sm text-muted-foreground"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /><span>{t('note')}</span></p>
      </div>

      {keyFor && <KeyDialog provider={keyFor} errText={errText} onClose={() => setKeyFor(null)} onSaved={(s) => { setState((o) => ({ ...o, ...s })); setKeyFor(null); refresh(); }} />}
      {ask && (
        <Dialog open onOpenChange={(o) => { if (!o) setAsk(null); }}>
          <DialogContent title={ask.title} className="max-w-lg">
            <DialogHeader><DialogTitle>{ask.title}</DialogTitle><DialogDescription>{ask.body}</DialogDescription></DialogHeader>
            <DialogFooter>
              <Button variant="ghost" style={TALL} onClick={() => setAsk(null)}>{t('key.cancel')}</Button>
              <Button variant={ask.danger ? 'danger' : 'primary'} style={TALL} onClick={() => { const { run } = ask; setAsk(null); run(); }}>{ask.label}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function KeyDialog({ provider, errText, onClose, onSaved }) {
  const { t } = useTranslation('cloudPhones');
  const [vals, setVals] = useState({});
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const title = t('key.title', { name: provider.name });
  async function save(e) {
    e.preventDefault(); setSaving(true); setErr('');
    try { onSaved(await call('connect', { provider: provider.id, secrets: vals })); } catch (x) { setErr(errText(x)); setSaving(false); }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <DialogContent title={title} className="max-w-lg">
        <form onSubmit={save}>
          <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{t(`key.${provider.id}`)}</DialogDescription></DialogHeader>
          <DialogBody className="space-y-4">
            {provider.fields.map((f, i) => (
              <label key={f} className="block text-sm font-medium text-foreground">
                {t(`key.${f}`)}
                <input type="password" autoComplete="off" spellCheck={false} autoFocus={i === 0} required value={vals[f] || ''} onChange={(e) => setVals((v) => ({ ...v, [f]: e.target.value }))} className="mt-1.5 h-10 w-full rounded-md border border-border bg-input-background px-3 text-sm text-foreground" />
              </label>
            ))}
            <p className="text-sm text-muted-foreground">{t('key.safe', { name: provider.name })}</p>
            {err && <p role="alert" className="text-sm text-destructive">{err}</p>}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" style={TALL} onClick={onClose} disabled={saving}>{t('key.cancel')}</Button>
            <Button type="submit" style={TALL} isLoading={saving}>{t('key.save')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
