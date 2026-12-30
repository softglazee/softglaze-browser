'use strict';
// IPC channels of the Social Publisher composer, queue, plan import and background setting. ipcHandlers.js and
// preload.js list the same names in their own CHANNELS maps (the preload is sandboxed); test/socialComposer.test.js
// checks that all three agree.
const POST_CHANNELS = Object.freeze({
  SOCIAL_POSTS_META: 'social:posts-meta',
  SOCIAL_POSTS_LIST: 'social:posts-list',
  SOCIAL_POSTS_VALIDATE: 'social:posts-validate',
  SOCIAL_POSTS_CREATE: 'social:posts-create',
  SOCIAL_POSTS_UPDATE: 'social:posts-update',
  SOCIAL_POSTS_CANCEL: 'social:posts-cancel',
  SOCIAL_POSTS_SCHEDULE: 'social:posts-schedule',
  SOCIAL_POSTS_RETRY: 'social:posts-retry',
  SOCIAL_POSTS_REMOVE: 'social:posts-remove',
  SOCIAL_POSTS_EVENT: 'social:posts-event',
  SOCIAL_PICK_FILE: 'social:pick-file',
  SOCIAL_MEDIA_URL: 'social:media-url',
  SOCIAL_TAGS_GET: 'social:tags-get',
  SOCIAL_TAGS_SET: 'social:tags-set',
  SOCIAL_QUEUE_GET: 'social:queue-get',
  SOCIAL_QUEUE_SET: 'social:queue-set',
  SOCIAL_PLAN_PREVIEW: 'social:plan-preview',
  SOCIAL_PLAN_COMMIT: 'social:plan-commit',
  SOCIAL_PLAN_TEMPLATE: 'social:plan-template',
  SOCIAL_BACKGROUND_GET: 'social:background-get',
  SOCIAL_BACKGROUND_SET: 'social:background-set',
  SOCIAL_LIBRARY_LIST: 'social:library-list',
  SOCIAL_LIBRARY_LINKS: 'social:library-links',
  SOCIAL_LIBRARY_REFRESH: 'social:library-refresh',
  SOCIAL_LIBRARY_TOTALS: 'social:library-totals',
  SOCIAL_LIBRARY_HISTORY: 'social:library-history',
  SOCIAL_LIBRARY_EDIT: 'social:library-edit',
  SOCIAL_LIBRARY_DELETE: 'social:library-delete',
  SOCIAL_TIKTOK_CREATOR: 'social:tiktok-creator',
  SOCIAL_LIBRARY_SETTINGS_GET: 'social:library-settings-get',
  SOCIAL_LIBRARY_SETTINGS_SET: 'social:library-settings-set',
  SOCIAL_MEDIA_LIST: 'social:media-list',
  SOCIAL_MEDIA_FOLDER_ADD: 'social:media-folder-add',
  SOCIAL_MEDIA_FOLDER_UPDATE: 'social:media-folder-update',
  SOCIAL_MEDIA_FOLDER_REMOVE: 'social:media-folder-remove',
  SOCIAL_MEDIA_RIGHTS: 'social:media-rights'
});

// Channels that change something (the "Visible features" gate refuses them for a member with the page off).
const POST_ACTION_CHANNELS = Object.freeze([
  'social:posts-create', 'social:posts-update', 'social:posts-cancel', 'social:posts-schedule', 'social:posts-retry', 'social:posts-remove',
  'social:tags-set', 'social:queue-set', 'social:plan-commit', 'social:background-set',
  'social:library-refresh', 'social:library-edit', 'social:library-delete', 'social:library-settings-set',
  'social:media-folder-add', 'social:media-folder-update', 'social:media-folder-remove', 'social:media-rights'
]);

module.exports = { POST_CHANNELS, POST_ACTION_CHANNELS };
