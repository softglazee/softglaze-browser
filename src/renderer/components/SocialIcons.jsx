// Small geometric platform marks (lucide has no brand icons). They stand for the platform, they are not the
// official logos; the platform name is always written next to them.
const COMMON = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true };

export function PlatformIcon({ platform, className = 'w-4 h-4' }) {
  switch (platform) {
    case 'instagram':
      return <svg {...COMMON} className={className}><rect x="3.5" y="3.5" width="17" height="17" rx="5" /><circle cx="12" cy="12" r="4" /><circle cx="17" cy="7" r="0.6" fill="currentColor" /></svg>;
    case 'tiktok':
      return <svg {...COMMON} className={className}><path d="M14 4v10.5a3.5 3.5 0 1 1-3.5-3.5" /><path d="M14 4c.4 2.2 1.9 3.6 4.5 3.8" /></svg>;
    case 'youtube':
      return <svg {...COMMON} className={className}><rect x="2.5" y="5.5" width="19" height="13" rx="4" /><path d="M10 9.5v5l4.5-2.5z" fill="currentColor" /></svg>;
    case 'x':
      return <svg {...COMMON} className={className}><path d="M5 5l14 14M19 5L5 19" /></svg>;
    case 'facebook':
      return <svg {...COMMON} className={className}><rect x="3.5" y="3.5" width="17" height="17" rx="4" /><path d="M15.5 20.5v-6.5h2l.4-2.5h-2.4V9.8c0-.8.4-1.3 1.4-1.3h1.1V6.3c-.4-.1-1.2-.2-2-.2-2 0-3.2 1.2-3.2 3.3v2.1h-2V14h2v6.5" /></svg>;
    case 'linkedin':
      return <svg {...COMMON} className={className}><rect x="3.5" y="3.5" width="17" height="17" rx="3" /><path d="M8 10.5V16M8 8v.01M12 16v-5.5M12 13c0-1.5 1-2.6 2.4-2.6S17 11.3 17 13v3" /></svg>;
    default:
      return null;
  }
}

export const PLATFORM_NAMES = { instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube', facebook: 'Facebook', x: 'X', linkedin: 'LinkedIn' };
