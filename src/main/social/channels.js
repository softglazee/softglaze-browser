'use strict';
// IPC channels of the Social Publisher. ipcHandlers.js and preload.js each list the same names in their own
// CHANNELS map (the preload is sandboxed and cannot require this file); test/socialPublisher.test.js checks
// that all three agree.
const { POST_ACTION_CHANNELS } = require('./posts/channels');
const SOCIAL_CHANNELS = Object.freeze({
  SOCIAL_STATUS: 'social:status',
  SOCIAL_OFFERS: 'social:offers',
  SOCIAL_ACCOUNTS_LIST: 'social:accounts-list',
  SOCIAL_CONNECT: 'social:connect',
  SOCIAL_CONNECT_CANCEL: 'social:connect-cancel',
  SOCIAL_RECONNECT: 'social:reconnect',
  SOCIAL_DISCONNECT: 'social:disconnect',
  SOCIAL_CREDENTIALS_GET: 'social:credentials-get',
  SOCIAL_CREDENTIALS_SET: 'social:credentials-set',
  SOCIAL_ADDON_METHODS: 'social:addon-methods',
  SOCIAL_ADDON_BUY: 'social:addon-buy',
  SOCIAL_ADDON_POLL: 'social:addon-poll',
  SOCIAL_PEOPLE_LIST: 'social:people-list',
  SOCIAL_PERSON_RENAME: 'social:person-rename',
  SOCIAL_PUBLIC_TIKTOK: 'social:public-tiktok'
});

// Channels that change something; "Visible features" (featureGate.js) refuses them for a member who has the
// page turned off. Reads stay open so the page can show its locked state.
const SOCIAL_ACTION_CHANNELS = Object.freeze([
  'social:connect', 'social:connect-cancel', 'social:reconnect', 'social:disconnect', 'social:credentials-set', 'social:person-rename', 'social:public-tiktok',
  ...POST_ACTION_CHANNELS
]);
// Buying an add-on belongs to the Add-ons page (its own "Visible features" switch), not to the Social Publisher page.
const ADDON_ACTION_CHANNELS = Object.freeze(['social:addon-buy', 'social:addon-poll']);

module.exports = { SOCIAL_CHANNELS, SOCIAL_ACTION_CHANNELS, ADDON_ACTION_CHANNELS };
