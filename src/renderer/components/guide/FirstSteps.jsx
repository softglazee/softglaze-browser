import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRight, Check, Play, Plus } from 'lucide-react';
import Button from '@/components/ui/Button.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { STEPS_KEY, openGuide } from '@/lib/guide.mjs';

const OPENED = 'sg.firstSteps.opened';
const get = (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } };
const put = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (_) { /* storage blocked */ } };

// The first three steps, on the real Profiles page and with its own buttons: make a profile, open it, make a second one.
// Shown to a member who may create profiles, once, on a workspace that had none (or again from the Guide). Hide and Finish
// set the same flag the old setup window had (onboardingDone), so nobody who finished that sees this.
export default function FirstSteps({ ready, profiles, running, onCreate, onOpen }) {
  const { t } = useTranslation('guide');
  const [on, setOn] = useState(get(STEPS_KEY) === 'on');
  const [opened, setOpened] = useState(get(OPENED) === '1');
  useEffect(() => { const again = () => { put(OPENED, null); setOpened(false); setOn(true); }; window.addEventListener('sg-first-steps', again); return () => window.removeEventListener('sg-first-steps', again); }, []);
  useEffect(() => {
    if (!ready || on) return undefined;
    let live = true;
    softglazeApi.settings.getGlobal().catch(() => null).then((g) => {
      if (!live || !g || g.onboardingDone) return;
      if (profiles.length === 0) { put(STEPS_KEY, 'on'); setOn(true); } else softglazeApi.settings.setGlobal({ onboardingDone: true }).catch(() => {});
    });
    return () => { live = false; };
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (on && running > 0 && !opened) { put(OPENED, '1'); setOpened(true); } }, [on, running, opened]);
  if (!on || !ready) return null;
  const first = profiles[profiles.length - 1];
  const done = [profiles.length > 0, opened && profiles.length > 0, opened && profiles.length > 1];
  const now = done.indexOf(false);
  const close = (tour) => { put(STEPS_KEY, null); put(OPENED, null); setOn(false); softglazeApi.settings.setGlobal({ onboardingDone: true }).catch(() => {}); if (tour) openGuide('home'); };
  const steps = [
    { id: 'make', ok: t('steps.make.ok', { name: first ? first.title : '' }), action: <Button variant="primary" size="sm" onClick={onCreate}><Plus className="h-3.5 w-3.5" aria-hidden="true" />{t('steps.make.title')}</Button> },
    { id: 'open', ok: t('steps.open.ok'), action: first && <Button variant="primary" size="sm" onClick={() => onOpen(first.id)} className="max-w-full"><Play className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span className="truncate">{t('steps.open.button', { name: first.title })}</span></Button> },
    { id: 'second', ok: t('steps.second.ok'), action: <Button variant="primary" size="sm" onClick={onCreate}><Plus className="h-3.5 w-3.5" aria-hidden="true" />{t('steps.second.button')}</Button> }
  ];
  return (
    <section aria-labelledby="first-steps" className="mb-6 rounded-xl border border-primary/30 bg-card p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-56"><h2 id="first-steps" className="font-display text-[16px] font-semibold text-foreground">{t('steps.title')}</h2><p className="mt-0.5 text-[13px] text-muted-foreground">{t('steps.body')}</p></div>
        {now === -1
          ? <div className="flex flex-wrap gap-2"><Button variant="secondary" size="sm" onClick={() => close(false)}>{t('steps.finish')}</Button><Button variant="primary" size="sm" onClick={() => close(true)}>{t('steps.tour')}<ArrowRight className="h-3.5 w-3.5 rtl:rotate-180" aria-hidden="true" /></Button></div>
          : <Button variant="ghost" size="sm" onClick={() => close(false)}>{t('steps.hide')}</Button>}
      </div>
      <ol className="grid gap-3 md:grid-cols-3">
        {steps.map((s, i) => (
          <li key={s.id} aria-current={now === i ? 'step' : undefined} className={`flex min-w-0 flex-col rounded-lg border p-3.5 ${now === i ? 'border-primary bg-primary/5' : 'border-border'}`}>
            <h3 className="flex items-center gap-2.5 text-[14px] font-semibold text-foreground">
              <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-[12px] font-bold ${now === i ? 'bg-primary text-white' : 'bg-secondary text-foreground'}`} aria-hidden="true">{done[i] ? <Check className="h-3.5 w-3.5" style={{ color: 'var(--success)' }} /> : i + 1}</span>
              {t(`steps.${s.id}.title`)}{done[i] && <span className="sr-only"> ({t('steps.done')})</span>}
            </h3>
            <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">{done[i] ? s.ok : t(`steps.${s.id}.body`)}</p>
            {now === i && <div className="mt-auto min-w-0 pt-3">{s.action}</div>}
          </li>
        ))}
      </ol>
    </section>
  );
}
