import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { Field } from '@/components/tools/ToolFrame.jsx';
import Combobox from '@/components/ui/Combobox.jsx';

// The profiles a Tools page can act on, loaded once. `chromiumOnly` keeps Firefox profiles in the list but turns
// them off (with the reason in the option text), so the owner sees why a profile cannot be picked.
export function useToolProfiles() {
  const [state, setState] = useState({ loading: true, profiles: [], running: new Set(), error: '' });
  useEffect(() => {
    let live = true;
    Promise.all([
      softglazeApi.profiles.list({}).catch((e) => { throw e; }),
      softglazeApi.sessions.list().catch(() => [])
    ]).then(([rows, sessions]) => {
      if (!live) return;
      const running = new Set((Array.isArray(sessions) ? sessions : []).map((s) => String(s.sessionId)));
      setState({ loading: false, profiles: Array.isArray(rows) ? rows : [], running, error: '' });
    }).catch((e) => { if (live) setState({ loading: false, profiles: [], running: new Set(), error: (e && e.message) || 'error' }); });
    return () => { live = false; };
  }, []);
  return [state, setState];
}

const isFirefox = (p) => String(p.browserCore || '').toLowerCase() === 'firefox';

export default function ProfilePicker({ value, onChange, profiles, running, chromiumOnly = false, label, hint, disabled }) {
  const { t } = useTranslation('tools');
  const options = useMemo(() => profiles.map((p) => ({
    id: String(p.id),
    text: `${p.title || `#${p.id}`}${running && running.has(String(p.id)) ? ` (${t('common.running')})` : ''}${chromiumOnly && isFirefox(p) ? ` - ${t('common.firefoxNo')}` : ''}`,
    off: chromiumOnly && isFirefox(p)
  })), [profiles, running, chromiumOnly, t]);
  if (profiles.length === 0) {
    return <p className="rounded-md border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">{t('common.noProfiles')}</p>;
  }
  return (
    <Field label={label || t('common.profile')} hint={hint}>
      <Combobox value={value || ''} disabled={disabled} onChange={onChange} placeholder={t('common.chooseProfile')} label={label || t('common.profile')} options={options.map((o) => ({ value: o.id, label: o.text, disabled: o.off }))} />
    </Field>
  );
}
