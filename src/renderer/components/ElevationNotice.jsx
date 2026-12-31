import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, X } from 'lucide-react';
import { softglazeApi } from '@/lib/softglazeApi.js';

// "Running as administrator" (Windows, main/elevation.js). Same shape as the licence notice. It only informs, and once
// dismissed it stays dismissed: where Windows runs everything elevated, "start it normally" cannot be followed.
const DISMISSED = 'sg.elevation.dismissed';
const dismissedBefore = () => { try { return localStorage.getItem(DISMISSED) === '1'; } catch (_) { return false; } };

export default function ElevationNotice() {
  const { t } = useTranslation();
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (dismissedBefore()) return undefined;
    let live = true;
    softglazeApi.system.elevation().then((r) => { if (live && r && r.elevated) setShow(true); }).catch(() => {});
    return () => { live = false; };
  }, []);
  if (!show) return null;
  const dismiss = () => { try { localStorage.setItem(DISMISSED, '1'); } catch (_) { /* storage blocked */ } setShow(false); };
  return (
    <div role="status" data-elevation-notice className="shrink-0 flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 sm:px-7 py-2.5 bg-warning/10 border-warning/30 text-warning">
      <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
      <span className="text-[12.5px] flex-1 min-w-[12rem]">{t('elevation.text')}</span>
      <button type="button" onClick={dismiss} className="shrink-0 opacity-80 hover:opacity-100" title={t('elevation.dismiss')} aria-label={t('elevation.dismiss')}>
        <X className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
  );
}
