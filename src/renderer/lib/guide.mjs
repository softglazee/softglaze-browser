// The guide: one list of topics used by the tour, by "How this page works" on each page and by the chapter list, so they
// can never say different things. A topic = one menu item. Words: i18n namespace "guide" (topics.<id>.what / when / points.<n>),
// names: the menu's own labels. Pure, so node:test checks it against AppShell.jsx.
//   needs   what the member must have for it: plan (Pro or Enterprise), addon
//   inTrial the free trial includes it, so no add-on is asked for while the trial runs
//   points  how many "on this page" lines; parts[i] = data-guide name of the page part line i is about (shown when it is clicked)
export const TOPICS = Object.freeze({
  dashboard: { path: '/dashboard', nav: 'nav.dashboard', points: 3 },
  profiles: { path: '/profiles', nav: 'nav.profiles', points: 5, parts: ['profiles-new', 'profiles-table', 'profiles-filters', 'profiles-toolbar', 'profiles-stats'] },
  groups: { path: '/groups', nav: 'nav.groups', points: 2 },
  // In the menu only where cloud phones are turned on (src/main/cloudPhones/flag.js), so the guide shows it only there.
  cloudPhones: { path: '/cloud-phones', nav: 'cloudPhones:nav', points: 3 },
  proxyProviders: { path: '/proxy-providers', nav: 'nav.proxyProviders', points: 2 },
  proxies: { path: '/proxies', nav: 'nav.proxies', points: 3 },
  freeProxies: { path: '/free-proxies', nav: 'nav.freeProxies', points: 3 },
  browsers: { path: '/browsers', nav: 'nav.browsers', points: 2 },
  extensions: { path: '/extensions', nav: 'nav.extensions', points: 2 },
  startLinks: { path: '/start-links', nav: 'nav.startLinks', points: 2 },
  tools: { path: '/tools', nav: 'nav.tools', points: 3 },
  batchImport: { path: '/batch-import', nav: 'nav.batchImport', points: 2 },
  automation: { path: '/automation', nav: 'nav.automation', points: 4 },
  ai: { path: '/ai', nav: 'nav.ai', points: 3 },
  dataVault: { path: '/personas', nav: 'nav.dataVault', points: 2 },
  // One line for each tab of Social Publisher; clicking the line rings the tab.
  social: { path: '/social', nav: 'nav.social', points: 6, needs: ['plan', 'addon'], inTrial: true, parts: ['social-tab-home', 'social-tab-calendar', 'social-tab-compose', 'social-tab-library', 'social-tab-posts', 'social-tab-accounts'] },
  addons: { path: '/addons', nav: 'nav.addons', points: 2, needs: ['plan'] },
  team: { path: '/team', nav: 'team:nav.team', points: 3, needs: ['plan'] },
  members: { path: '/members', nav: 'nav.members', points: 3, needs: ['plan'] },
  billing: { path: '/billing', nav: 'nav.billing', points: 2 },
  settings: { path: '/settings', nav: 'nav.settings', points: 3 },
  trash: { path: '/trash', nav: 'nav.trash', points: 2 }
});

export const CHAPTERS = Object.freeze([
  { id: 'start', topics: ['dashboard', 'profiles', 'groups', 'cloudPhones'] },
  { id: 'proxies', topics: ['proxyProviders', 'proxies', 'freeProxies'] },
  { id: 'browser', topics: ['browsers', 'extensions', 'startLinks', 'tools'] },
  { id: 'time', topics: ['batchImport', 'automation', 'ai', 'dataVault'] },
  { id: 'people', topics: ['social', 'addons', 'team', 'members'] },
  { id: 'safety', topics: ['billing', 'settings', 'trash'] }
]);

export const topicOfPath = (path) => Object.keys(TOPICS).find((id) => TOPICS[id].path === path) || null;

// What to say about needs: "plan" only while the licence is not Pro or Enterprise, "addon" not for what a running trial includes.
export function needsOf(id, { plan = false, trial = false } = {}) {
  return (TOPICS[id].needs || []).filter((n) => (n === 'plan' ? !plan : !(trial && TOPICS[id].inTrial)));
}

// A workspace that never had its first steps and has no profile opens on Profiles instead of the Dashboard.
export const startsOnProfiles = (settings, profiles, path) => Boolean(settings && !settings.onboardingDone && Array.isArray(profiles) && !profiles.length && (path === '/' || path === '/dashboard'));

// The chapters with the topics this member has in the menu. has(path) -> boolean.
export const chaptersFor = (has) => CHAPTERS.map((c) => ({ ...c, topics: c.topics.filter((id) => has(TOPICS[id].path)) })).filter((c) => c.topics.length);

const DONE = 'sg.guide.chapters';
export function readDone() { try { const v = JSON.parse(localStorage.getItem(DONE) || '[]'); return Array.isArray(v) ? v : []; } catch (_) { return []; } }
export function markDone(id) { try { localStorage.setItem(DONE, JSON.stringify([...new Set([...readDone(), id])])); } catch (_) { /* storage blocked */ } }

export const GUIDE_EVENT = 'sg-guide'; // detail: { open: 'home' | 'page' | 'steps' }
export const openGuide = (open) => window.dispatchEvent(new CustomEvent(GUIDE_EVENT, { detail: { open } }));
export const STEPS_KEY = 'sg.firstSteps'; // 'on' while the 3 first steps are on the Profiles page
