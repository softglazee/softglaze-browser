import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { BookOpen, LifeBuoy, Sparkles, Server, ScrollText, ArrowUpRight } from 'lucide-react';
import { softglazeApi } from '@/lib/softglazeApi.js';

// Compact links: website pages open in the browser (through main, by key), in-app pages navigate.
const chip = 'group inline-flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-secondary/40';

export default function QuickLinksRow() {
  const { t } = useTranslation('versionCard');
  const open = (key) => softglazeApi.updater.openLink(key).catch(() => {});
  const ext = [
    { key: 'docs', icon: BookOpen, label: t('links.docs') },
    { key: 'support', icon: LifeBuoy, label: t('links.support') }
  ];
  return (
    <nav className="flex flex-wrap items-center gap-2" aria-label={t('links.title')}>
      {ext.map(({ key, icon: Icon, label }) => (
        <button key={key} type="button" onClick={() => open(key)} className={chip}>
          <Icon className="h-3.5 w-3.5 text-primary" aria-hidden="true" /> {label}
          <ArrowUpRight className="h-3 w-3 text-muted-foreground group-hover:text-primary" aria-hidden="true" />
        </button>
      ))}
      <Link to="/ai" className={chip}><Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden="true" /> {t('links.ai')}</Link>
      <Link to="/proxy-providers" className={chip}><Server className="h-3.5 w-3.5 text-primary" aria-hidden="true" /> {t('links.providers')}</Link>
      <button type="button" onClick={() => open('changelog')} className={chip}>
        <ScrollText className="h-3.5 w-3.5 text-primary" aria-hidden="true" /> {t('links.changelog')}
        <ArrowUpRight className="h-3 w-3 text-muted-foreground group-hover:text-primary" aria-hidden="true" />
      </button>
    </nav>
  );
}
