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
  SOCIAL_BACKGROUND_SET: 'social:background-set'
});

// Channels that change something (the "Visible features" gate refuses them for a member with the page off).
const POST_ACTION_CHANNELS = Object.freeze([
  'social:posts-create', 'social:posts-update', 'social:posts-cancel', 'social:posts-schedule', 'social:posts-retry', 'social:posts-remove',
  'social:tags-set', 'social:queue-set', 'social:plan-commit', 'social:background-set'
]);

module.exports = { POST_CHANNELS, POST_ACTION_CHANNELS };
