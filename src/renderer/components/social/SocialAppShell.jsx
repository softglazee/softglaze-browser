import { useCallback, useEffect, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { BarChart3, CalendarDays, FileSpreadsheet, FolderOpen, Home, LogOut, Moon, Plus, ShoppingCart, Sun, UserCog, Users } from 'lucide-react';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { getStoredTheme, setTheme } from '@/lib/theme.js';
import { usePermissions } from '@/lib/usePermissions.js';
import { Initial } from './TeamHome.jsx';
import { primaryBtn } from './ui.js';

const NAV = [['home', Home], ['calendar', CalendarDays], ['bulk', FileSpreadsheet], ['library', FolderOpen], ['posts', BarChart3], ['accounts', Users]];
export const PEOPLE_CHANGED = 'sg-social-people-changed'; // SocialPage says so after an account or a person changed

// The window of the separate SoftGlaze Social Publisher app: menu and people on the left, the page on the right.
export default function SocialAppShell({ children }) {
  const { t } = useTranslation('socialDash');
  const tc = useTranslation('members').t;
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const perm = usePermissions();
  const [people, setPeople] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [theme, setT] = useState(getStoredTheme());
  const load = useCallback(() => {
    Promise.all([softglazeApi.social.listPeople(), softglazeApi.social.listAccounts()]).then(([p, a]) => { setPeople((p.people || []).sort((x, y) => String(x.title).localeCompare(String(y.title)))); setAccounts(a.accounts || []); }).catch(() => { /* locked or signed out: the page says so */ });
  }, []);
  useEffect(() => { load(); window.addEventListener(PEOPLE_CHANGED, load); return () => window.removeEventListener(PEOPLE_CHANGED, load); }, [load]);
  const picked = new URLSearchParams(search).get('person');
  const item = 'flex items-center gap-2.5 min-h-10 rounded-lg px-2.5 text-[13.5px] font-medium';
  const link = ({ isActive }) => `${item} ${isActive ? 'bg-primary/10 text-primary font-semibold' : 'text-foreground hover:bg-secondary'}`;
  const me = perm.me;
  async function signOut() { try { await softglazeApi.members.logout(); } catch (_) { /* the reload shows the sign-in either way */ } window.location.reload(); }

  return (
    <div className="flex h-screen bg-background text-foreground font-sans overflow-hidden">
      <aside className="w-60 shrink-0 flex flex-col px-3 py-4 overflow-hidden">
        <div className="flex items-center gap-2.5 px-2 pb-4"><img src="/logos/app-source-512.png" alt="" className="h-8 w-8 object-contain" draggable={false} /><span className="font-display font-semibold text-[15px] leading-tight">Social Publisher</span></div>
        <button type="button" className={`${primaryBtn} w-full mb-3`} onClick={() => navigate('/social/compose?new=1')}><Plus className="w-4 h-4" aria-hidden="true" />{t('tabs.compose')}</button>
        <nav aria-label="Social Publisher" className="space-y-0.5">{NAV.map(([id, Icon]) => <NavLink key={id} to={`/social/${id}`} className={link}><Icon className="w-[18px] h-[18px]" strokeWidth={1.75} aria-hidden="true" />{t(`tabs.${id === 'accounts' && people.length > 1 ? 'people' : id}`)}</NavLink>)}</nav>
        {people.length > 0 && <h2 className="px-2.5 pt-5 pb-1.5 text-[12.5px] font-semibold text-muted-foreground">{t('people.title')}</h2>}
        <ul className="flex-1 min-h-0 overflow-y-auto space-y-0.5">
          {people.map((p) => {
            const own = accounts.filter((a) => a.profileId === p.id); const broken = own.some((a) => a.status !== 'connected');
            return (
              <li key={p.id}><button type="button" aria-current={pathname === '/social/accounts' && picked === String(p.id) ? 'true' : undefined} onClick={() => navigate(`/social/accounts?person=${p.id}`)} className={`${item} w-full text-start min-h-11 hover:bg-secondary ${pathname === '/social/accounts' && picked === String(p.id) ? 'bg-secondary' : ''}`}>
                <Initial name={p.title} /><span className="min-w-0 flex-1 truncate" title={p.title}>{p.title}</span>
                {broken ? <span className="h-2 w-2 rounded-full shrink-0" style={{ background: 'var(--warning)' }}><span className="sr-only">{t('people.fix')}</span></span> : <span className="text-[12px] text-muted-foreground tabular-nums">{own.length}</span>}
              </button></li>
            );
          })}
        </ul>
        <div className="pt-3 mt-2 border-t border-border space-y-0.5">
          {(!me || me.role === 'OWNER' || me.role === 'SUPER_ADMIN') && <NavLink to="/addons" className={link}><ShoppingCart className="w-[18px] h-[18px]" strokeWidth={1.75} aria-hidden="true" />{t('app.shop')}</NavLink>}
          {perm.can('members.manage') && <NavLink to="/members" className={link}><UserCog className="w-[18px] h-[18px]" strokeWidth={1.75} aria-hidden="true" />{t('app.team')}</NavLink>}
          <button type="button" className={`${item} w-full hover:bg-secondary`} onClick={() => setT(setTheme(theme === 'dark' ? 'light' : 'dark'))}>{theme === 'dark' ? <Sun className="w-[18px] h-[18px]" strokeWidth={1.75} aria-hidden="true" /> : <Moon className="w-[18px] h-[18px]" strokeWidth={1.75} aria-hidden="true" />}{theme === 'dark' ? t('app.light') : t('app.dark')}</button>
          {me && <div className="flex items-center gap-2 px-2.5 pt-1.5"><span className="min-w-0 flex-1"><span className="block text-[12px] text-muted-foreground">{t('app.signedIn')}</span><span className="block truncate text-[13px] font-semibold">{me.name} ({tc(`roles.${me.role}`)})</span></span>
            <button type="button" className="h-10 w-10 grid place-items-center rounded-lg hover:bg-secondary" aria-label={t('app.signOut')} title={t('app.signOut')} onClick={signOut}><LogOut className="w-[18px] h-[18px]" strokeWidth={1.75} aria-hidden="true" /></button></div>}
          <p className="flex gap-2 px-2.5 pt-2 text-[12px] leading-snug text-muted-foreground"><span className="mt-1 h-2 w-2 rounded-full shrink-0" style={{ background: 'var(--success)' }} aria-hidden="true" />{t('app.posting')}</p>
        </div>
      </aside>
      <main className="flex-1 min-w-0 my-2 me-2 rounded-2xl border border-border bg-card overflow-y-auto"><div className="mx-auto max-w-[1400px] p-6">{children}</div></main>
    </div>
  );
}
