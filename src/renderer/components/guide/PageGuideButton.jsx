import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CircleHelp } from 'lucide-react';
import { openGuide, topicOfPath } from '@/lib/guide.mjs';

// "How this page works", in the page's own header. Nothing on a page without a topic and in the separate Social Publisher app.
export default function PageGuideButton() {
  const { t } = useTranslation('guide');
  const { pathname } = useLocation();
  if (!topicOfPath(pathname) || window.softglaze?.edition === 'social') return null;
  return (
    <button type="button" onClick={() => openGuide('page')} className="inline-flex min-h-7 items-center gap-1.5 rounded-md px-1.5 text-[12px] font-medium normal-case tracking-normal text-muted-foreground hover:bg-secondary hover:text-foreground">
      <CircleHelp className="h-3.5 w-3.5" aria-hidden="true" />{t('page.button')}
    </button>
  );
}
