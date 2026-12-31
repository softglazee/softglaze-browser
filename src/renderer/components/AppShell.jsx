import { useEffect, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard, Fingerprint, Layers, Globe, Puzzle, FileSpreadsheet, IdCard, Trash2, Settings, Users, ChevronsUpDown, Sun, Moon, ChevronLeft, ChevronRight, Activity, MonitorDown, Wand2, CreditCard, Link2, Plug, ClipboardList, Gift, Sparkles, Wrench, Share2, PackagePlus, MessagesSquare, BookOpen, Smartphone
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { renderFooterNodes, footerTextFor } from '@/lib/footerText.jsx';
import { getStoredTheme, setTheme as applyThemeChoice } from '@/lib/theme.js';
import ResilienceToasts from '@/components/ResilienceToasts.jsx';
import CommandPalette from '@/components/CommandPalette.jsx';
import GuideHost from '@/components/guide/GuideHost.jsx';
import { openGuide } from '@/lib/guide.mjs';
import UserMenuPopover from '@/components/UserMenuPopover.jsx';
import { PROVIDERS } from '@/components/ProxyProviders.jsx';
import { LicenseNoticeBanner, LicenseTrialChip } from '@/components/LicenseNotice.jsx';
import { pickLicenseNotice } from '@/lib/licenseNotice.mjs';
import PromoBanner from '@/components/PromoBanner.jsx';
import ElevationNotice from '@/components/ElevationNotice.jsx';
import { pickPromo, isPromoDismissed, dismissPromo, isPromoAudience, activePromo } from '@/lib/promoBanner.mjs';
import AiApprovalDialog from '@/components/ai/AiApprovalDialog.jsx';
import { PlanLimitPrompt, FreeWelcomeDialog, ChooseOpenableDialog } from '@/components/FreePlan.jsx';
import { useAiApprovals } from '@/components/ai/AiApprovalsProvider.jsx';
import { canManageAi } from '@/lib/aiCore.mjs';
import { can, canManageVault, featureVisible } from '@/lib/memberPermissions.mjs';
import { useTeamSummary } from '@/lib/useTeam.js';
import { HandoffCompose, HandoffInbound } from '@/components/team/HandoffDialog.jsx';

function ThemeToggle({ collapsed }) {
  const { t } = useTranslation();
  const [theme, setThemeState] = useState(getStoredTheme());
  const isDark = theme === 'dark';
  return (
    <button
      onClick={() => setThemeState(applyThemeChoice(isDark ? 'light' : 'dark'))}
      role="switch"
      aria-checked={isDark}
      className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg hover:bg-sidebar-accent transition-colors text-start text-[13px] font-medium text-muted-foreground hover:text-foreground"
      title={isDark ? t('shell.switchToLight') : t('shell.switchToDark')}
    >
      <span className="relative w-[18px] h-[18px] grid place-items-center shrink-0">
        {isDark
          ? <Moon className="w-[18px] h-[18px]" strokeWidth={1.75} />
          : <Sun className="w-[18px] h-[18px]" strokeWidth={1.75} />}
      </span>
      {/* One label, "Dark mode", and the switch shows whether it is on (it read "Dark mode" with the
          switch off while the dark theme was on). */}
      {!collapsed && <>
        {t('shell.darkMode')}
        <span className="ms-auto inline-flex items-center h-5 w-9 rounded-full p-0.5 transition-colors" style={{ background: isDark ? 'var(--primary)' : 'var(--switch-background)' }}>
          <span className={`h-4 w-4 rounded-full bg-white shadow transition-transform ${isDark ? 'translate-x-4 rtl:-translate-x-4' : ''}`} />
        </span>
      </>}
    </button>
  );
}

// `labelKey` resolves through i18n at render time so nav re-labels when the app
// language changes. `featureKey` gates visibility on the member's permissions.
const SECTIONS = [
  {
    labelKey: 'nav.sectionWorkspace',
    items: [
      { path: '/dashboard', labelKey: 'nav.dashboard', icon: LayoutDashboard, featureKey: 'dashboard' },
      // SoftGlaze AI: Owner/Admin only (spec §10). The badge counts requests waiting.
      { path: '/ai', labelKey: 'nav.ai', icon: Sparkles, aiOnly: true, badgeKey: 'aiApprovals', badgeTone: 'warning' },
      { path: '/social', labelKey: 'nav.social', icon: Share2, featureKey: 'social' },
      { path: '/addons', labelKey: 'nav.addons', icon: PackagePlus, featureKey: 'addons' },
      { path: '/start-links', labelKey: 'nav.startLinks', icon: Link2 },
      { path: '/profiles', labelKey: 'nav.profiles', icon: Fingerprint, badgeKey: 'profiles', featureKey: 'profiles' },
      // Cloud phones: off in normal builds, main says whether it is on (src/main/cloudPhones/flag.js).
      { path: '/cloud-phones', labelKey: 'cloudPhones:nav', icon: Smartphone, cloudPhones: true },
      { path: '/groups', labelKey: 'nav.groups', icon: Layers, featureKey: 'groups' },
      { path: '/proxy-providers', labelKey: 'nav.proxyProviders', icon: Plug, badgeKey: 'providers', featureKey: 'proxies' },
      { path: '/proxies', labelKey: 'nav.proxies', icon: Globe, featureKey: 'proxies' },
      { path: '/free-proxies', labelKey: 'nav.freeProxies', icon: Gift, featureKey: 'proxies' },
      { path: '/browsers', labelKey: 'nav.browsers', icon: MonitorDown, featureKey: 'browsers' },
      { path: '/extensions', labelKey: 'nav.extensions', icon: Puzzle, featureKey: 'extensions' },
      { path: '/tools', labelKey: 'nav.tools', icon: Wrench }
    ]
  },
  {
    labelKey: 'nav.sectionData',
    items: [
      // Data Vault: only members main lets manage it (vault.manage, the Owner by default) see it.
      { path: '/personas', labelKey: 'nav.dataVault', icon: IdCard, featureKey: 'personas', vaultOnly: true },
      { path: '/batch-import', labelKey: 'nav.batchImport', icon: FileSpreadsheet, featureKey: 'batchImport' },
      { path: '/trash', labelKey: 'nav.trash', icon: Trash2, featureKey: 'trash' }
    ]
  },
  {
    labelKey: 'nav.sectionPro',
    items: [{ path: '/automation', labelKey: 'nav.automation', icon: Wand2, featureKey: 'automation' }]
  },
  {
    labelKey: 'nav.sectionTeam',
    items: [
      // Team Hub: the badge counts the inbox and unread private messages.
      { path: '/team', labelKey: 'team:nav.team', icon: MessagesSquare, featureKey: 'team', badgeKey: 'team', badgeTone: 'warning' },
      { path: '/members', labelKey: 'nav.members', icon: Users, featureKey: 'members' }
    ]
  },
  {
    // Vendor testing; the Super Admin role exists only on the source owner's machine.
    labelKey: 'nav.sectionAdmin',
    items: [{ path: '/provider-status', labelKey: 'nav.providerStatus', icon: ClipboardList, superOnly: true }]
  }
];

// A window too low for the whole menu (the smallest one is 1180 x 720): the rows under the list become one row of icons
// and the rows of the list get closer, so more pages show without scrolling.
const SHORT_WINDOW = '(max-height: 860px)';
function useShortWindow() {
  const [short, setShort] = useState(() => Boolean(window.matchMedia && window.matchMedia(SHORT_WINDOW).matches));
  useEffect(() => {
    if (!window.matchMedia) return undefined;
    const mq = window.matchMedia(SHORT_WINDOW);
    const on = () => setShort(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return short;
}

// A nav item is visible unless the active member's permissions explicitly hide it.
// No member (single-user) or no features map => everything is shown.
function makeCanSee(me) {
  const feats = me && me.permissions && me.permissions.features;
  return (key) => !feats || !key || feats[key] !== false;
}

const ROLE_LABEL = { OWNER: 'Owner', ADMIN: 'Admin', MANAGER: 'Manager', OPERATOR: 'Operator' };

// {year} becomes the current year; http(s) URLs become links (shown without the scheme) that
// open in the default browser. The Super Admin sets the text in Settings.
function FooterBar({ text }) {
  const { t } = useTranslation();
  if (!text) return null;
  return (
    <footer className="shrink-0 border-t border-border px-7 py-2.5 text-[11px] text-muted-foreground/80 text-center leading-relaxed">
      {renderFooterNodes(footerTextFor(text, t))}
    </footer>
  );
}

function NavItem({ path, label, icon: Icon, collapsed, badge, badgeTone, pill, reserved = false }) {
  const attention = badgeTone === 'warning' && badge != null && badge !== '';
  // `reserved`: the slot is kept but invisible (and out of the tab order) until we know the member may see it.
  return (
    <NavLink to={path} className={reserved ? 'block invisible' : 'block'} aria-hidden={reserved || undefined} tabIndex={reserved ? -1 : undefined} title={collapsed ? label : undefined}>
      {({ isActive }) => (
        <div
          className={`relative flex items-center gap-3 px-3 py-2.5 [@media(max-height:1120px)]:py-2 [@media(max-height:860px)]:!py-1.5 rounded-lg text-[13px] font-medium transition-colors ${
            isActive ? 'text-foreground' : 'text-muted-foreground hover:bg-sidebar-accent hover:text-foreground'
          }`}
          style={isActive ? { background: 'color-mix(in srgb, var(--primary) 12%, transparent)', border: '1px solid color-mix(in srgb, var(--primary) 24%, transparent)' } : { border: '1px solid transparent' }}
        >
          <Icon className={`w-[18px] h-[18px] shrink-0 ${isActive ? 'text-primary' : ''}`} strokeWidth={1.75} />
          {collapsed && attention && <span className="absolute inset-s-7 top-2 h-2 w-2 rounded-full" style={{ background: 'var(--warning)' }} aria-hidden="true" />}
          {/* Long labels (ru, de, uk...) wrap to a second line instead of being cut off. */}
          {!collapsed && <span className="flex-1 min-w-0 leading-tight [overflow-wrap:anywhere]">{label}</span>}
          {/* With requests waiting, the count replaces any pill (both do not fit). */}
          {!collapsed && pill && !attention && (
            <span className="text-[9.5px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full" style={{ background: 'color-mix(in srgb, var(--chart-2) 14%, transparent)', color: 'color-mix(in srgb, var(--chart-2) 72%, var(--foreground))' }}>{pill}</span>
          )}
          {!collapsed && badge != null && badge !== '' && (attention
            ? <span className="min-w-[1.25rem] text-center text-[10px] font-bold px-1.5 py-0.5 rounded-full" style={{ background: 'var(--warning)', color: '#111827' }}>{badge}</span>
            : <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-primary/15 text-primary">{badge}</span>
          )}
        </div>
      )}
    </NavLink>
  );
}

export default function AppShell({ children }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { t, i18n } = useTranslation();
  // Falls back to the English label, then the raw role (SUPER_ADMIN or roles missing from locales).
  const roleLabel = (r) => (r ? t(`roles.${r}`, { defaultValue: ROLE_LABEL[r] || r }) : t('shell.noMember'));
  const [open, setOpen] = useState(false);
  const short = useShortWindow();
  // Narrow windows start with the icon-only sidebar so pages keep usable width.
  const [collapsed, setCollapsed] = useState(() => typeof window !== 'undefined' && window.innerWidth < 768);
  // The nav list scrolls when the window is short or the labels wrap (es, de, ru, uk). A fade at its
  // bottom edge shows that more items are below, so the last one never looks cut off.
  const navRef = useRef(null);
  const [navMore, setNavMore] = useState(false);
  const [me, setMe] = useState(null);
  // Role-gated items (SoftGlaze AI) stay hidden until the member is known, so they never flash.
  const [cloudPhonesOn, setCloudPhonesOn] = useState(false);
  useEffect(() => {
    let live = true;
    softglazeApi.cloudPhones.call('state').then((s) => { if (live) setCloudPhonesOn(Boolean(s && s.enabled)); }).catch(() => {});
    return () => { live = false; };
  }, []);
  const [meLoaded, setMeLoaded] = useState(false);
  const aiApprovals = useAiApprovals();
  const [members, setMembers] = useState([]);
  const [vault, setVault] = useState({ enabled: false });
  const [license, setLicense] = useState(null);
  const [footer, setFooter] = useState({ text: '', enabled: true });
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [pinFor, setPinFor] = useState(null);
  const [pin, setPin] = useState('');
  const [pwFor, setPwFor] = useState(null); // member id needing a password (upward switch)
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [counts, setCounts] = useState({ profiles: 0, sessions: 0 });
  // Free forever plan (1.0.27): the day 8 screen once, and the "choose which profiles open" list.
  const [freeWelcome, setFreeWelcome] = useState(null);
  const [chooseOpen, setChooseOpen] = useState(false);
  const ref = useRef(null);
  const userBtnRef = useRef(null);

  const closeMenu = () => { setOpen(false); setPinFor(null); setPwFor(null); setErr(''); };
  const rawLicenseNotice = pickLicenseNotice(license, { dismissed: bannerDismissed, path: location.pathname });
  // Seasonal offer (lib/promoBanner.mjs): unpaid licences only, inside the offer's UTC window. It takes the
  // place of the dismissible "trial ends soon" banner (the offer already says how to keep going).
  const [promoHidden, setPromoHidden] = useState(() => new Set());
  // The sale's prices and state come from the licensing server (billing:get-offers); asked only while the
  // window is open and the licence is one that would see the banner. null = not known (offline).
  const [offers, setOffers] = useState(null);
  const promoCandidate = Boolean(license) && isPromoAudience(license) && Boolean(activePromo());
  useEffect(() => {
    if (!promoCandidate) return undefined;
    let live = true;
    softglazeApi.billing.getOffers().then((r) => { if (live) setOffers(r && Array.isArray(r.offers) ? r.offers : null); }).catch(() => {});
    return () => { live = false; };
  }, [promoCandidate]);
  const promo = pickPromo(license, { t, lang: i18n.language, offers, path: location.pathname, dismissed: (id) => promoHidden.has(id) || isPromoDismissed(id) });
  const licenseNotice = promo && rawLicenseNotice && rawLicenseNotice.kind === 'trialEnding' ? null : rawLicenseNotice;

  useEffect(() => {
    const el = navRef.current;
    if (!el) return undefined;
    const update = () => setNavMore(el.scrollHeight - el.scrollTop - el.clientHeight > 4);
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    if (ro) ro.observe(el);
    const mo = typeof MutationObserver === 'function' ? new MutationObserver(update) : null;
    if (mo) mo.observe(el, { childList: true, subtree: true, characterData: true });
    window.addEventListener('resize', update);
    return () => { el.removeEventListener('scroll', update); if (ro) ro.disconnect(); if (mo) mo.disconnect(); window.removeEventListener('resize', update); };
  }, [collapsed]);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const [cur, list, vs, lic, cfg] = await Promise.all([
          softglazeApi.members.current().catch(() => null),
          softglazeApi.members.list().catch(() => []),
          softglazeApi.vault.status().catch(() => ({ enabled: false })),
          softglazeApi.license.get().catch(() => null),
          softglazeApi.settings.getGlobal().catch(() => null)
        ]);
        if (!live) return;
        setMe(cur);
        setMembers(Array.isArray(list) ? list : []);
        setVault(vs || { enabled: false });
        setLicense(lic);
        const b = (cfg && cfg.branding) || {};
        setFooter({ text: b.footerText != null ? b.footerText : '', enabled: b.footerEnabled !== false });
      } catch (e) { /* members API unavailable on older builds */ }
      finally { if (live) setMeLoaded(true); }
    })();
    return () => { live = false; };
  }, []);

  useEffect(() => {
    let live = true;
    softglazeApi.plan.usage().then((u) => { if (live && u && u.showFreeWelcome) setFreeWelcome(u); }).catch(() => {});
    return () => { live = false; };
  }, []);

  // Live counts for the sidebar badge + status pill (best-effort, polled).
  useEffect(() => {
    let live = true;
    const tick = async () => {
      try {
        const [stats, sessions] = await Promise.all([
          softglazeApi.dashboard.getStats().catch(() => null),
          softglazeApi.sessions.list().catch(() => [])
        ]);
        if (!live) return;
        setCounts({
          profiles: stats?.totalProfiles ?? 0,
          sessions: Array.isArray(sessions) ? sessions.length : (stats?.activeSessions ?? 0)
        });
      } catch (e) { /* ignore */ }
    };
    tick();
    const id = setInterval(tick, 8000);
    return () => { live = false; clearInterval(id); };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = (e) => { if (e.matches) setCollapsed(true); };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    function onDoc(e) {
      // The popover is a DOM child of `ref` (even though it renders as a fixed
      // overlay), so clicks inside it are treated as inside and keep it open.
      if (ref.current && !ref.current.contains(e.target)) closeMenu();
    }
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  async function doSwitch(m) {
    setErr('');
    if (m.hasPin && pinFor !== m.id) { setPinFor(m.id); setPin(''); return; }
    try {
      await softglazeApi.members.switch(m.id, m.hasPin ? pin : undefined, pwFor === m.id ? pw : undefined);
      window.location.reload();
    } catch (e) {
      // Switching up to a higher/equal-rank member requires that member's password.
      if (e.code === 'NEED_PASSWORD') { setPwFor(m.id); setPw(''); setErr(t('shell.needPassword')); return; }
      setErr(e.message || t('shell.couldNotSwitch'));
    }
  }

  async function doLock() {
    try { await softglazeApi.vault.lock(); window.location.reload(); } catch (e) { /* ignore */ }
  }

  // Reload even if logout fails, so Gate.jsx shows the login screen and nobody is left half-signed-out.
  async function doLogout() {
    try { await softglazeApi.members.logout(); } catch (e) { /* proceed to reload anyway */ }
    window.location.reload();
  }
  // Signing out offers a handoff note first when Team Hub is usable for this member.
  const teamOn = meLoaded && Boolean(me) && featureVisible(me, 'team');
  const teamSummary = useTeamSummary(teamOn);
  const [handoffOpen, setHandoffOpen] = useState(false);
  function requestLogout() {
    if (teamOn && teamSummary && teamSummary.state === 'ok') { setOpen(false); setHandoffOpen(true); } else doLogout();
  }

  const initials = me?.initials || 'SG';
  const name = me?.name || t('shell.localWorkspace');
  const role = roleLabel(me?.role);
  // Proxy providers: the number of vendor integrations the app ships.
  const badges = {
    profiles: counts.profiles ? String(counts.profiles) : '',
    providers: String(PROVIDERS.length),
    aiApprovals: aiApprovals.queue.length ? String(aiApprovals.queue.length) : '',
    team: teamSummary && teamSummary.badge > 0 ? (teamSummary.badge > 99 ? '99+' : String(teamSummary.badge)) : ''
  };
  const canSee = makeCanSee(me);
  const mini = collapsed || short; // the rows under the list show their icon only

  return (
    <div className="flex h-screen w-full bg-background text-foreground font-sans overflow-hidden">
      <aside
        className="bg-sidebar border-e border-sidebar-border flex flex-col shrink-0 transition-[width] duration-300 ease-out"
        style={{ width: collapsed ? 68 : 232 }}
      >
        <div className="flex items-center gap-3 px-4 py-5 [@media(max-height:860px)]:py-3 shrink-0 overflow-hidden">
          <img
            src="/logos/app-source-512.png"
            alt="SoftGlaze"
            className="w-9 h-9 shrink-0 object-contain drop-shadow-[0_2px_8px_rgba(59,130,246,0.35)]"
            draggable={false}
          />
          {!collapsed && (
            <div className="flex flex-col min-w-0 animate-fade-in">
              <span className="font-display font-semibold text-[15px] tracking-tight leading-none text-foreground">SoftGlaze</span>
              <span className="text-[10px] text-primary font-semibold tracking-[0.18em] uppercase mt-1">{t('shell.antiDetect')}</span>
            </div>
          )}
        </div>

        {!collapsed && (
          <div
            className="mx-3 mb-3 [@media(max-height:860px)]:mb-0 flex items-center gap-2 px-3 py-2 [@media(max-height:860px)]:py-1 rounded-lg animate-fade-in"
            style={{ background: 'rgba(16,185,129,0.08)', border: '1px solid rgba(16,185,129,0.18)' }}
          >
            <span className="relative flex h-2 w-2">
              {counts.sessions > 0 && <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />}
              <span className={`relative inline-flex rounded-full h-2 w-2 ${counts.sessions > 0 ? 'bg-emerald-500' : 'bg-muted-foreground'}`} />
            </span>
            <span className={`text-xs font-medium ${counts.sessions > 0 ? 'text-emerald-500' : 'text-muted-foreground'}`}>
              {counts.sessions > 0 ? t('shell.sessionsActive', { count: counts.sessions }) : t('shell.noActiveSessions')}
            </span>
            <Activity className="w-3 h-3 text-emerald-500 ms-auto" />
          </div>
        )}

        <div className="relative flex-1 min-h-0 flex flex-col">
        <nav ref={navRef} className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-3 pb-3">
          {SECTIONS.map((section) => {
            const items = section.items
              .filter((item) => !item.cloudPhones || cloudPhonesOn)
              .filter((item) => !item.aiOnly || !meLoaded || canManageAi(me))
              .filter((item) => !item.vaultOnly || !meLoaded || canManageVault(me))
              .filter((item) => (item.superOnly ? me?.role === 'SUPER_ADMIN' : canSee(item.featureKey)));
            if (items.length === 0) return null;
            return (
              <div key={section.labelKey} className="mt-3 [@media(max-height:1120px)]:mt-2 [@media(max-height:860px)]:!mt-1.5">
                {!collapsed && <div className="px-3 mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.09em] text-muted-foreground/70">{t(section.labelKey)}</div>}
                <div className="space-y-0.5">
                  {items.map((item) => <NavItem key={item.path} {...item} label={t(item.labelKey)} collapsed={collapsed} badge={item.badgeKey ? badges[item.badgeKey] : undefined} pill={item.pillKey ? t(item.pillKey) : undefined} reserved={(item.aiOnly || item.vaultOnly) && !meLoaded} />)}
                </div>
              </div>
            );
          })}
        </nav>
        {navMore && <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-sidebar to-transparent" />}
        </div>

        <div className="px-3 pb-3 mt-auto">
          <div className="border-t border-sidebar-border pt-2.5 space-y-0.5 relative" ref={ref}>
            <LicenseTrialChip notice={licenseNotice} collapsed={collapsed} onOpen={() => navigate('/billing')} />
            <div className={short && !collapsed ? 'grid grid-flow-col auto-cols-fr items-center [&>button]:justify-center [&>button]:px-0 [&>a>div]:justify-center [&>a>div]:px-0' : 'space-y-0.5'}>
              <ThemeToggle collapsed={mini} />
              <button type="button" onClick={() => openGuide('home')} title={mini ? t('guide:menu') : undefined} aria-label={mini ? t('guide:menu') : undefined}
                className="w-full flex items-center gap-3 px-3 py-2.5 [@media(max-height:1120px)]:py-2 rounded-lg border border-transparent text-[13px] font-medium text-muted-foreground hover:bg-sidebar-accent hover:text-foreground transition-colors">
                <BookOpen className="w-[18px] h-[18px] shrink-0" strokeWidth={1.75} aria-hidden="true" />{!mini && t('guide:menu')}
              </button>
              {canSee('billing') && <NavItem path="/billing" label={t('nav.billing')} icon={CreditCard} collapsed={mini} />}
              {canSee('settings') && <NavItem path="/settings" label={t('nav.settings')} icon={Settings} collapsed={mini} />}

              <button
                onClick={() => setCollapsed((c) => !c)}
                className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-muted-foreground hover:bg-sidebar-accent hover:text-foreground transition-colors"
                title={collapsed ? t('shell.expand') : t('shell.collapse')}
                aria-label={mini ? (collapsed ? t('shell.expand') : t('shell.collapse')) : undefined}
              >
                {collapsed ? <ChevronRight className="w-[18px] h-[18px] shrink-0" strokeWidth={1.75} /> : <ChevronLeft className="w-[18px] h-[18px] shrink-0" strokeWidth={1.75} />}
                {!mini && <span className="text-[13px] font-medium">{t('shell.collapse')}</span>}
              </button>
            </div>

            <button
              ref={userBtnRef}
              onClick={() => (open ? closeMenu() : setOpen(true))}
              aria-haspopup="dialog"
              aria-expanded={open}
              title={collapsed ? `${name} — ${role}` : undefined}
              className="w-full flex items-center gap-2.5 px-2 py-2 rounded-lg hover:bg-sidebar-accent transition-colors text-start"
            >
              <span className="w-8 h-8 rounded-full grid place-items-center font-semibold text-[11px] shrink-0" style={{ background: me?.color ? me.color + '22' : 'color-mix(in srgb, var(--accent) 22%, transparent)', color: me?.color || 'var(--accent)' }}>{initials}</span>
              {!collapsed && <>
                <span className="min-w-0 flex-1">
                  <span className="block text-[12.5px] font-medium text-foreground leading-tight truncate">{name}</span>
                  <span className="block text-[10.5px] text-muted-foreground">{role}</span>
                </span>
                <ChevronsUpDown className="w-[15px] h-[15px] text-muted-foreground" strokeWidth={1.75} />
              </>}
            </button>

            <UserMenuPopover
              open={open}
              onClose={closeMenu}
              anchorRef={userBtnRef}
              me={me}
              members={members}
              roleLabel={roleLabel}
              vault={vault}
              onSwitch={doSwitch}
              pinFor={pinFor} pin={pin} setPin={setPin}
              pwFor={pwFor} pw={pw} setPw={setPw}
              err={err}
              onLock={doLock}
              onLogout={requestLogout}
              onAccount={() => { closeMenu(); navigate('/account'); }}
              onManageMembers={() => { closeMenu(); navigate('/members'); }}
            />
          </div>
        </div>
      </aside>

      <main className="flex-1 flex flex-col min-w-0 overflow-hidden bg-background">
        {/* The one licence notice (lib/licenseNotice.mjs picks it by priority). It sits in the
            column flow above the scrolling page, so it never covers page content. */}
        <ElevationNotice />
        <LicenseNoticeBanner notice={licenseNotice} onAction={() => navigate('/billing')} onDismiss={() => setBannerDismissed(true)} />
        <PromoBanner promo={promo} onDismiss={() => { dismissPromo(promo.id); setPromoHidden((s) => new Set([...s, promo.id])); }} />
        <div className="flex-1 overflow-y-auto px-4 sm:px-7 py-6">{children}</div>
        {footer.enabled && <FooterBar text={footer.text} />}
      </main>
      <ResilienceToasts />
      {teamOn && <HandoffCompose open={handoffOpen} onDone={doLogout} onCancel={() => setHandoffOpen(false)} />}
      {teamOn && <HandoffInbound />}
      <AiApprovalDialog />
      <PlanLimitPrompt onChooseProfiles={() => setChooseOpen(true)} />
      {freeWelcome && <FreeWelcomeDialog usage={freeWelcome} onDone={() => setFreeWelcome(null)} />}
      {chooseOpen && <ChooseOpenableDialog onClose={() => setChooseOpen(false)} />}
      <CommandPalette />
      <GuideHost who={{ plan: Boolean(license && (license.isPaid || license.isExempt || license.isTrial)), trial: Boolean(license && license.isTrial) }} canSteps={canSee('profiles') && can(me, 'profiles.create')} />
    </div>
  );
}
