import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { MessagesSquare, Lock, ListChecks, ArrowRightLeft, ShieldCheck } from 'lucide-react';
import Button from '@/components/ui/Button.jsx';

// What Team Hub does, shown when it cannot be used: a one-seat plan, no members yet, turned off.
export default function TeamExplainer({ state }) {
  const { t } = useTranslation('team');
  const navigate = useNavigate();
  const key = ['one-seat', 'no-member', 'super-admin', 'off', 'inactive', 'no-permission'].includes(state) ? state : 'inactive';
  const action = key === 'one-seat' ? ['/billing', t('state.one-seat.action')] : key === 'no-member' ? ['/members', t('state.no-member.action')] : null;
  const points = [[MessagesSquare, t('tabs.channels')], [Lock, t('tabs.direct')], [ListChecks, t('tabs.tasks')], [ArrowRightLeft, t('handoff.leaveTitle')], [ShieldCheck, t('secret.title')]];
  return (
    <div className="mx-auto grid max-w-4xl gap-8 rounded-xl border border-border bg-card p-6 sm:p-8 md:grid-cols-[minmax(0,1fr)_16rem]">
      <div>
        <span className="mb-4 inline-flex h-11 w-11 items-center justify-center rounded-xl bg-primary/15 text-primary"><MessagesSquare className="h-5 w-5" aria-hidden="true" /></span>
        <h2 className="text-xl font-semibold text-foreground">{t(`state.${key}.title`)}</h2>
        <p className="mt-2 max-w-xl text-[14px] leading-relaxed text-muted-foreground">{t(`state.${key}.body`)}</p>
        {action && <Button className="mt-5" onClick={() => navigate(action[0])}>{action[1]}</Button>}
      </div>
      <ul className="space-y-2.5 self-center">
        {points.map(([Icon, label]) => <li key={label} className="flex items-center gap-3 rounded-lg border border-border bg-secondary/50 px-3 py-2.5 text-[13px] text-foreground"><Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" /><span className="min-w-0 [overflow-wrap:anywhere]">{label}</span></li>)}
      </ul>
    </div>
  );
}
