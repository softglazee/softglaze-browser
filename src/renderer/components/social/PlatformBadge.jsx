import { PlatformIcon, PLATFORM_NAMES } from '@/components/SocialIcons.jsx';

// The platform mark on the platform's colour, so accounts are recognised at a glance. The name is always there for screen readers.
const COLOR = { instagram: '#c9306b', facebook: '#1669d6', tiktok: '#111111', youtube: '#d4170f', x: '#111111', linkedin: '#0a5fae' };
const SIZE = { xs: ['h-4 w-4 rounded', 'w-3 h-3'], sm: ['h-5 w-5 rounded-[5px]', 'w-3.5 h-3.5'], md: ['h-8 w-8 rounded-lg', 'w-5 h-5'] };

export default function PlatformBadge({ platform, size = 'sm', className = '' }) {
  const [box, icon] = SIZE[size];
  return (
    <span className={`inline-grid place-items-center shrink-0 text-white ring-1 ring-white/15 ${box} ${className}`} style={{ background: COLOR[platform] || 'var(--muted-foreground)' }}>
      <PlatformIcon platform={platform} className={icon} /><span className="sr-only">{PLATFORM_NAMES[platform]}</span>
    </span>
  );
}
