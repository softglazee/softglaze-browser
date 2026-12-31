import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Clock, Lock, ShoppingCart, Sparkles } from 'lucide-react';
import { PLATFORM_NAMES } from '@/components/SocialIcons.jsx';
import { primaryBtn, secondaryBtn } from '@/components/addons/AddonCards.jsx';
import { fmtDateTime, intlLocale } from '@/lib/intl.mjs';

const MAX_SHOWN = 20;

function names(ids) {
  const list = (ids || []).map((id) => PLATFORM_NAMES[id] || id);
  try { return new Intl.ListFormat(intlLocale(), { style: 'long', type: 'conjunction' }).format(list); } catch (_) { return list.join(', '); }
}

// While the free trial is what unlocks Social Publisher: what is included, until when, and the button to buy.
export function TrialBanner({ trial }) {
  const { t } = useTranslation('social');
  const navigate = useNavigate();
  return (
    <section className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3" aria-labelledby="social-trial">
      <Clock className="w-5 h-5 text-primary shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1 basis-64">
        <h2 id="social-trial" className="text-[14px] font-semibold text-foreground">{t('trial.title', { date: fmtDateTime(trial.until) })}</h2>
        <p className="mt-0.5 text-[13px] text-muted-foreground leading-relaxed">{t('trial.body', { platforms: names(trial.platforms) })}</p>
      </div>
      <button type="button" className={secondaryBtn} onClick={() => navigate('/addons')}><ShoppingCart className="w-4 h-4" aria-hidden="true" />{t('trial.buy')}</button>
    </section>
  );
}

// After the free trial: Social Publisher is off, what is kept, and the planned posts that do not go out.
export function TrialEnded({ ended }) {
  const { t } = useTranslation('social');
  const navigate = useNavigate();
  const posts = ended.posts || [];
  return (
    <section className="rounded-xl border border-border bg-card p-5 sm:p-7" aria-labelledby="social-ended">
      <div className="flex items-start gap-3">
        <span className="h-10 w-10 rounded-xl bg-primary/10 text-primary grid place-items-center shrink-0" aria-hidden="true"><Lock className="w-5 h-5" /></span>
        <div className="min-w-0">
          <h2 id="social-ended" className="text-[17px] font-semibold text-foreground">{t('ended.title', { date: fmtDateTime(ended.at) })}</h2>
          <p className="mt-1.5 text-[13.5px] text-muted-foreground leading-relaxed">{t('ended.off')}</p>
          <p className="mt-2 text-[13.5px] text-foreground leading-relaxed">{t('ended.kept')}</p>
        </div>
      </div>
      <ul className="mt-4 flex flex-wrap gap-x-6 gap-y-1 text-[13px] text-foreground">
        <li>{t('ended.accounts', { n: ended.accounts })}</li>
        <li>{t('ended.drafts', { n: ended.drafts })}</li>
      </ul>
      {posts.length > 0 && (
        <div className="mt-5">
          <h3 className="text-[14px] font-semibold text-foreground">{t('ended.postsTitle')}</h3>
          <ul className="mt-2 divide-y divide-border rounded-lg border border-border">
            {posts.slice(0, MAX_SHOWN).map((p) => (
              <li key={p.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-3 py-2.5 text-[13px]">
                <span className="min-w-0 flex-1 basis-48 font-medium text-foreground [overflow-wrap:anywhere] line-clamp-2">{p.title || t('ended.untitled')}</span>
                <span className="text-muted-foreground">{PLATFORM_NAMES[p.platform] || p.platform} · {fmtDateTime(p.at)}</span>
                <span className="basis-full text-[12.5px]" style={{ color: p.stopped ? 'var(--destructive)' : 'var(--muted-foreground)' }}>{p.stopped ? t('ended.stopped') : t('ended.waiting')}</span>
              </li>
            ))}
          </ul>
          {posts.length > MAX_SHOWN && <p className="mt-2 text-[12.5px] text-muted-foreground">{t('ended.more', { n: posts.length - MAX_SHOWN })}</p>}
        </div>
      )}
      <p className="mt-5 text-[12.5px] text-muted-foreground">{t('locked.needsPlan')}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={primaryBtn} onClick={() => navigate('/addons')}><ShoppingCart className="w-4 h-4" aria-hidden="true" />{t('trial.buy')}</button>
        <button type="button" className={secondaryBtn} onClick={() => navigate('/billing')}><Sparkles className="w-4 h-4" aria-hidden="true" />{t('locked.cta')}</button>
      </div>
    </section>
  );
}
