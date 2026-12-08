import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, Bot, Calculator, Clock, Cookie, ExternalLink, KeyRound, FileSpreadsheet, Network, ScanSearch, ShieldCheck } from 'lucide-react';
import PageHeader from '@/components/PageHeader.jsx';
import { useCurrentMember } from '@/lib/usePermissions.js';
import { canManageAi } from '@/lib/aiCore.mjs';

// The Tools landing page: the five tools that work on this computer (each opens its own page), then the website's
// other free tools. The website links open in the default browser (main.js sends target=_blank links out).
const TOOLS = [
  { id: 'profileTest', path: '/tools/profile-test', icon: ShieldCheck },
  { id: 'proxyConverter', path: '/tools/proxy-converter', icon: Network },
  { id: 'cookieConverter', path: '/tools/cookie-converter', icon: Cookie },
  { id: 'timezone', path: '/tools/timezone-matcher', icon: Clock },
  { id: 'usernameBuilder', path: '/tools/username-builder', icon: KeyRound },
  { id: 'profileCsv', path: '/tools/profile-csv', icon: FileSpreadsheet }
];

const MORE = [
  { id: 'proxyCost', href: 'https://browser.softglaze.com/tools/proxy-cost?utm_source=app&utm_medium=tools', icon: Calculator },
  { id: 'userAgent', href: 'https://browser.softglaze.com/tools/user-agent?utm_source=app&utm_medium=tools', icon: ScanSearch }
];

const card = 'group flex h-full min-w-0 flex-col rounded-xl border border-border bg-card p-5 shadow-lg shadow-black/5 transition-colors hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary';

export default function ToolsHubPage() {
  const { t } = useTranslation('tools');
  const me = useCurrentMember();
  // The AI page is for members who may manage SoftGlaze AI; others do not get the card.
  const showMcp = me === undefined || canManageAi(me);
  return (
    <div className="mx-auto w-full max-w-6xl">
      <PageHeader eyebrow={t('frame.eyebrow')} title={t('hub.title')} description={t('hub.description')} className="!mb-5" />
      <p className="mb-6 flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
        <span>{t('hub.privacy')}</span>
      </p>
      <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {TOOLS.map(({ id, path, icon: Icon }) => (
          <li key={id}>
            <Link to={path} className={card}>
              <span className="mb-4 grid h-10 w-10 place-items-center rounded-lg border border-primary/20 bg-primary/10 text-primary"><Icon className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" /></span>
              <h2 className="text-sm font-semibold text-card-foreground">{t(`hub.tools.${id}.name`)}</h2>
              <p className="mt-1.5 flex-1 text-xs leading-relaxed text-muted-foreground">{t(`hub.tools.${id}.blurb`)}</p>
              <span className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-primary">{t(`hub.tools.${id}.cta`)}<ArrowUpRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5 rtl:-scale-x-100" aria-hidden="true" /></span>
            </Link>
          </li>
        ))}
      </ul>

      <h2 className="mb-1 mt-9 text-sm font-semibold text-foreground">{t('hub.moreTitle')}</h2>
      <p className="mb-4 text-xs text-muted-foreground">{t('hub.moreHint')}</p>
      <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {MORE.map(({ id, href, icon: Icon }) => (
          <li key={id}>
            <a href={href} target="_blank" rel="noreferrer" className={card}>
              <span className="mb-3 grid h-9 w-9 place-items-center rounded-lg border border-border bg-secondary text-muted-foreground"><Icon className="h-4.5 w-4.5" strokeWidth={1.75} aria-hidden="true" /></span>
              <h3 className="text-sm font-semibold text-card-foreground">{t(`hub.more.${id}.name`)}</h3>
              <p className="mt-1.5 flex-1 text-xs leading-relaxed text-muted-foreground">{t(`hub.more.${id}.blurb`)}</p>
              <span className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-primary">{t('hub.onWebsite')}<ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /></span>
            </a>
          </li>
        ))}
        {showMcp && <li>
          <Link to="/ai?tab=connect" className={card}>
            <span className="mb-3 grid h-9 w-9 place-items-center rounded-lg border border-border bg-secondary text-muted-foreground"><Bot className="h-4.5 w-4.5" strokeWidth={1.75} aria-hidden="true" /></span>
            <h3 className="text-sm font-semibold text-card-foreground">{t('hub.more.mcp.name')}</h3>
            <p className="mt-1.5 flex-1 text-xs leading-relaxed text-muted-foreground">{t('hub.more.mcp.blurb')}</p>
            <span className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-primary">{t('hub.more.mcp.cta')}<ArrowUpRight className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" /></span>
          </Link>
        </li>}
      </ul>
    </div>
  );
}
