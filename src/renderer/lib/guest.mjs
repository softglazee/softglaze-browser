// PROTOTYPE (design preview only, 31 Dec 2026): use SoftGlaze before creating an account. Only the window knows about it; main
// has no guest rules yet, so it is switched on only in a preview build (VITE_GUEST_PREVIEW=1) and never in a release.
const KEY = 'sg.guest';
export const GUEST_PROFILES = 3;
export const GUEST_LOCKED = Object.freeze(['/ai', '/social', '/addons', '/batch-import', '/team', '/members']);
export const guestPreview = () => Boolean(import.meta.env && import.meta.env.VITE_GUEST_PREVIEW === '1');
export function isGuest() { try { return guestPreview() && localStorage.getItem(KEY) === '1'; } catch (_) { return false; } }
export function setGuest(on) { try { if (on) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY); } catch (_) { /* storage blocked */ } }
export const GUEST_EVENT = 'sg-guest'; // detail: 'signup' | 'limit'
export const guestAsk = (what) => window.dispatchEvent(new CustomEvent(GUEST_EVENT, { detail: what }));
