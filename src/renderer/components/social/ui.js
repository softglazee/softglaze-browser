import i18next from 'i18next';
import { PLATFORM_NAMES } from '@/components/SocialIcons.jsx';

// Shared class names for the Social Publisher tabs (same look as SocialPage.jsx).
export const primaryBtn = 'min-h-10 px-4 rounded-lg text-[13px] font-semibold text-white bg-primary hover:bg-primary-hover disabled:opacity-50 inline-flex items-center justify-center gap-2';
export const secondaryBtn = 'min-h-10 px-3 rounded-lg text-[13px] font-semibold border border-border text-foreground hover:bg-secondary disabled:opacity-50 inline-flex items-center justify-center gap-2';
export const fieldCls = 'w-full min-h-10 px-3 rounded-lg border border-border bg-background text-[13px] text-foreground placeholder:text-muted-foreground';
export const areaCls = 'w-full px-3 py-2 rounded-lg border border-border bg-background text-[13px] text-foreground placeholder:text-muted-foreground leading-relaxed';
export const labelCls = 'block text-[12px] font-semibold text-foreground mb-1';
export const hintCls = 'text-[12px] text-muted-foreground';
export const dangerStyle = { color: 'var(--destructive)' };

// Translated text of one validation issue ({ code, params }) from the main process.
export function issueText(t, issue) {
  if (issue.code === 'PLATFORM_NOT_BOUGHT') return i18next.t('addons:errors.PLATFORM_NOT_BOUGHT', { platform: PLATFORM_NAMES[issue.platform] || issue.platform || '' });
  if (issue.code === 'VIDEO_RIGHTS') return i18next.t('socialDash:lib.blocked');
  return t(`issues.${issue.code}`, { ...(issue.params || {}), defaultValue: t('issues.generic', { code: issue.code }) });
}
