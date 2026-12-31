import { useTranslation } from 'react-i18next';
import { postTone } from '@/lib/socialDash.mjs';

export const TONE_COLOR = { published: 'var(--success)', scheduled: 'var(--primary)', failed: 'var(--destructive)', draft: 'var(--muted-foreground)' };
export const toneStyle = (tone) => ({ background: `color-mix(in srgb, ${TONE_COLOR[tone]} 13%, transparent)` });

export function ToneLabel({ tone }) {
  const { t } = useTranslation('socialDash');
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[12px] font-semibold text-foreground whitespace-nowrap" style={toneStyle(tone)}>
      <span className="h-2 w-2 rounded-full" style={{ background: TONE_COLOR[tone] }} aria-hidden="true" />{t(`calendar.${tone}`)}
    </span>
  );
}
export default function PostStatus({ post }) { return <ToneLabel tone={postTone(post)} />; }
