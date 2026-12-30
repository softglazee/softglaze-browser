import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import i18next from 'i18next';
import { Check, Copy, KeyRound, Loader2, Lock, Plus, RefreshCw, Sparkles, Trash2, UserRound, X as XIcon } from 'lucide-react';
import PageHeader from '@/components/PageHeader.jsx';
import { PLATFORM_NAMES } from '@/components/SocialIcons.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import SocialShopPage from '@/pages/SocialShopPage.jsx';
import AddonsLinkCard from '@/components/addons/AddonsLinkCard.jsx';
import { PcLimitNotice } from '@/components/addons/AddonCards.jsx';
import PlatformBuyButton, { FacebookNote } from '@/components/addons/PlatformBuyButton.jsx';
import SocialTabs, { SOCIAL_TABS } from '@/components/social/SocialTabs.jsx';
import { PEOPLE_CHANGED } from '@/components/social/SocialAppShell.jsx';
import { AddPersonDialog, RightAccountDialog } from '@/components/social/AppDialogs.jsx';
import ComposeTab from '@/components/social/ComposeTab.jsx';
import HomeTab from '@/components/social/HomeTab.jsx';
import CalendarTab from '@/components/social/CalendarTab.jsx';
import LibraryTab from '@/components/social/LibraryTab.jsx';
import PeopleView from '@/components/social/PeopleView.jsx';
import PlatformBadge from '@/components/social/PlatformBadge.jsx';
import PlanImport from '@/components/social/PlanImport.jsx';
import { usePermissions } from '@/lib/usePermissions.js';
import PostsTab from '@/components/social/PostsTab.jsx';
import { ConnectAddressField, OwnerAccessCard } from '@/components/SocialOwnerAccess.jsx';
import ConfirmDialog from '@/components/tools/ConfirmDialog.jsx';
import { PLATFORM_ORDER, groupByProfile, offerPrice, usageLabel } from '@/lib/socialUi.mjs';

const primaryBtn = 'min-h-10 px-4 rounded-lg text-[13px] font-semibold text-white bg-primary hover:bg-primary-hover disabled:opacity-50 inline-flex items-center justify-center gap-2';
const secondaryBtn = 'min-h-10 px-3 rounded-lg text-[13px] font-semibold border border-border text-foreground hover:bg-secondary disabled:opacity-50 inline-flex items-center justify-center gap-2';
const fieldCls = 'w-full min-h-10 px-3 rounded-lg border border-border bg-background text-[13px] text-foreground placeholder:text-muted-foreground';

const STATUS_TONE = {
  connected: 'var(--success)',
  needs_reconnect: 'var(--warning)',
  revoked: 'var(--destructive)'
};

function StatusDot({ status, label }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground">
      <span className="h-2 w-2 rounded-full shrink-0" style={{ background: STATUS_TONE[status] || 'var(--muted-foreground)' }} aria-hidden="true" />
      {label}
    </span>
  );
}

function Avatar({ url, name }) {
  const [bad, setBad] = useState(false);
  if (url && !bad) return <img src={url} alt="" width="32" height="32" className="h-8 w-8 rounded-full object-cover bg-secondary shrink-0" referrerPolicy="no-referrer" onError={() => setBad(true)} />;
  return <span className="h-8 w-8 rounded-full bg-secondary grid place-items-center text-[12px] font-semibold text-muted-foreground shrink-0" aria-hidden="true">{String(name || '?').slice(0, 1).toUpperCase()}</span>;
}

// One platform slot of a person: the connected account(s), or a Connect button.
// How a platform can be connected right now: 'direct' (from this app), 'relay' (through the SoftGlaze connect service),
// 'notSetUp' (the service has no keys for it yet) or 'soon' (this build has no connect service).
function connectMode(platform, status) {
  const info = ((status && status.platforms) || []).find((p) => p.id === platform) || {};
  if (info.direct) return { kind: 'direct' };
  if (!info.relay) return { kind: 'soon' };
  const av = status.relayAvailable;
  if (!av) return { kind: 'relay', variants: platform === 'instagram' ? ['instagram', 'facebook'] : [null] };
  if (platform === 'instagram') {
    // Instagram Login first: the person signs in with Instagram directly. Through a Facebook Page only when that is all there is.
    const variants = ['instagram', 'facebook'].filter((v) => av.instagram && av.instagram[v]);
    return variants.length ? { kind: 'relay', variants } : { kind: 'notSetUp' };
  }
  return av[platform] ? { kind: 'relay', variants: [null] } : { kind: 'notSetUp' };
}

function PlatformSlot({ platform, accounts, mode, busy, full, bought = true, offers, onConnect, onReconnect, onDisconnect, t }) {
  const name = PLATFORM_NAMES[platform];
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 border-t border-border first:border-t-0">
      <span className="flex items-center gap-2 w-32 shrink-0 text-[13px] font-medium text-foreground">
        <PlatformBadge platform={platform} />{name}
      </span>
      <div className="flex-1 min-w-0 basis-56 space-y-2">
        {accounts.map((a) => (
          <div key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Avatar url={a.avatarUrl} name={a.displayName || a.handle} />
            <div className="min-w-0 flex-1 basis-40">
              <p className="text-[13px] font-medium text-foreground [overflow-wrap:anywhere]">{a.handle || a.displayName || a.externalId}</p>
              {a.handle && a.displayName ? <p className="text-[12px] text-muted-foreground [overflow-wrap:anywhere]">{a.displayName}</p> : null}
              <StatusDot status={a.status} label={t(`status.${a.status}`)} />
            </div>
            <div className="flex flex-wrap gap-2">
              {a.status !== 'connected' && mode.kind !== 'soon' && (
                <button type="button" className={secondaryBtn} disabled={busy} onClick={() => onReconnect(a)}><RefreshCw className="w-4 h-4" aria-hidden="true" />{t('actions.reconnect')}</button>
              )}
              <button type="button" className={secondaryBtn} disabled={busy} onClick={() => onDisconnect(a)} aria-label={`${t('actions.disconnect')} ${a.handle || name}`}><Trash2 className="w-4 h-4" aria-hidden="true" /><span>{t('actions.disconnect')}</span></button>
            </div>
          </div>
        ))}
        {accounts.length === 0 && (mode.kind === 'direct' || mode.kind === 'relay' ? (bought === false ? <PlatformBuyButton platform={platform} offers={offers} /> : (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <button type="button" className={secondaryBtn} disabled={busy || full} onClick={() => onConnect(platform, mode.kind === 'relay' && platform === 'instagram' ? mode.variants[0] : undefined)}><Plus className="w-4 h-4" aria-hidden="true" />{t('actions.connect')}</button>
            {mode.kind === 'relay' && platform === 'instagram' && mode.variants.length > 1 ? (
              <button type="button" className="text-[12px] text-primary underline underline-offset-2 min-h-8" disabled={busy || full} onClick={() => onConnect(platform, 'instagram')}>{t('actions.instagramLogin')}</button>
            ) : null}
          </div>
        )) : <span className="text-[12px] text-muted-foreground">{mode.kind === 'notSetUp' ? t('actions.notSetUp') : window.softglaze?.edition === 'social' ? i18next.t('socialPosts:compose.person.soon') : t('actions.comingSoon')}</span>)}
        {platform === 'instagram' && accounts.length === 0 && bought !== false && mode.kind === 'relay' && (mode.variants || []).includes('facebook') ? <p className="text-[12px] text-muted-foreground leading-relaxed max-w-md">{i18next.t('socialDash:people.igHelp')}</p> : null}
        {platform === 'facebook' && accounts.length === 0 && bought !== false && (mode.kind === 'relay') ? <FacebookNote /> : null}
      </div>
    </li>
  );
}

function PersonCard({ person, status, offers, busy, full, wide = false, onConnect, onReconnect, onDisconnect, t }) {
  const unlinked = person.profileId == null;
  return (
    <section className="rounded-xl border border-border bg-card p-4 sm:p-5" aria-label={unlinked ? t('people.unlinkedTitle') : person.title}>
      <header className="flex items-start gap-3 mb-1">
        <span className="h-9 w-9 rounded-full bg-primary/10 text-primary grid place-items-center shrink-0" aria-hidden="true"><UserRound className="w-4 h-4" /></span>
        <div className="min-w-0 flex-1">
          <h3 className="text-[15px] font-semibold text-foreground truncate" title={unlinked ? undefined : person.title}>{unlinked ? t('people.unlinkedTitle') : person.title}</h3>
          <p className="text-[12px] text-muted-foreground">{unlinked ? t('people.unlinkedHint') : t('people.count', { n: person.count })}</p>
        </div>
      </header>
      {/* One person: the card fills the page width, with the platforms in two columns from lg up (no empty half page). */}
      <ul className={`mt-2 ${wide ? 'lg:grid lg:grid-cols-2 lg:gap-x-10 lg:[&>li:nth-child(2)]:border-t-0' : ''}`}>
        {PLATFORM_ORDER.map((platform) => (
          <PlatformSlot key={platform} platform={platform} accounts={person.byPlatform[platform] || []} mode={connectMode(platform, status)} busy={busy} full={full} bought={!status.access || (status.access[platform] || {}).active !== false} offers={offers}
            onConnect={(p, variant) => onConnect(person.profileId, p, variant)} onReconnect={onReconnect} onDisconnect={onDisconnect} t={t} />
        ))}
      </ul>
    </section>
  );
}

function CopyField({ label, value, t }) {
  const [done, setDone] = useState(false);
  return (
    <div>
      <p className="text-[12px] font-semibold text-foreground mb-1">{label}</p>
      <div className="flex gap-2">
        <input readOnly value={value} className={`${fieldCls} font-mono`} aria-label={label} onFocus={(e) => e.target.select()} />
        <button type="button" className={secondaryBtn} onClick={() => { navigator.clipboard && navigator.clipboard.writeText(value).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }).catch(() => {}); }}>
          {done ? <Check className="w-4 h-4" aria-hidden="true" /> : <Copy className="w-4 h-4" aria-hidden="true" />}{done ? t('keys.copied') : t('keys.copy')}
        </button>
      </div>
    </div>
  );
}

function DeveloperKeys({ status, onSaved, t, errText }) {
  const [view, setView] = useState(null);
  const [xId, setXId] = useState('');
  const [xPort, setXPort] = useState('');
  const [gId, setGId] = useState('');
  const [gSecret, setGSecret] = useState('');
  const [addr, setAddr] = useState(''); // Super Admin only: the connect service address
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    softglazeApi.social.getCredentials().then((v) => { setView(v); setXId(v.x.clientId); setXPort(String(v.x.port)); setGId(v.google.clientId); if (v.connect) setAddr(v.connect.address); }).catch((e) => setErr(errText(e)));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  async function save(e) {
    e.preventDefault();
    setBusy(true); setErr(''); setMsg('');
    try {
      const patch = { x: { clientId: xId, port: xPort }, google: { clientId: gId, ...(gSecret ? { clientSecret: gSecret } : {}) }, ...(view && view.connect ? { connectAddress: addr } : {}) };
      const v = await softglazeApi.social.setCredentials(patch);
      setView(v); setGSecret(''); if (v.connect) setAddr(v.connect.address); setMsg(t('keys.saved')); onSaved();
    } catch (ex) { setErr(errText(ex)); } finally { setBusy(false); }
  }
  const redirect = view ? view.x.redirectUri : status.xRedirectUri;
  return (
    <details className="rounded-xl border border-border bg-card group">
      <summary className="flex items-center gap-3 p-4 sm:p-5 cursor-pointer min-h-11 list-none [&::-webkit-details-marker]:hidden">
        <KeyRound className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
        <span className="min-w-0">
          <span className="block text-[15px] font-semibold text-foreground">{t('keys.title')}</span>
          <span className="block text-[12px] text-muted-foreground">{t('keys.intro')}</span>
        </span>
      </summary>
      <form onSubmit={save} className="px-4 sm:px-5 pb-5 space-y-6 border-t border-border pt-4">
        <fieldset className="space-y-3">
          <legend className="text-[13px] font-semibold text-foreground mb-1">{t('keys.xTitle')}</legend>
          <p className="text-[12px] text-muted-foreground leading-relaxed">{t('keys.xHelp')}</p>
          <label className="block"><span className="text-[12px] font-semibold text-foreground">{t('keys.xClientId')}</span>
            <input className={fieldCls} value={xId} onChange={(e) => setXId(e.target.value)} autoComplete="off" spellCheck="false" /></label>
          <label className="block sm:max-w-40"><span className="text-[12px] font-semibold text-foreground">{t('keys.xPort')}</span>
            <input className={fieldCls} inputMode="numeric" value={xPort} onChange={(e) => setXPort(e.target.value)} /></label>
          <CopyField label={t('keys.xRedirect')} value={`http://127.0.0.1:${xPort || status.xDefaultPort}/callback`} t={t} />
          <p className="text-[12px] text-muted-foreground">{t('keys.xCost')}</p>
        </fieldset>
        <fieldset className="space-y-3">
          <legend className="text-[13px] font-semibold text-foreground mb-1">{t('keys.googleTitle')}</legend>
          <p className="text-[12px] text-muted-foreground leading-relaxed">{status.youtubeDefaultAvailable ? t('keys.googleDefault') : t('keys.googleNone')}</p>
          <label className="block"><span className="text-[12px] font-semibold text-foreground">{t('keys.googleClientId')}</span>
            <input className={fieldCls} value={gId} onChange={(e) => setGId(e.target.value)} autoComplete="off" spellCheck="false" placeholder="123-abc.apps.googleusercontent.com" /></label>
          <label className="block"><span className="text-[12px] font-semibold text-foreground">{t('keys.googleSecret')}</span>
            <input className={fieldCls} type="password" value={gSecret} onChange={(e) => setGSecret(e.target.value)} autoComplete="off" placeholder={view && view.google.hasSecret ? t('keys.secretKept') : ''} /></label>
        </fieldset>
        <ConnectAddressField connect={view && view.connect} value={addr} onChange={setAddr} t={t} />
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className={primaryBtn} disabled={busy}>{busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}{t('keys.save')}</button>
          <p role="status" className="text-[12.5px] text-muted-foreground">{msg}</p>
        </div>
        {err && <p role="alert" className="text-[12.5px]" style={{ color: 'var(--destructive)' }}>{err}</p>}
      </form>
    </details>
  );
}

function LockedState({ offers, status, t }) {
  const navigate = useNavigate();
  return (
    <div className="grid gap-6 lg:grid-cols-2 items-start">
      <section className="rounded-xl border border-border bg-card p-5 sm:p-7" aria-labelledby="social-locked">
        <div className="flex items-start gap-3">
          <span className="h-10 w-10 rounded-xl bg-primary/10 text-primary grid place-items-center shrink-0" aria-hidden="true"><Lock className="w-5 h-5" /></span>
          <div className="min-w-0">
            <h2 id="social-locked" className="text-[17px] font-semibold text-foreground">{t('locked.title')}</h2>
            <p className="mt-1.5 text-[13.5px] text-muted-foreground leading-relaxed">{t('locked.body')}</p>
          </div>
        </div>
        <ul className="mt-5 space-y-2 text-[13px] text-foreground list-disc ps-5">
          <li>{t('locked.point1')}</li>
          <li>{t('locked.point2')}</li>
          <li>{t('locked.point3')}</li>
        </ul>
        <p className="mt-5 text-[12.5px] text-muted-foreground">{t('locked.needsPlan')}</p>
        <div className="mt-4"><button type="button" className={secondaryBtn} onClick={() => navigate('/billing')}><Sparkles className="w-4 h-4" aria-hidden="true" />{t('locked.cta')}</button></div>
      </section>
      <AddonsLinkCard status={status} offers={offers} locked />
    </div>
  );
}

// standalone: inside the separate Social Publisher app. Its window has the menu, so the open tab is in the address, a person is
// just a name (there is no browser behind it), and an account is confirmed after connecting in the normal web browser.
export default function SocialPage({ standalone = false }) {
  const params = useParams();
  const [query, setQuery] = useSearchParams();
  const { t } = useTranslation('social');
  const navigate = useNavigate();
  const td = useTranslation('socialDash').t;
  const perm = usePermissions();
  const denyConnect = perm.deny('social.connect');
  const [status, setStatus] = useState(null);
  const [accounts, setAccounts] = useState([]);
  const [profiles, setProfiles] = useState([]);
  const [offers, setOffers] = useState([]);
  const [extraIds, setExtraIds] = useState([]);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(null); // label of what is waiting on the person, or null
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [ownTab, setOwnTab] = useState('home');
  const tab = standalone ? (SOCIAL_TABS.includes(params.tab) ? params.tab : 'home') : ownTab;
  const setTab = standalone ? (next) => navigate(`/social/${next}`) : setOwnTab;
  const [adding, setAdding] = useState(false); // standalone: "Add person"
  const [checkAcc, setCheckAcc] = useState(null); // standalone: { account, name } just connected, "is this the right one?"
  const [members, setMembers] = useState([]); // team members a profile can be handed to; [] when there is no team
  const [selected, setSelected] = useState(undefined); // the person shown on Accounts
  const [openPost, setOpenPost] = useState(null); // a post to open in the Calendar
  const [newDay, setNewDay] = useState(null); // { day, person? } for New post
  const [editing, setEditing] = useState(null);
  const [queueKey, setQueueKey] = useState(0);
  const [confirmAcc, setConfirmAcc] = useState(null); // the account waiting for "Disconnect?"
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);

  const errText = useCallback((e) => {
    const code = e && e.code;
    const known = ['SOCIAL_NEEDS_CLIENT_ID', 'SOCIAL_COMING_SOON', 'SOCIAL_DENIED', 'SOCIAL_TIMEOUT', 'SOCIAL_CANCELLED', 'SOCIAL_PORT_BUSY', 'SOCIAL_BUSY', 'SOCIAL_WRONG_ACCOUNT', 'SOCIAL_NO_REFRESH', 'SOCIAL_NO_CHANNEL', 'SOCIAL_PROFILE_OPEN_FAILED', 'SOCIAL_NOT_SET_UP', 'SOCIAL_NO_INSTAGRAM_ACCOUNT', 'SOCIAL_INSTAGRAM_NOT_PROFESSIONAL', 'SOCIAL_PLATFORM_REFUSED', 'SOCIAL_OFFLINE', 'SOCIAL_HANDOFF_EXPIRED', 'SOCIAL_OWNER_REFUSED', 'SOCIAL_BAD_ADDRESS'];
    if (code === 'SOCIAL_ACCOUNT_TAKEN') return td('people.taken');
    if (known.includes(code)) return t(`errors.${code}`);
    // Per-platform add-ons and Facebook Pages: the wording lives in the Add-ons namespace.
    if (['SOCIAL_PLATFORM_NOT_BOUGHT', 'SOCIAL_NO_FACEBOOK_PAGE', 'SOCIAL_FACEBOOK_NO_RIGHTS'].includes(code)) return i18next.t(`addons:errors.${code}`, { platform: PLATFORM_NAMES[e.platform] || e.platform || '' });
    return (e && e.message) || t('errors.generic');
  }, [t, td]);

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const s = await softglazeApi.social.status();
      if (!live.current) return;
      setStatus(s);
      const o = await softglazeApi.social.offers().catch(() => ({ offers: [] }));
      if (live.current) setOffers((o && o.offers) || []);
      if (s.enabled) {
        const [a, p] = await Promise.all([softglazeApi.social.listAccounts(), softglazeApi.social.listPeople()]);
        if (!live.current) return;
        setAccounts(a.accounts || []);
        setProfiles(p.people || []);
        if (standalone) window.dispatchEvent(new Event(PEOPLE_CHANGED));
      }
    } catch (e) { if (live.current) setLoadError(errText(e)); }
  }, [errText, standalone]);
  useEffect(() => { load(); }, [load]);
  // The menu's own links: a person, or an empty New post.
  const wanted = standalone ? query.get('person') : null;
  useEffect(() => { if (wanted) setSelected(Number(wanted)); }, [wanted]);
  const fresh = standalone && query.get('new');
  useEffect(() => { if (fresh) { setEditing(null); setNewDay(null); setQuery({}, { replace: true }); } }, [fresh, setQuery]);

  const people = useMemo(() => groupByProfile(accounts, profiles, standalone ? profiles.map((p) => p.id) : extraIds), [accounts, profiles, extraIds, standalone]);
  const infos = useMemo(() => new Map(profiles.map((p) => [p.id, p])), [profiles]);
  const postable = useMemo(() => { const has = new Set(accounts.map((a) => a.profileId)); return profiles.filter((p) => has.has(p.id)).sort((a, b) => String(a.title).localeCompare(String(b.title))); }, [accounts, profiles]);
  const canManageTeam = perm.can('members.manage');
  const loadMembers = useCallback(() => { if (canManageTeam) softglazeApi.members.list().then((l) => { const on = (Array.isArray(l) ? l : []).filter((m) => m.status === 'active'); if (live.current) setMembers(on.length > 1 || (on.length && perm.me && !on.some((m) => m.id === perm.me.id)) ? on : []); }).catch(() => {}); }, [canManageTeam, perm.me]);
  useEffect(() => { loadMembers(); }, [loadMembers]);
  const shownIds = new Set(people.map((p) => p.profileId));
  const addable = profiles.filter((p) => !shownIds.has(p.id));
  const usage = status ? usageLabel(status.used, status.maxAccounts) : null;

  async function run(label, fn) {
    setError(''); setNotice(''); setBusy(label);
    try { await fn(); await load(); }
    catch (e) { setError(errText(e)); await load(); }
    finally { if (live.current) setBusy(null); }
  }
  const onConnect = (profileId, platform, variant) => run(platform, async () => {
    const r = await softglazeApi.social.connect({ platform, profileId, ...(variant ? { variant } : {}) });
    const n = r && r.account && r.account.connectedCount;
    if (standalone && r && r.account && !(n > 1)) setCheckAcc({ account: r.account, name: (infos.get(profileId) || {}).title || '' });
    setNotice(n > 1 ? t('actions.connectedMany', { n, platform: PLATFORM_NAMES[platform] }) : t('actions.connected', { platform: PLATFORM_NAMES[platform] }));
  });
  const onReconnect = (a) => run(a.platform, () => softglazeApi.social.reconnect({ id: a.id }));
  // Asked in the app's own dialog: a native window.confirm blocks the whole window (and any automation driving it).
  const onDisconnect = (a) => setConfirmAcc(a);
  const doDisconnect = () => {
    const a = confirmAcc;
    setConfirmAcc(null);
    if (a) run('disconnect', () => softglazeApi.social.disconnect({ id: a.id }));
  };
  // Opens a tab: go('calendar', { open: postId }), go('compose', { day: 'YYYY-MM-DD' }).
  const go = (next, o) => {
    setOpenPost(next === 'calendar' && o && o.open ? o.open : null);
    if (next === 'compose' && o) { setEditing(null); setNewDay(o.day || o.video ? { day: o.day || null, person: o.person || null, video: o.video || null } : null); }
    setTab(next);
  };
  const edit = (p) => { setNewDay(null); setEditing(p); setTab('compose'); };
  const cancel = () => { softglazeApi.social.cancelConnect().catch(() => {}); };

  const pad = standalone ? '' : 'p-4 sm:p-8';
  const header = standalone ? null : <PageHeader eyebrow={t('eyebrow')} title={t('title')} description={t('subtitle')} />;
  if (!status && !loadError) return <div className={pad}>{header}<p className="text-sm text-muted-foreground">{t('loading')}</p></div>;
  if (loadError && !status) return <div className={pad}>{header}<p role="alert" className="text-sm" style={{ color: 'var(--destructive)' }}>{loadError}</p></div>;

  return (
    <div className={pad}>
      {header}
      {status.blocked && (status.enabled || !standalone) ? <div className="mb-6"><PcLimitNotice blocked={status.blocked} t={i18next.getFixedT(null, 'addons')} /></div> : null}
      {!status.enabled && standalone ? <SocialShopPage /> : !status.enabled ? <LockedState offers={offers} status={status} t={t} /> : (
        <div className="space-y-6">
          {!standalone && <SocialTabs tab={tab} onChange={(id) => go(id)} several={people.length > 1} />}
          {busy && ['youtube', 'x', 'instagram', 'tiktok', 'facebook', 'linkedin'].includes(busy) && (
            <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 text-[13px] text-foreground">
              <Loader2 className="w-4 h-4 animate-spin text-primary shrink-0" aria-hidden="true" />
              <span className="flex-1 basis-60">{standalone ? td('app.browser') : t('actions.waiting', { platform: PLATFORM_NAMES[busy] })}</span>
              <button type="button" className={secondaryBtn} onClick={cancel}><XIcon className="w-4 h-4" aria-hidden="true" />{t('actions.cancel')}</button>
            </div>
          )}
          {error && <p role="alert" className="rounded-lg border px-4 py-3 text-[13px]" style={{ color: 'var(--destructive)', borderColor: 'color-mix(in srgb, var(--destructive) 40%, transparent)' }}>{error}</p>}
          {notice && <p role="status" className="text-[13px] text-foreground">{notice}</p>}
          {tab === 'home' && <HomeTab accounts={accounts} people={postable} members={members} canPost={!perm.deny('social.post')} onPerson={(id) => (standalone ? navigate(`/social/accounts?person=${id}`) : (setSelected(id), go('accounts')))} refreshKey={queueKey} busy={Boolean(busy)} denyConnect={denyConnect} onGo={go} onReconnect={onReconnect} />}
          {tab === 'calendar' && <CalendarTab people={profiles.filter((p) => shownIds.has(p.id))} refreshKey={queueKey} openId={openPost} onEdit={edit} onNew={(day) => go('compose', { day })} />}
          {tab === 'library' && <LibraryTab people={profiles.filter((p) => shownIds.has(p.id))} owner={!perm.me || ['OWNER', 'SUPER_ADMIN'].includes(perm.me.role)} canPost={!perm.deny('social.post')} onUse={(v) => go('compose', { video: { path: v.path, name: v.name }, person: accounts.some((a) => a.profileId === v.profileId) ? v.profileId : null })} />}
          {tab === 'bulk' && <PlanImport onDone={() => setQueueKey((k) => k + 1)} />}
          {tab === 'compose' && standalone && <p className="text-[12.5px] text-muted-foreground">{td('app.twice')}</p>}
          {tab === 'compose' && <ComposeTab accounts={accounts} profiles={profiles} editing={editing} startDay={newDay} onLibrary={() => go('library')} onClearEditing={() => setEditing(null)} onDone={() => setQueueKey((k) => k + 1)} />}
          {tab === 'posts' && <PostsTab profiles={profiles.filter((p) => shownIds.has(p.id))} refreshKey={queueKey} />}
          <div className={tab === 'accounts' ? 'space-y-6' : 'hidden'}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[13px] text-foreground" aria-live="polite">
              {usage.limit == null ? t('usage.unlimited', { used: usage.used }) : t('usage.of', { used: usage.used, max: usage.limit })}
              {usage.full ? <span className="ms-2 text-muted-foreground">{t('usage.full')}</span> : null}
            </p>
            {canManageTeam && <button type="button" className={`${secondaryBtn} ms-auto`} onClick={() => navigate('/members')}><UserRound className="w-4 h-4" aria-hidden="true" />{td('people.invite')}</button>}
            {standalone && !denyConnect && <button type="button" className={primaryBtn} onClick={() => setAdding(true)}><Plus className="w-4 h-4" aria-hidden="true" />{td('app.addPerson')}</button>}
            {!standalone && addable.length > 0 && !denyConnect && (
              <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (pick) { setExtraIds((c) => [...c, Number(pick)]); setSelected(Number(pick)); setPick(''); } }}>
                <label className="sr-only" htmlFor="social-add-person">{t('people.addLabel')}</label>
                <select id="social-add-person" className="min-h-10 px-3 rounded-lg border border-border bg-background text-[13px] text-foreground w-full sm:w-64" value={pick} onChange={(e) => setPick(e.target.value)}>
                  <option value="">{t('people.addPlaceholder')}</option>
                  {addable.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                </select>
                <button type="submit" className={secondaryBtn} disabled={!pick}><Plus className="w-4 h-4" aria-hidden="true" />{t('people.addButton')}</button>
              </form>
            )}
          </div>

          {people.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border bg-card/60 p-8 text-center">
              <h2 className="text-[15px] font-semibold text-foreground">{t('people.emptyTitle')}</h2>
              <p className="mt-2 mx-auto max-w-md text-[13px] text-muted-foreground leading-relaxed">{standalone ? td('app.noPeople') : t('people.emptyBody')}</p>
            </div>
          ) : (
            <PeopleView people={people} infos={infos} members={members} me={perm.me} canChangeRole={perm.can('members.delete')} canRename={!denyConnect} onChanged={() => { load(); loadMembers(); }} selectedId={selected} onSelect={standalone ? (id) => navigate(`/social/accounts?person=${id}`) : setSelected}
              renderCard={(p) => (
                <PersonCard person={p} status={status} offers={offers} busy={Boolean(busy) || Boolean(denyConnect) || Boolean(infos.get(p.profileId) && !infos.get(p.profileId).canEdit)} full={usage.full} wide={people.length === 1}
                  onConnect={onConnect} onReconnect={onReconnect} onDisconnect={onDisconnect} t={t} />
              )} />
          )}
          <div className="grid gap-4 lg:grid-cols-2 items-start">
            {status.owner ? <OwnerAccessCard t={t} /> : standalone ? null : <AddonsLinkCard status={status} offers={offers} />}
            {!standalone && perm.can('settings.manage') && <DeveloperKeys status={status} onSaved={load} t={t} errText={errText} />}
          </div>
          </div>
          {adding && <AddPersonDialog onClose={() => setAdding(false)} onAdded={(id) => { setAdding(false); load(); navigate(`/social/accounts?person=${id}`); }} />}
          {checkAcc && <RightAccountDialog {...checkAcc} onKeep={() => setCheckAcc(null)} onWrong={() => { const { account } = checkAcc; setCheckAcc(null); run('disconnect', () => softglazeApi.social.disconnect({ id: account.id })); }} />}
          <ConfirmDialog open={Boolean(confirmAcc)} title={confirmAcc ? t(confirmAcc.platform === 'youtube' ? 'actions.confirmDisconnectYoutube' : 'actions.confirmDisconnect', { name: confirmAcc.handle || confirmAcc.displayName || PLATFORM_NAMES[confirmAcc.platform] }) : ''}
            confirmLabel={t('actions.disconnect')} onConfirm={doDisconnect} onCancel={() => setConfirmAcc(null)} />
        </div>
      )}
    </div>
  );
}
