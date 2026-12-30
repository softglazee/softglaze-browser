'use strict';
// Which app this process is. SoftGlaze Browser (src/main/main.js) never sets anything and is unchanged. The separate
// SoftGlaze Social Publisher (src/main/socialApp/main.js) calls useSocialApp() before anything else is loaded. It shares
// the accounts, members, licence and Social Publisher code, and leaves out everything about browsers and proxies: those
// background jobs do not start (registerIpcHandlers) and their channels are refused (channelAllowed).
let social = false;

const PREFIXES = Object.freeze(['db:', 'auth:', 'account:', 'signin:', 'member:', 'license:', 'payment:', 'billing:', 'plan:', 'social:']);
const CHANNELS = Object.freeze(new Set([
  'vault:status', 'vault:unlock', 'vault:lock', 'store:status', 'settings:get-global',
  'team:reassign-profiles', 'team:seat-usage', 'team:activity', 'team:permission-catalog', 'team:export-activity',
  // A person is a row of the Profile table, without a browser behind it.
  'profile:list', 'profile:create', 'profile:rename', 'profile:delete'
]));
// The reviews by TikTok and Google cover SoftGlaze Browser, and LinkedIn and X are not decided: this app starts with
// Meta's platforms and shows the others as coming soon.
const SOCIAL_APP_PLATFORMS = Object.freeze(['instagram', 'facebook']);

module.exports = {
  useSocialApp() { social = true; },
  isSocialApp: () => social,
  // Moving the Pro plan here would take it away from SoftGlaze Browser, on the same PC too.
  channelAllowed: (channel) => !social || channel !== 'signin:move-licence' && (CHANNELS.has(channel) || PREFIXES.some((p) => String(channel).startsWith(p))),
  // An add-on this app sells: only for platforms that are open in it (so not the bundle of all six).
  sellsAddon: (platforms) => !social || (platforms.length > 0 && platforms.every((p) => SOCIAL_APP_PLATFORMS.includes(p))),
  platformOpen: (platform) => !social || SOCIAL_APP_PLATFORMS.includes(platform),
  SOCIAL_APP_PLATFORMS
};
