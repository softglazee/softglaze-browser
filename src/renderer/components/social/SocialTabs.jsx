import { useTranslation } from 'react-i18next';

export const SOCIAL_TABS = ['home', 'calendar', 'compose', 'bulk', 'library', 'posts', 'accounts'];

// Home | Calendar | New post | Bulk upload | Results | Accounts, as a real tablist (arrow keys move between the tabs).
export default function SocialTabs({ tab, onChange, several = false }) {
  const { t } = useTranslation('socialDash');
  const label = useTranslation('socialPosts').t('tabs.label');
  const onKey = (e) => {
    const i = SOCIAL_TABS.indexOf(tab);
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const next = SOCIAL_TABS[(i + (e.key === 'ArrowRight' ? 1 : SOCIAL_TABS.length - 1)) % SOCIAL_TABS.length];
      onChange(next);
      requestAnimationFrame(() => { const el = document.getElementById(`social-tab-${next}`); if (el) el.focus(); });
    }
  };
  return (
    <div role="tablist" aria-label={label} className="flex sm:gap-1 border-b border-border overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" onKeyDown={onKey}>
      {SOCIAL_TABS.map((id) => (
        <button key={id} id={`social-tab-${id}`} data-guide={`social-tab-${id}`} type="button" role="tab" aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} onClick={() => onChange(id)}
          className={`min-h-11 px-3 sm:px-4 -mb-px shrink-0 text-[13px] font-semibold whitespace-nowrap border-b-2 ${tab === id ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>
          {t(`tabs.${id === 'accounts' && several ? 'people' : id}`)}
        </button>
      ))}
    </div>
  );
}
