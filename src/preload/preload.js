'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const CHANNELS = Object.freeze({
  SYSTEM_GET_INFO: 'system:get-info',
  SYSTEM_LIST_BROWSERS: 'system:list-browsers',
  BROWSER_LIST_AVAILABLE: 'browser:list-available',
  BROWSER_DOWNLOAD: 'browser:download',
  BROWSER_DOWNLOAD_STATUS: 'browser:download-status',
  BROWSER_DOWNLOAD_PAUSE: 'browser:download-pause',
  BROWSER_DOWNLOAD_RESUME: 'browser:download-resume',
  ANTIDETECT_ENGINE_STATUS: 'browser:antidetect-status',
  ANTIDETECT_ENGINE_DOWNLOAD: 'browser:antidetect-download',
  ANTIDETECT_ENGINE_LIST: 'browser:antidetect-list',
  ANTIDETECT_ENGINE_DOWNLOAD_VERSION: 'browser:antidetect-download-version',
  BROWSER_FIREFOX_STATUS: 'browser:firefox-status',
  BROWSER_FIREFOX_LIST: 'browser:firefox-list',
  BROWSER_FIREFOX_DOWNLOAD: 'browser:firefox-download',
  BROWSER_FIREFOX_DOWNLOAD_STATUS: 'browser:firefox-download-status',
  BROWSER_FIREFOX_DOWNLOAD_PAUSE: 'browser:firefox-download-pause',
  BROWSER_FIREFOX_DOWNLOAD_RESUME: 'browser:firefox-download-resume',

  DASHBOARD_GET_STATS: 'dashboard:get-stats',

  PROXY_LIST: 'proxy:list',
  PROXY_CREATE: 'proxy:create',
  PROXY_UPDATE: 'proxy:update',
  PROXY_DELETE: 'proxy:delete',
  PROXY_BATCH_ADD: 'proxy:batch-add',
  PROXY_CHECK: 'proxy:check',
  PROXY_BULK_DELETE: 'proxy:bulk-delete',
  PROXY_ROTATION_GET: 'proxy:rotation-get',
  PROXY_ROTATION_SET: 'proxy:rotation-set',
  PROXY_SYNC_VENDOR_POOL: 'proxy:sync-vendor-pool',
  PROXY_VENDOR_LOOKUP: 'proxy:vendor-lookup',
  PROXY_PROVIDER_CREDS_GET: 'proxy-provider:creds-get',
  PROXY_PROVIDER_CREDS_SET: 'proxy-provider:creds-set',
  CUSTOM_PROVIDER_LIST: 'custom-provider:list',
  CUSTOM_PROVIDER_TEST: 'custom-provider:test',
  CUSTOM_PROVIDER_SAVE: 'custom-provider:save',
  CUSTOM_PROVIDER_DELETE: 'custom-provider:delete',
  CUSTOM_PROVIDER_EXPORT: 'custom-provider:export',
  CUSTOM_PROVIDER_IMPORT: 'custom-provider:import',
  PROXY_PROVIDER_ACCOUNT: 'proxy:provider-account',
  PROXY_ROTATE_IP: 'proxy:rotate-ip',
  PROFILE_ROTATE_IP: 'profile:rotate-ip',
  PROXY_EXTENSION_COPY_INFO: 'proxy:extension-copy-info',
  PROXY_EXTENSION_COPY: 'proxy:extension-copy',
  PROXY_TEST_ALL: 'proxy:test-all',
  PROXY_CHECK_STREAM: 'proxy:check-stream',
  PROXY_CHECK_STOP: 'proxy:check-stop',
  PROXY_CHECK_PROGRESS: 'proxy:check-progress',
  PROXY_FREE_HARVEST: 'proxy:free-harvest',
  PROXY_FREE_CANCEL: 'proxy:free-cancel',
  PROXY_FREE_PROGRESS: 'proxy:free-progress',
  PROXY_GROUP_LIST: 'proxy-group:list',
  PROXY_GROUP_CREATE: 'proxy-group:create',
  PROXY_GROUP_UPDATE: 'proxy-group:update',
  PROXY_GROUP_DELETE: 'proxy-group:delete',
  PROXY_GROUP_ASSIGN: 'proxy-group:assign',
  PROXY_AUTO_GROUP: 'proxy:auto-group',
  PROXY_HEALTH_HISTORY: 'proxy:health-history',
  PROXY_RECENT_HEALTH: 'proxy:recent-health',
  PROXY_VENDOR_SCOREBOARD: 'proxy:vendor-scoreboard',

  PROFILE_LIST: 'profile:list',
  PROFILE_CREATE: 'profile:create',
  PROFILE_BATCH_GENERATE: 'profile:batch-generate',
  PROFILE_BATCH_GENERATE_CANCEL: 'profile:batch-generate-cancel',
  PROFILE_BATCH_GENERATE_PROGRESS: 'profile:batch-generate-progress',
  PROFILE_UPDATE: 'profile:update',
  PROFILE_DELETE: 'profile:delete',
  PROFILE_LAUNCH: 'profile:launch',
  PROFILE_RESTORE: 'profile:restore',
  PROFILE_PURGE: 'profile:purge',
  PROFILE_LIST_TRASH: 'profile:list-trash',
  PROFILE_BULK_DELETE: 'profile:bulk-delete',
  PROFILE_BULK_RESTORE: 'profile:bulk-restore',
  PROFILE_BULK_PURGE: 'profile:bulk-purge',
  PROFILE_BULK_LAUNCH: 'profile:bulk-launch',
  PROFILE_BULK_CLOSE: 'profile:bulk-close',
  PROFILE_BULK_ASSIGN_PROXY: 'profile:bulk-assign-proxy',
  PROFILE_ACCESS_GRANT: 'profile:access-grant',
  PROFILE_ACCESS_REVOKE: 'profile:access-revoke',
  PROFILE_ACCESS_LIST: 'profile:access-list',
  PROFILE_BULK_LAUNCH_PROGRESS: 'profile:bulk-launch-progress',
  PROFILE_BULK_LAUNCH_CONTROL: 'profile:bulk-launch-control',
  PROFILE_BULK_LAUNCH_STATUS: 'profile:bulk-launch-status',
  PROFILE_ANALYZE_LEAKS: 'profile:analyze-leaks',
  PROFILE_EXPORT_COOKIES: 'profile:export-cookies',
  PROFILE_IMPORT_COOKIES: 'profile:import-cookies',
  PROFILE_IMPORT_COOKIES_BULK: 'profile:import-cookies-bulk',
  PROFILE_STORAGE_INFO: 'profile:storage-info',
  PROFILE_CLONE: 'profile:clone',
  PROFILE_EDITOR_OPTIONS: 'profile:editor-options',
  PROFILE_GENERATE_IDENTITY: 'profile:generate-identity',
  TEMPLATE_LIST: 'template:list',
  TEMPLATE_SAVE: 'template:save',
  TEMPLATE_DELETE: 'template:delete',
  TEMPLATE_CREATE_PROFILE: 'template:create-profile',
  PROFILE_LIVE_LEAK: 'profile:live-leak',
  PROFILE_CAPTCHA_SCORES: 'profile:captcha-scores',
  PROFILE_CAPTCHA_FIX: 'profile:captcha-fix',
  PROFILE_CAPTCHA_FIX_BULK: 'profile:captcha-fix-bulk',
  PROFILE_PRELAUNCH_CHECK: 'profile:prelaunch-check',
  PROFILE_WARM_STATS: 'profile:warm-stats',
  PROFILE_ACTIVITY: 'profile:activity',
  PROFILE_GET_2FA_TOKEN: 'profile:get-2fa-token',
  PROFILE_BULK_SYNCHRONIZE: 'profile:bulk-synchronize',
  PROFILE_EXPORT_ARCHIVE: 'profile:export-archive',
  PROFILE_COOKIE_ROBOT: 'profile:cookie-robot',
  PROFILE_GET_LOCKS: 'profile:get-locks',
  SYSTEM_HUMAN_TYPE: 'system:human-type',
  SETTINGS_GET_SCHEDULER: 'settings:get-proxy-scheduler',
  SETTINGS_SET_SCHEDULER: 'settings:set-proxy-scheduler',
  SETTINGS_GET_GLOBAL: 'settings:get-global',
  SETTINGS_SET_GLOBAL: 'settings:set-global',
  SETTINGS_GET_PROXY_POLICY: 'settings:get-proxy-policy',
  SETTINGS_SET_PROXY_POLICY: 'settings:set-proxy-policy',
  MONETIZATION_GET_LINKS: 'monetization:get-links',
  MONETIZATION_SET_LINKS: 'monetization:set-links',
  EXTENSIONS_LIST: 'extensions:list',
  EXTENSIONS_INSTALL_FROM_ID: 'extensions:install-from-id',
  EXTENSIONS_DELETE: 'extensions:delete',
  EXTENSIONS_TOGGLE_GLOBAL: 'extensions:toggle-global',

  PERSONA_IMPORT_BATCH: 'personas:import-batch',
  PERSONA_CREATE_MANUAL: 'personas:create-manual',
  PERSONA_GET_ALL: 'personas:get-all',
  PERSONA_GET_AVAILABLE_FOR_URL: 'personas:get-available-for-url',
  PERSONA_MARK_USED: 'personas:mark-used',
  PERSONA_CLEAR_USED: 'personas:clear-used',
  PERSONA_DELETE: 'personas:delete',
  PERSONA_UPDATE: 'personas:update',
  PERSONA_PREVIEW_FILE: 'personas:preview-file',

  EMAIL_GET_CONFIG: 'email:get-config',
  EMAIL_SET_CONFIG: 'email:set-config',
  EMAIL_TEST: 'email:test',
  MEMBER_LIST: 'member:list',
  MEMBER_CREATE: 'member:create',
  MEMBER_UPDATE: 'member:update',
  MEMBER_DELETE: 'member:delete',
  MEMBER_SET_PIN: 'member:set-pin',
  MEMBER_CURRENT: 'member:current',
  MEMBER_SWITCH: 'member:switch',
  MEMBER_SUPER_LOGIN: 'member:super-login',
  MEMBER_SUPER_STATUS: 'member:super-status',
  MEMBER_SUPER_SETUP: 'member:super-setup',
  MEMBER_ACCEPT_INVITE: 'member:accept-invite',
  MEMBER_LOGIN: 'member:login',
  MEMBER_LOGOUT: 'member:logout',
  MEMBER_UPDATE_SELF: 'member:update-self',
  MEMBER_REQUEST_CHANGE: 'member:request-change',
  MEMBER_COMMIT_CHANGE: 'member:commit-change',
  MEMBER_UPDATE_PERMISSIONS: 'member:update-permissions',
  MEMBER_SET_INSTRUCTIONS: 'member:set-instructions',
  MEMBER_SET_STATUS: 'member:set-status',

  LICENSE_GET: 'license:get',
  LICENSE_REDEEM: 'license:redeem',
  LICENSE_GRANT: 'license:grant',
  LICENSE_EXTEND: 'license:extend',
  LICENSE_RESET: 'license:reset',
  LICENSE_TRIAL_START: 'license:trial-start',
  LICENSE_BACKEND_INFO: 'license:backend-info',
  LICENSE_EDIT: 'license:edit',
  LICENSE_TERMINATE: 'license:terminate',
  LICENSE_LIST_OWNERS: 'license:list-owners',
  // Free forever plan (1.0.27)
  LICENSE_CHOOSE_FREE: 'license:choose-free',
  PLAN_USAGE: 'plan:usage',
  PLAN_ACK_FREE_WELCOME: 'plan:ack-free-welcome',
  PLAN_SET_OPENABLE: 'plan:set-openable',
  PLAN_LIMIT_HIT: 'plan:limit-hit', // main -> renderer push
  // Social Publisher add-on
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
  SOCIAL_ADDON_MOVE: 'social:addon-move',
  SOCIAL_PEOPLE_LIST: 'social:people-list',
  SOCIAL_PERSON_RENAME: 'social:person-rename',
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
  SOCIAL_MEDIA_RIGHTS: 'social:media-rights',
  PARTNER_DEALS_LIST: 'partner-deals:list',
  PARTNER_DEALS_OPEN: 'partner-deals:open',
  PAYMENT_CONFIG_GET: 'payment:config-get',
  PAYMENT_CONFIG_SET: 'payment:config-set',
  PAYMENT_CONFIG_VALIDATE: 'payment:config-validate',
  PAYMENT_CHECKOUT_START: 'payment:checkout-start',
  PAYMENT_CHECKOUT_POLL: 'payment:checkout-poll',
  PAYMENT_LIST_METHODS: 'payment:list-methods',
  PAYMENT_SUBMIT_MANUAL: 'payment:submit-manual',
  PAYMENT_MANUAL_LIST: 'payment:manual-list',
  PAYMENT_MANUAL_RESOLVE: 'payment:manual-resolve',
  BILLING_GET_PLANS: 'billing:get-plans',
  BILLING_GET_OFFERS: 'billing:get-offers',
  TOOLS_PROFILE_TEST: 'tools:profile-test',
  TOOLS_OPEN_IN_PROFILE: 'tools:open-in-profile',
  TOOLS_APPLY_PROFILE_LOCALE: 'tools:apply-profile-locale',
  BILLING_PLANS_ADMIN: 'billing:plans-admin',
  BILLING_PLAN_SAVE: 'billing:plan-save',
  BILLING_PLAN_DELETE: 'billing:plan-delete',
  BILLING_ASSIGN: 'billing:assign',
  BILLING_SUBSCRIBERS: 'billing:subscribers',
  STORE_STATUS: 'store:status',
  STORE_PURCHASE: 'store:purchase',
  STORE_RESTORE: 'store:restore',
  STORE_RATING_STATUS: 'store:rating-status',
  STORE_RATING_CHOOSE: 'store:rating-choose',
  STORE_RATING_RATE: 'store:rating-rate',
  INVOICE_LIST: 'invoice:list',
  INVOICE_CREATE: 'invoice:create',
  INVOICE_UPDATE: 'invoice:update',
  INVOICE_DELETE: 'invoice:delete',
  IP_PROVIDERS_GET_ALL: 'ip-providers:get-all',
  IP_PROVIDERS_UPDATE_CREDENTIALS: 'ip-providers:update-credentials',
  IP_PROVIDERS_TOGGLE_STATUS: 'ip-providers:toggle-status',
  TEAM_ACTIVITY: 'team:activity',
  CLOUD_PHONES_CALL: 'cloud-phones:call',
  TEAM_CALL: 'team:call',
  TEAM_EVENT: 'team:event',
  TEAM_REASSIGN_PROFILES: 'team:reassign-profiles',
  TEAM_SEAT_USAGE: 'team:seat-usage',
  TEAM_EXPORT_ACTIVITY: 'team:export-activity',
  TEAM_PERMISSION_CATALOG: 'team:permission-catalog',
  SYNC_STATUS: 'sync:status',
  SYNC_CONFIGURE: 'sync:configure',
  SYNC_RUN: 'sync:run',
  DB_ENCRYPTION_STATUS: 'db:encryption-status',
  DB_UNLOCK: 'db:unlock',
  DB_ENABLE_ENCRYPTION: 'db:enable-encryption',
  DB_DISABLE_ENCRYPTION: 'db:disable-encryption',
  WORKSPACE_BACKUP: 'workspace:backup',
  WORKSPACE_RESTORE: 'workspace:restore',
  VAULT_STATUS: 'vault:status',
  VAULT_SET_PASSWORD: 'vault:set-password',
  VAULT_UNLOCK: 'vault:unlock',
  VAULT_LOCK: 'vault:lock',
  VAULT_DISABLE: 'vault:disable',
  VAULT_SET_AUTOLOCK: 'vault:set-autolock',
  AUTH_REMEMBER_STATUS: 'auth:remember-status',
  AUTH_FORGET: 'auth:forget',
  ACCOUNT_GET: 'account:get',
  ACCOUNT_SAVE: 'account:save',
  ACCOUNT_SEND_OTP: 'account:send-otp',
  ACCOUNT_VERIFY_OTP: 'account:verify-otp',
  ACCOUNT_REGISTER: 'account:register',
  ACCOUNT_SIGNUP_STATUS: 'account:signup-status',
  ACCOUNT_REFERRAL: 'account:referral',
  ACCOUNT_CONFIRM_START: 'account:confirm-start',
  ACCOUNT_CONFIRM_CHECK: 'account:confirm-check',
  ACCOUNT_CONFIRM_LATER: 'account:confirm-later',
  SIGNIN_INFO: 'signin:info',
  SIGNIN_START: 'signin:start',
  SIGNIN_CANCEL: 'signin:cancel',
  SIGNIN_EMAIL_START: 'signin:email-start',
  SIGNIN_EMAIL_VERIFY: 'signin:email-verify',
  SIGNIN_ACCOUNT: 'signin:account',
  SIGNIN_SIGN_OUT: 'signin:sign-out',
  SIGNIN_USE_CASE: 'signin:use-case',
  SIGNIN_LICENCE_STATE: 'signin:licence-state',
  SIGNIN_MOVE_LICENCE: 'signin:move-licence',

  GROUP_LIST: 'group:list',
  GROUP_CREATE: 'group:create',
  GROUP_UPDATE: 'group:update',
  GROUP_DELETE: 'group:delete',
  GROUP_ASSIGN: 'group:assign',
  TAG_LIST: 'tag:list',
  TAG_SUMMARY: 'tag:summary',
  TAG_RENAME: 'tag:rename',
  TAG_RECOLOR: 'tag:recolor',
  TAG_DELETE: 'tag:delete',
  PROFILE_TAG_ASSIGN: 'profile:tag-assign',
  PROFILE_BULK_RENAME: 'profile:bulk-rename',
  PROFILE_RENAME: 'profile:rename',
  PROFILE_SET_WINDOW_MODE: 'profile:set-window-mode',
  SWITCHER_LIST: 'switcher:list',
  SWITCHER_FOCUS: 'switcher:focus',
  SWITCHER_ARRANGE: 'switcher:arrange',
  SWITCHER_TOGGLE: 'switcher:toggle',
  SWITCHER_HIDE: 'switcher:hide',
  SWITCHER_STATE: 'switcher:state',
  SWITCHER_CONFIGURE: 'switcher:configure',
  SWITCHER_SHOWN: 'switcher:shown',

  SESSION_LIST: 'session:list',
  SESSION_CLOSE: 'session:close',
  SESSION_RESTORE_GET: 'session:restore-get',
  SESSION_RESTORE_RUN: 'session:restore-run',
  SESSION_RESOURCE_USAGE: 'session:resource-usage',
  SESSION_CRASH: 'session:crash',
  SESSION_BLOCKED: 'session:blocked',
  MEMORY_PRESSURE: 'system:memory-pressure',

  BATCH_PREVIEW_PROFILES_DIALOG: 'batch:preview-profiles-dialog',
  BATCH_PREVIEW_PROFILES_TEXT: 'batch:preview-profiles-text',
  BATCH_COMMIT_PROFILE_IMPORT: 'batch:commit-profile-import',
  BATCH_IMPORT_PROGRESS: 'batch:import-progress',
  BATCH_EXPORT_PROFILES: 'batch:export-profiles',
  BATCH_EXPORT_PROFILES_FILE: 'batch:export-profiles-file',

  MIGRATION_START_TRANSFER: 'migration:start-transfer',
  MIGRATION_PROGRESS: 'migration:progress',

  AUTOMATION_GET_MACROS: 'automation:get-macros',
  AUTOMATION_SAVE_MACRO: 'automation:save-macro',
  AUTOMATION_DELETE_MACRO: 'automation:delete-macro',
  AUTOMATION_START_WARMER: 'automation:start-warmer',
  AUTOMATION_STOP_WARMER: 'automation:stop-warmer',
  AUTOMATION_LIST_WARMERS: 'automation:list-warmers',
  AUTOMATION_GET_HISTORY: 'automation:get-history',
  AUTOMATION_WARMER_PROGRESS: 'automation:warmer-progress',
  AUTOMATION_RUN_MACRO: 'automation:run-macro',
  AUTOMATION_MACRO_PROGRESS: 'automation:macro-progress',
  AUTOMATION_CONTROL_MACRO: 'automation:control-macro',
  AUTOMATION_START_RECORDING: 'automation:start-recording',
  AUTOMATION_STOP_RECORDING: 'automation:stop-recording',
  AUTOMATION_GET_SCHEDULE: 'automation:get-schedule',
  AUTOMATION_SET_SCHEDULE: 'automation:set-schedule',
  AUTOMATION_RUN_PARALLEL: 'automation:run-parallel',
  AUTOMATION_PARALLEL_STATUS: 'automation:parallel-status',
  AUTOMATION_RUN_PROGRESS: 'automation:run-progress',
  AUTOMATION_PICK_DATA_FILE: 'automation:pick-data-file',
  AUTOMATION_WARM_AUTOPILOT_GET: 'automation:warm-autopilot-get',
  AUTOMATION_WARM_AUTOPILOT_SET: 'automation:warm-autopilot-set',

  API_TOKEN_LIST: 'api:token-list',
  API_TOKEN_CREATE: 'api:token-create',
  API_TOKEN_REVOKE: 'api:token-revoke',
  API_SERVER_STATUS: 'api:server-status',
  API_SERVER_SET_ENABLED: 'api:server-set-enabled',

  UPDATER_EVENT: 'updater:event',
  UPDATER_GET_STATE: 'updater:get-state',
  UPDATER_INSTALL: 'updater:install',
  UPDATER_CHECK: 'updater:check',
  UPDATER_NOTICE_LATER: 'updater:notice-later',
  UPDATER_NOTICE_DOWNLOAD: 'updater:notice-download',
  UPDATER_VERSION_INFO: 'updater:version-info',
  UPDATER_CHECK_RELEASE: 'updater:check-release',
  UPDATER_OPEN_LINK: 'updater:open-link',
  UPDATER_PLAY_QR: 'updater:play-qr',
  APP_ELEVATION: 'app:elevation',
});

// SoftGlaze AI (spec §10). A separate map, not part of CHANNELS: main registers these from
// src/main/ai/ipc.js, and test/ipcParity.test.js compares CHANNELS with ipcHandlers.js only.
const AI_CHANNELS = Object.freeze({
  STATUS: 'ai:status',
  SET_ENABLED: 'ai:set-enabled',
  SETTINGS_GET: 'ai:settings-get',
  SETTINGS_SET: 'ai:settings-set',
  TOKENS_LIST: 'ai:tokens-list',
  TOKENS_CREATE: 'ai:tokens-create',
  TOKENS_REVOKE: 'ai:tokens-revoke',
  APPROVALS_LIST: 'ai:approvals-list',
  APPROVALS_RESPOND: 'ai:approvals-respond',
  APPROVAL_REQUESTED: 'ai:approval-requested',
  // Additive events from the engine: an approval was answered/expired/cancelled elsewhere (for
  // example Stop all AI from the tray), and the server status changed.
  APPROVALS_CHANGED: 'ai:approvals-changed',
  STATUS_CHANGED: 'ai:status-changed',
  STOP_ALL: 'ai:stop-all',
  AUDIT_LIST: 'ai:audit-list',
  MEMORY_GET: 'ai:memory-get',
  MEMORY_SET: 'ai:memory-set',
  MEMORY_RESET: 'ai:memory-reset',
  PROMPTS_LIST: 'ai:prompts-list',
  SNIPPETS: 'ai:snippets',
  BRIDGE_INFO: 'ai:bridge-info',
  // Additive (engine PR #38): the operate tools an Owner may pre-approve on an Automation token.
  PREAPPROVABLE_TOOLS: 'ai:preapprovable-tools',
  // Owner only: the "Use a profile with Playwright MCP or Chrome DevTools MCP" card on the Connect
  // tab (running profiles, then one profile's DevTools address on Show), and the event that clears
  // a shown address when its profile stops.
  DEVTOOLS_SESSIONS: 'ai:devtools-sessions',
  DEVTOOLS_ENDPOINT: 'ai:devtools-endpoint',
  // One-click connect (Owner and Admin): config files of AI apps on this PC, written by main.
  CLIENTS_STATUS: 'ai:clients-status',
  CLIENT_PREVIEW: 'ai:client-preview',
  CLIENT_CONNECT: 'ai:client-connect',
  CLIENT_DISCONNECT: 'ai:client-disconnect',
  MCPB_SAVE: 'ai:mcpb-save',
  DEVTOOLS_SESSION_ENDED: 'ai:devtools-session-ended'
});

// SoftGlaze phone companion (Settings > Phones). Like AI_CHANNELS, a separate map: main registers
// these from src/main/mobile/ipc.js (MOBILE_CHANNELS there must match).
const MOBILE_CHANNELS = Object.freeze({
  STATUS: 'mobile:status',
  SET_ENABLED: 'mobile:set-enabled',
  SET_SETTINGS: 'mobile:set-settings',
  PAIR_START: 'mobile:pair-start',
  PAIR_CANCEL: 'mobile:pair-cancel',
  PAIR_CONFIRM: 'mobile:pair-confirm',
  PAIR_REJECT: 'mobile:pair-reject',
  DEVICE_RENAME: 'mobile:device-rename',
  DEVICE_UPDATE: 'mobile:device-update',
  DEVICE_REVOKE: 'mobile:device-revoke',
  RESET_KEYS: 'mobile:reset-keys',
  SYNC_SET_PROFILE: 'mobile:sync-set-profile',
  SYNC_SET_PROXY_PASSWORD: 'mobile:sync-set-proxy-password',
  SYNC_NOW: 'mobile:sync-now',
  SYNC_REMOVE_ALL: 'mobile:sync-remove-all',
  MEMBERS: 'mobile:members',
  CHANGED: 'mobile:changed'
});

// Cloud sync (Settings > Cloud sync). Must match CLOUD_SYNC_CHANNELS in src/main/workspaceSync/ipc.js.
const CLOUD_SYNC_CHANNELS = Object.freeze({
  STATUS: 'cloudsync:status',
  TURN_ON_START: 'cloudsync:turn-on-start',
  TURN_ON_CONFIRM: 'cloudsync:turn-on-confirm',
  TURN_ON_CANCEL: 'cloudsync:turn-on-cancel',
  RECOVER: 'cloudsync:recover',
  SYNC_NOW: 'cloudsync:sync-now',
  ENROL_START: 'cloudsync:enrol-start',
  ENROL_POLL: 'cloudsync:enrol-poll',
  ENROL_APPROVE: 'cloudsync:enrol-approve',
  ENROL_DENY: 'cloudsync:enrol-deny',
  ENROL_CANCEL: 'cloudsync:enrol-cancel',
  DEVICES: 'cloudsync:devices',
  DEVICE_REVOKE: 'cloudsync:device-revoke',
  REISSUE_KIT: 'cloudsync:reissue-kit',
  TURN_OFF: 'cloudsync:turn-off',
  CHANGED: 'cloudsync:changed'
});

const ALLOWED_CHANNELS = new Set([...Object.values(CHANNELS), ...Object.values(AI_CHANNELS)]);
for (const channel of Object.values(CLOUD_SYNC_CHANNELS)) ALLOWED_CHANNELS.add(channel);
for (const channel of Object.values(MOBILE_CHANNELS)) ALLOWED_CHANNELS.add(channel);

// One-way message, not an invoke(): main re-focuses the window after a native
// alert()/confirm()/prompt() closes. Must match REFOCUS_CHANNEL in src/main/dialogFocus.js.
const DIALOG_REFOCUS_CHANNEL = 'window:refocus-after-dialog';
// Same value as i18nMain.LANGUAGE_CHANNEL (the preload is sandboxed, so no require of main code).
const LANGUAGE_CHANNEL = 'i18n:language';

async function invoke(channel, payload = undefined) {
  if (!ALLOWED_CHANNELS.has(channel)) throw new Error(`Blocked IPC channel: ${channel}`);

  const response = await ipcRenderer.invoke(channel, payload);
  if (!response || response.ok !== true) {
    const message = response?.error?.message || 'IPC request failed.';
    const error = new Error(message);
    error.code = response?.error?.code || 'IPC_ERROR';
    if (typeof response?.error?.platform === 'string') error.platform = response.error.platform;
    throw error;
  }
  return response.data;
}

// A build without the AI engine has no ai:* handlers, and Electron rejects with "No handler
// registered". The renderer turns AI_UNAVAILABLE into "not available in this build", not an error.
async function invokeAi(channel, payload = undefined) {
  try {
    return await invoke(channel, payload);
  } catch (e) {
    if (/No handler registered/i.test(String(e && e.message))) {
      const err = new Error('SoftGlaze AI is not available in this build.');
      err.code = 'AI_UNAVAILABLE';
      throw err;
    }
    throw e;
  }
}

const api = Object.freeze({
  // Host OS, so the profile editor can warn about cross-OS profiles: host fonts, canvas and TLS
  // betray a string-only OS spoof. Must stay inside this literal: api is frozen in strict mode, so a
  // later assignment throws and kills the preload before exposeInMainWorld runs.
  hostOs: { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[process.platform] || 'Windows',

  ui: Object.freeze({
    refocusAfterDialog: () => ipcRenderer.send(DIALOG_REFOCUS_CHANNEL),
    // The app language, so native menus and file dialogs match it.
    setLanguage: (code) => ipcRenderer.send(LANGUAGE_CHANNEL, String(code || ''))
  }),

  system: Object.freeze({
    getInfo: () => invoke(CHANNELS.SYSTEM_GET_INFO),
    listBrowsers: () => invoke(CHANNELS.SYSTEM_LIST_BROWSERS),
    humanType: (payload) => invoke(CHANNELS.SYSTEM_HUMAN_TYPE, payload),
    elevation: () => invoke(CHANNELS.APP_ELEVATION)
  }),
  browsers: Object.freeze({
    listAvailable: () => invoke(CHANNELS.BROWSER_LIST_AVAILABLE),
    download: (version) => invoke(CHANNELS.BROWSER_DOWNLOAD, { version }),
    downloadStatus: () => invoke(CHANNELS.BROWSER_DOWNLOAD_STATUS),
    pauseDownload: (version) => invoke(CHANNELS.BROWSER_DOWNLOAD_PAUSE, { version }),
    resumeDownload: (version) => invoke(CHANNELS.BROWSER_DOWNLOAD_RESUME, { version }),
    antidetectEngineStatus: () => invoke(CHANNELS.ANTIDETECT_ENGINE_STATUS),
    antidetectEngineDownload: () => invoke(CHANNELS.ANTIDETECT_ENGINE_DOWNLOAD),
    antidetectEngineList: () => invoke(CHANNELS.ANTIDETECT_ENGINE_LIST),
    antidetectEngineDownloadVersion: (version) => invoke(CHANNELS.ANTIDETECT_ENGINE_DOWNLOAD_VERSION, { version }),
    firefoxStatus: () => invoke(CHANNELS.BROWSER_FIREFOX_STATUS),
    firefoxList: () => invoke(CHANNELS.BROWSER_FIREFOX_LIST),
    firefoxDownload: (version) => invoke(CHANNELS.BROWSER_FIREFOX_DOWNLOAD, { version }),
    firefoxDownloadStatus: () => invoke(CHANNELS.BROWSER_FIREFOX_DOWNLOAD_STATUS),
    firefoxPauseDownload: (version) => invoke(CHANNELS.BROWSER_FIREFOX_DOWNLOAD_PAUSE, { version }),
    firefoxResumeDownload: (version) => invoke(CHANNELS.BROWSER_FIREFOX_DOWNLOAD_RESUME, { version })
  }),
  dashboard: Object.freeze({
    getStats: () => invoke(CHANNELS.DASHBOARD_GET_STATS)
  }),
  proxies: Object.freeze({
    list: (params = {}) => invoke(CHANNELS.PROXY_LIST, params),
    create: (payload) => invoke(CHANNELS.PROXY_CREATE, payload),
    update: (payload) => invoke(CHANNELS.PROXY_UPDATE, payload),
    delete: (id) => invoke(CHANNELS.PROXY_DELETE, { id }),
    // { raw, type, namePrefix, provider } (text lines) or { items: [{ type, host, port, username, password }] } (Tools page).
    batchAdd: (payload) => invoke(CHANNELS.PROXY_BATCH_ADD, payload),
    check: (payload) => invoke(CHANNELS.PROXY_CHECK, payload),
    bulkDelete: (ids) => invoke(CHANNELS.PROXY_BULK_DELETE, { ids }),
    getRotation: (profileId) => invoke(CHANNELS.PROXY_ROTATION_GET, { id: profileId }),
    setRotation: (payload) => invoke(CHANNELS.PROXY_ROTATION_SET, payload),
    syncVendorPool: (payload) => invoke(CHANNELS.PROXY_SYNC_VENDOR_POOL, payload),
    vendorLookup: (payload) => invoke(CHANNELS.PROXY_VENDOR_LOOKUP, payload),
    getProviderCreds: (provider) => invoke(CHANNELS.PROXY_PROVIDER_CREDS_GET, { provider }),
    saveProviderCreds: (payload) => invoke(CHANNELS.PROXY_PROVIDER_CREDS_SET, payload),
    // Custom providers (the user's own, no built-in connector). Settings only: a secret is never returned.
    listCustomProviders: () => invoke(CHANNELS.CUSTOM_PROVIDER_LIST),
    testCustomProvider: (payload) => invoke(CHANNELS.CUSTOM_PROVIDER_TEST, payload),
    saveCustomProvider: (payload) => invoke(CHANNELS.CUSTOM_PROVIDER_SAVE, payload),
    deleteCustomProvider: (id) => invoke(CHANNELS.CUSTOM_PROVIDER_DELETE, { id }),
    exportCustomProvider: (id) => invoke(CHANNELS.CUSTOM_PROVIDER_EXPORT, { id }),
    importCustomProvider: (text) => invoke(CHANNELS.CUSTOM_PROVIDER_IMPORT, { text }),
    // { provider, cachedOnly } -> { supported, dashboardUrl, account }; never returns a secret.
    providerAccount: (payload) => invoke(CHANNELS.PROXY_PROVIDER_ACCOUNT, payload),
    rotateIp: (payload) => invoke(CHANNELS.PROXY_ROTATE_IP, payload),
    // "Copy for SoftGlaze Proxy": counts only; the copy itself happens in main, which returns no secrets.
    extensionCopyInfo: (ids) => invoke(CHANNELS.PROXY_EXTENSION_COPY_INFO, { ids }),
    copyForExtension: (ids, includeCredentials) => invoke(CHANNELS.PROXY_EXTENSION_COPY, { ids, includeCredentials: includeCredentials === true }),
    testAll: () => invoke(CHANNELS.PROXY_TEST_ALL),
    checkStream: (payload) => invoke(CHANNELS.PROXY_CHECK_STREAM, payload),
    stopCheck: (payload) => invoke(CHANNELS.PROXY_CHECK_STOP, payload),
    // Free public proxies: search + test + add (long-running; progress on the stream).
    freeHarvest: (payload) => invoke(CHANNELS.PROXY_FREE_HARVEST, payload),
    freeCancel: () => invoke(CHANNELS.PROXY_FREE_CANCEL),
    onFreeProgress: (callback) => {
      const listener = (_event, data) => { try { callback(data); } catch (e) { /* ignore */ } };
      ipcRenderer.on(CHANNELS.PROXY_FREE_PROGRESS, listener);
      return () => ipcRenderer.removeListener(CHANNELS.PROXY_FREE_PROGRESS, listener);
    },
    onCheckProgress: (callback) => {
      const listener = (_event, data) => { try { callback(data); } catch (e) { /* ignore */ } };
      ipcRenderer.on(CHANNELS.PROXY_CHECK_PROGRESS, listener);
      return () => ipcRenderer.removeListener(CHANNELS.PROXY_CHECK_PROGRESS, listener);
    },
    autoGroup: (level) => invoke(CHANNELS.PROXY_AUTO_GROUP, { level }),
    healthHistory: (id) => invoke(CHANNELS.PROXY_HEALTH_HISTORY, { id }),
    recentHealth: (opts) => invoke(CHANNELS.PROXY_RECENT_HEALTH, opts || {}),
    vendorScoreboard: () => invoke(CHANNELS.PROXY_VENDOR_SCOREBOARD)
  }),
  proxyGroups: Object.freeze({
    list: () => invoke(CHANNELS.PROXY_GROUP_LIST),
    create: (payload) => invoke(CHANNELS.PROXY_GROUP_CREATE, payload),
    update: (payload) => invoke(CHANNELS.PROXY_GROUP_UPDATE, payload),
    delete: (id) => invoke(CHANNELS.PROXY_GROUP_DELETE, { id }),
    assign: (ids, groupId) => invoke(CHANNELS.PROXY_GROUP_ASSIGN, { ids, groupId })
  }),
  profiles: Object.freeze({
    list: (params = {}) => invoke(CHANNELS.PROFILE_LIST, params),
    create: (payload) => invoke(CHANNELS.PROFILE_CREATE, payload),
    batchGenerate: (payload) => invoke(CHANNELS.PROFILE_BATCH_GENERATE, payload),
    // Quick generate: stop a run by the runId passed to batchGenerate (profiles already made are kept).
    cancelBatchGenerate: (runId) => invoke(CHANNELS.PROFILE_BATCH_GENERATE_CANCEL, { runId }),
    // Progress frames { runId, phase: 'check' | 'create' | 'done', ... } while batchGenerate runs.
    onBatchGenerateProgress: (callback) => {
      const listener = (_event, data) => { try { callback(data); } catch (e) { /* ignore */ } };
      ipcRenderer.on(CHANNELS.PROFILE_BATCH_GENERATE_PROGRESS, listener);
      return () => ipcRenderer.removeListener(CHANNELS.PROFILE_BATCH_GENERATE_PROGRESS, listener);
    },
    update: (payload) => invoke(CHANNELS.PROFILE_UPDATE, payload),
    delete: (id, options = {}) => invoke(CHANNELS.PROFILE_DELETE, { id, removeLocalData: Boolean(options.removeLocalData) }),
    launch: (id, options = {}) => invoke(CHANNELS.PROFILE_LAUNCH, { id, startUrl: options.startUrl || 'about:blank' }),
    // A new IP on the profile's own proxy; main fires the stored link by id.
    rotateIp: (id) => invoke(CHANNELS.PROFILE_ROTATE_IP, { id }),
    restore: (id) => invoke(CHANNELS.PROFILE_RESTORE, { id }),
    purge: (id) => invoke(CHANNELS.PROFILE_PURGE, { id }),
    listTrash: () => invoke(CHANNELS.PROFILE_LIST_TRASH),
    bulkDelete: (ids) => invoke(CHANNELS.PROFILE_BULK_DELETE, { ids }),
    bulkRestore: (ids) => invoke(CHANNELS.PROFILE_BULK_RESTORE, { ids }),
    bulkPurge: (ids) => invoke(CHANNELS.PROFILE_BULK_PURGE, { ids }),
    bulkLaunch: (ids, opts) => invoke(CHANNELS.PROFILE_BULK_LAUNCH, { ids, ...(opts && typeof opts === 'object' ? opts : {}) }),
    bulkLaunchControl: (action) => invoke(CHANNELS.PROFILE_BULK_LAUNCH_CONTROL, { action }),
    // Re-attaches to a bulk queue still running in main after the page remounts; progress is
    // broadcast-only, so without this the page cannot rebuild state or show the queue controls.
    bulkLaunchStatus: () => invoke(CHANNELS.PROFILE_BULK_LAUNCH_STATUS),
    bulkAssignProxy: (payload) => invoke(CHANNELS.PROFILE_BULK_ASSIGN_PROXY, payload),
    tagAssign: (ids, tag, mode) => invoke(CHANNELS.PROFILE_TAG_ASSIGN, { ids, tag, mode }),
    bulkRename: (payload) => invoke(CHANNELS.PROFILE_BULK_RENAME, payload),
    rename: (id, title) => invoke(CHANNELS.PROFILE_RENAME, { id, title }),
    setWindowMode: (ids, mode) => invoke(CHANNELS.PROFILE_SET_WINDOW_MODE, { ids, mode }),
    bulkClose: (ids) => invoke(CHANNELS.PROFILE_BULK_CLOSE, { ids }),
    grantAccess: (payload) => invoke(CHANNELS.PROFILE_ACCESS_GRANT, payload),
    revokeAccess: (payload) => invoke(CHANNELS.PROFILE_ACCESS_REVOKE, payload),
    listAccess: (profileId) => invoke(CHANNELS.PROFILE_ACCESS_LIST, { profileId }),
    onBulkLaunchProgress: (callback) => {
      const listener = (_event, data) => { try { callback(data); } catch (e) { /* ignore */ } };
      ipcRenderer.on(CHANNELS.PROFILE_BULK_LAUNCH_PROGRESS, listener);
      return () => ipcRenderer.removeListener(CHANNELS.PROFILE_BULK_LAUNCH_PROGRESS, listener);
    },
    analyzeLeaks: (id) => invoke(CHANNELS.PROFILE_ANALYZE_LEAKS, { id }),
    exportCookies: (id, format) => invoke(CHANNELS.PROFILE_EXPORT_COOKIES, { id, format }),
    importCookies: (id, data, format) => invoke(CHANNELS.PROFILE_IMPORT_COOKIES, { id, data, format }),
    importCookiesToRunning: (data, format) => invoke(CHANNELS.PROFILE_IMPORT_COOKIES_BULK, { data, format }),
    storageInfo: (id) => invoke(CHANNELS.PROFILE_STORAGE_INFO, { id }),
    clone: (id, options = {}) => invoke(CHANNELS.PROFILE_CLONE, { id, reroll: Boolean(options.reroll) }),
    editorOptions: () => invoke(CHANNELS.PROFILE_EDITOR_OPTIONS),
    generateIdentity: (os, excludeId = null) => invoke(CHANNELS.PROFILE_GENERATE_IDENTITY, { os, excludeId }),
    liveLeak: (id) => invoke(CHANNELS.PROFILE_LIVE_LEAK, { id }),
    captchaScores: (ids) => invoke(CHANNELS.PROFILE_CAPTCHA_SCORES, { ids }),
    captchaFix: (id, action) => invoke(CHANNELS.PROFILE_CAPTCHA_FIX, { id, action }),
    captchaFixBulk: (ids) => invoke(CHANNELS.PROFILE_CAPTCHA_FIX_BULK, { ids }),
    prelaunchCheck: (ids) => invoke(CHANNELS.PROFILE_PRELAUNCH_CHECK, { ids }),
    warmStats: (ids) => invoke(CHANNELS.PROFILE_WARM_STATS, { ids }),
    activity: (id) => invoke(CHANNELS.PROFILE_ACTIVITY, { id }),
    get2faToken: (id) => invoke(CHANNELS.PROFILE_GET_2FA_TOKEN, { id }),
    bulkSynchronize: (ids) => invoke(CHANNELS.PROFILE_BULK_SYNCHRONIZE, { ids }),
    exportArchive: (payload) => invoke(CHANNELS.PROFILE_EXPORT_ARCHIVE, payload),
    cookieRobot: (payload) => invoke(CHANNELS.PROFILE_COOKIE_ROBOT, payload),
    getLocks: () => invoke(CHANNELS.PROFILE_GET_LOCKS)
  }),
  templates: Object.freeze({
    list: () => invoke(CHANNELS.TEMPLATE_LIST),
    save: (id, name) => invoke(CHANNELS.TEMPLATE_SAVE, { id, name }),
    delete: (id) => invoke(CHANNELS.TEMPLATE_DELETE, { id }),
    createProfile: (templateId, title) => invoke(CHANNELS.TEMPLATE_CREATE_PROFILE, { templateId, title })
  }),
  settings: Object.freeze({
    getProxyScheduler: () => invoke(CHANNELS.SETTINGS_GET_SCHEDULER),
    setProxyScheduler: (config) => invoke(CHANNELS.SETTINGS_SET_SCHEDULER, config),
    getGlobal: () => invoke(CHANNELS.SETTINGS_GET_GLOBAL),
    setGlobal: (patch) => invoke(CHANNELS.SETTINGS_SET_GLOBAL, patch),
    getProxyPolicy: () => invoke(CHANNELS.SETTINGS_GET_PROXY_POLICY),
    setProxyPolicy: (payload) => invoke(CHANNELS.SETTINGS_SET_PROXY_POLICY, payload),
    getEmail: () => invoke(CHANNELS.EMAIL_GET_CONFIG),
    setEmail: (config) => invoke(CHANNELS.EMAIL_SET_CONFIG, config),
    testEmail: (email) => invoke(CHANNELS.EMAIL_TEST, { email })
  }),
  groups: Object.freeze({
    list: () => invoke(CHANNELS.GROUP_LIST),
    create: (payload) => invoke(CHANNELS.GROUP_CREATE, payload),
    update: (payload) => invoke(CHANNELS.GROUP_UPDATE, payload),
    delete: (id) => invoke(CHANNELS.GROUP_DELETE, { id }),
    assign: (ids, groupId, newGroupName) => invoke(CHANNELS.GROUP_ASSIGN, { ids, groupId, newGroupName })
  }),
  switcher: Object.freeze({
    list: () => invoke(CHANNELS.SWITCHER_LIST),
    focus: (id) => invoke(CHANNELS.SWITCHER_FOCUS, { id }),
    arrange: (mode, ids) => invoke(CHANNELS.SWITCHER_ARRANGE, { mode, ids }),
    toggle: () => invoke(CHANNELS.SWITCHER_TOGGLE),
    hide: () => invoke(CHANNELS.SWITCHER_HIDE),
    state: () => invoke(CHANNELS.SWITCHER_STATE),
    configure: (settings) => invoke(CHANNELS.SWITCHER_CONFIGURE, settings),
    // Fires each time the switcher window is shown (refresh the list, focus the search box).
    onShown: (callback) => {
      const listener = () => { try { callback(); } catch (e) { /* ignore */ } };
      ipcRenderer.on(CHANNELS.SWITCHER_SHOWN, listener);
      return () => ipcRenderer.removeListener(CHANNELS.SWITCHER_SHOWN, listener);
    }
  }),
  tags: Object.freeze({
    list: () => invoke(CHANNELS.TAG_LIST),
    summary: () => invoke(CHANNELS.TAG_SUMMARY),
    rename: (from, to) => invoke(CHANNELS.TAG_RENAME, { from, to }),
    recolor: (name, color) => invoke(CHANNELS.TAG_RECOLOR, { name, color }),
    remove: (name) => invoke(CHANNELS.TAG_DELETE, { name })
  }),
  sessions: Object.freeze({
    list: () => invoke(CHANNELS.SESSION_LIST),
    close: (sessionId) => invoke(CHANNELS.SESSION_CLOSE, { sessionId }),
    restoreGet: () => invoke(CHANNELS.SESSION_RESTORE_GET),
    restoreRun: (payload) => invoke(CHANNELS.SESSION_RESTORE_RUN, payload),
    resourceUsage: () => invoke(CHANNELS.SESSION_RESOURCE_USAGE),
    onCrash: (callback) => {
      const listener = (_event, data) => { try { callback(data); } catch (e) { /* ignore */ } };
      ipcRenderer.on(CHANNELS.SESSION_CRASH, listener);
      return () => ipcRenderer.removeListener(CHANNELS.SESSION_CRASH, listener);
    },
    onBlocked: (callback) => {
      const listener = (_event, data) => { try { callback(data); } catch (e) { /* ignore */ } };
      ipcRenderer.on(CHANNELS.SESSION_BLOCKED, listener);
      return () => ipcRenderer.removeListener(CHANNELS.SESSION_BLOCKED, listener);
    },
    onMemoryPressure: (callback) => {
      const listener = (_event, data) => { try { callback(data); } catch (e) { /* ignore */ } };
      ipcRenderer.on(CHANNELS.MEMORY_PRESSURE, listener);
      return () => ipcRenderer.removeListener(CHANNELS.MEMORY_PRESSURE, listener);
    }
  }),
  members: Object.freeze({
    list: () => invoke(CHANNELS.MEMBER_LIST),
    create: (payload) => invoke(CHANNELS.MEMBER_CREATE, payload),
    update: (payload) => invoke(CHANNELS.MEMBER_UPDATE, payload),
    delete: (id, options = {}) => invoke(CHANNELS.MEMBER_DELETE, { id, ...options }),
    setPin: (id, pin) => invoke(CHANNELS.MEMBER_SET_PIN, { id, pin }),
    current: () => invoke(CHANNELS.MEMBER_CURRENT),
    switch: (id, pin, password) => invoke(CHANNELS.MEMBER_SWITCH, { id, pin, password }),
    superLogin: (identifier, password, remember) => invoke(CHANNELS.MEMBER_SUPER_LOGIN, { identifier, password, remember }),
    superStatus: () => invoke(CHANNELS.MEMBER_SUPER_STATUS),
    superSetup: (payload) => invoke(CHANNELS.MEMBER_SUPER_SETUP, payload),
    acceptInvite: (payload) => invoke(CHANNELS.MEMBER_ACCEPT_INVITE, payload),
    login: (identifier, password, remember) => invoke(CHANNELS.MEMBER_LOGIN, { identifier, password, remember }),
    logout: () => invoke(CHANNELS.MEMBER_LOGOUT),
    updateSelf: (payload) => invoke(CHANNELS.MEMBER_UPDATE_SELF, payload),
    requestChange: (payload) => invoke(CHANNELS.MEMBER_REQUEST_CHANGE, payload),
    commitChange: (payload) => invoke(CHANNELS.MEMBER_COMMIT_CHANGE, payload),
    updatePermissions: (id, permissions) => invoke(CHANNELS.MEMBER_UPDATE_PERMISSIONS, { id, permissions }),
    resetPermissions: (id) => invoke(CHANNELS.MEMBER_UPDATE_PERMISSIONS, { id, reset: true }),
    setInstructions: (id, instructions) => invoke(CHANNELS.MEMBER_SET_INSTRUCTIONS, { id, instructions }),
    setStatus: (payload) => invoke(CHANNELS.MEMBER_SET_STATUS, payload)
  }),
  team: Object.freeze({
    activity: (limit) => invoke(CHANNELS.TEAM_ACTIVITY, { limit }),
    reassignProfiles: (payload) => invoke(CHANNELS.TEAM_REASSIGN_PROFILES, payload),
    seatUsage: () => invoke(CHANNELS.TEAM_SEAT_USAGE),
    exportActivity: (payload) => invoke(CHANNELS.TEAM_EXPORT_ACTIVITY, payload),
    permissionCatalog: () => invoke(CHANNELS.TEAM_PERMISSION_CATALOG)
  }),
  // Team Hub: chat, threads, tasks, inbox (one request channel; main/team/register.js lists the ops).
  teamHub: Object.freeze({
    call: (op, args) => invoke(CHANNELS.TEAM_CALL, { op, args }),
    onEvent: (callback) => {
      const listener = (_event, data) => callback(data);
      ipcRenderer.on(CHANNELS.TEAM_EVENT, listener);
      return () => ipcRenderer.removeListener(CHANNELS.TEAM_EVENT, listener);
    }
  }),
  sync: Object.freeze({
    status: () => invoke(CHANNELS.SYNC_STATUS),
    configure: (payload) => invoke(CHANNELS.SYNC_CONFIGURE, payload),
    run: (payload) => invoke(CHANNELS.SYNC_RUN, payload)
  }),
  db: Object.freeze({
    encryptionStatus: () => invoke(CHANNELS.DB_ENCRYPTION_STATUS),
    unlock: (password, remember) => invoke(CHANNELS.DB_UNLOCK, { password, remember }),
    enableEncryption: (payload) => invoke(CHANNELS.DB_ENABLE_ENCRYPTION, payload),
    disableEncryption: (payload) => invoke(CHANNELS.DB_DISABLE_ENCRYPTION, payload)
  }),
  workspace: Object.freeze({
    backup: (payload) => invoke(CHANNELS.WORKSPACE_BACKUP, payload),
    restore: (payload) => invoke(CHANNELS.WORKSPACE_RESTORE, payload)
  }),
  license: Object.freeze({
    get: () => invoke(CHANNELS.LICENSE_GET),
    redeem: (code) => invoke(CHANNELS.LICENSE_REDEEM, { code }),
    grant: (payload) => invoke(CHANNELS.LICENSE_GRANT, payload),
    extend: (payload) => invoke(CHANNELS.LICENSE_EXTEND, payload),
    reset: (payload) => invoke(CHANNELS.LICENSE_RESET, payload),
    startTrial: (payload) => invoke(CHANNELS.LICENSE_TRIAL_START, payload),
    backendInfo: () => invoke(CHANNELS.LICENSE_BACKEND_INFO),
    edit: (payload) => invoke(CHANNELS.LICENSE_EDIT, payload),
    terminate: (payload) => invoke(CHANNELS.LICENSE_TERMINATE, payload),
    listOwners: () => invoke(CHANNELS.LICENSE_LIST_OWNERS),
    chooseFree: () => invoke(CHANNELS.LICENSE_CHOOSE_FREE)
  }),
  // Free forever plan (1.0.27): counters, the day 8 screen, the "choose which profiles open" list, the upgrade
  // prompt event and the partner deals card.
  plan: Object.freeze({
    usage: () => invoke(CHANNELS.PLAN_USAGE),
    ackFreeWelcome: () => invoke(CHANNELS.PLAN_ACK_FREE_WELCOME),
    setOpenable: (ids) => invoke(CHANNELS.PLAN_SET_OPENABLE, { ids }),
    onLimit: (callback) => {
      const listener = (_event, data) => { try { callback(data); } catch (e) { /* ignore */ } };
      ipcRenderer.on(CHANNELS.PLAN_LIMIT_HIT, listener);
      return () => ipcRenderer.removeListener(CHANNELS.PLAN_LIMIT_HIT, listener);
    },
    partnerDeals: () => invoke(CHANNELS.PARTNER_DEALS_LIST),
    openPartnerDeal: (id) => invoke(CHANNELS.PARTNER_DEALS_OPEN, { id })
  }),
  // Cloud phones: one request, { op, args }.
  cloudPhones: Object.freeze({
    call: (op, args) => invoke(CHANNELS.CLOUD_PHONES_CALL, { op, args })
  }),
  // Social Publisher add-on: accounts, connect flows and the customer's own developer keys.
  social: Object.freeze({
    status: () => invoke(CHANNELS.SOCIAL_STATUS),
    offers: () => invoke(CHANNELS.SOCIAL_OFFERS),
    listAccounts: () => invoke(CHANNELS.SOCIAL_ACCOUNTS_LIST),
    connect: (payload) => invoke(CHANNELS.SOCIAL_CONNECT, payload),
    cancelConnect: () => invoke(CHANNELS.SOCIAL_CONNECT_CANCEL),
    reconnect: (payload) => invoke(CHANNELS.SOCIAL_RECONNECT, payload),
    disconnect: (payload) => invoke(CHANNELS.SOCIAL_DISCONNECT, payload),
    getCredentials: () => invoke(CHANNELS.SOCIAL_CREDENTIALS_GET),
    setCredentials: (payload) => invoke(CHANNELS.SOCIAL_CREDENTIALS_SET, payload),
    addonMethods: () => invoke(CHANNELS.SOCIAL_ADDON_METHODS),
    addonBuy: (payload) => invoke(CHANNELS.SOCIAL_ADDON_BUY, payload),
    addonPoll: (payload) => invoke(CHANNELS.SOCIAL_ADDON_POLL, payload),
    addonMove: () => invoke(CHANNELS.SOCIAL_ADDON_MOVE),
    listPeople: () => invoke(CHANNELS.SOCIAL_PEOPLE_LIST),
    renamePerson: (payload) => invoke(CHANNELS.SOCIAL_PERSON_RENAME, payload),
    // Composer, queue, plan import, tag lists, queue settings and the run-in-background setting.
    postsMeta: () => invoke(CHANNELS.SOCIAL_POSTS_META),
    listPosts: (payload) => invoke(CHANNELS.SOCIAL_POSTS_LIST, payload),
    validatePost: (payload) => invoke(CHANNELS.SOCIAL_POSTS_VALIDATE, payload),
    createPost: (payload) => invoke(CHANNELS.SOCIAL_POSTS_CREATE, payload),
    updatePost: (payload) => invoke(CHANNELS.SOCIAL_POSTS_UPDATE, payload),
    cancelPost: (payload) => invoke(CHANNELS.SOCIAL_POSTS_CANCEL, payload),
    schedulePost: (payload) => invoke(CHANNELS.SOCIAL_POSTS_SCHEDULE, payload),
    retryPost: (payload) => invoke(CHANNELS.SOCIAL_POSTS_RETRY, payload),
    removePost: (payload) => invoke(CHANNELS.SOCIAL_POSTS_REMOVE, payload),
    pickFile: (payload) => invoke(CHANNELS.SOCIAL_PICK_FILE, payload),
    mediaUrl: (payload) => invoke(CHANNELS.SOCIAL_MEDIA_URL, payload),
    getTagLists: () => invoke(CHANNELS.SOCIAL_TAGS_GET),
    setTagLists: (payload) => invoke(CHANNELS.SOCIAL_TAGS_SET, payload),
    getQueueSettings: () => invoke(CHANNELS.SOCIAL_QUEUE_GET),
    setQueueSettings: (payload) => invoke(CHANNELS.SOCIAL_QUEUE_SET, payload),
    previewPlan: () => invoke(CHANNELS.SOCIAL_PLAN_PREVIEW),
    commitPlan: (payload) => invoke(CHANNELS.SOCIAL_PLAN_COMMIT, payload),
    savePlanTemplate: () => invoke(CHANNELS.SOCIAL_PLAN_TEMPLATE),
    getBackground: () => invoke(CHANNELS.SOCIAL_BACKGROUND_GET),
    setBackground: (payload) => invoke(CHANNELS.SOCIAL_BACKGROUND_SET, payload),
    // Posts library: published posts, links, numbers, edit after publishing.
    listLibrary: (payload) => invoke(CHANNELS.SOCIAL_LIBRARY_LIST, payload),
    libraryLinks: (payload) => invoke(CHANNELS.SOCIAL_LIBRARY_LINKS, payload),
    refreshLibrary: (payload) => invoke(CHANNELS.SOCIAL_LIBRARY_REFRESH, payload),
    libraryTotals: (payload) => invoke(CHANNELS.SOCIAL_LIBRARY_TOTALS, payload),
    libraryHistory: (payload) => invoke(CHANNELS.SOCIAL_LIBRARY_HISTORY, payload),
    editPublished: (payload) => invoke(CHANNELS.SOCIAL_LIBRARY_EDIT, payload),
    deletePublished: (payload) => invoke(CHANNELS.SOCIAL_LIBRARY_DELETE, payload),
    tiktokCreator: (payload) => invoke(CHANNELS.SOCIAL_TIKTOK_CREATOR, payload),
    getLibrarySettings: (payload) => invoke(CHANNELS.SOCIAL_LIBRARY_SETTINGS_GET, payload),
    setLibrarySettings: (payload) => invoke(CHANNELS.SOCIAL_LIBRARY_SETTINGS_SET, payload),
    listMedia: (payload) => invoke(CHANNELS.SOCIAL_MEDIA_LIST, payload),
    addMediaFolder: (payload) => invoke(CHANNELS.SOCIAL_MEDIA_FOLDER_ADD, payload),
    updateMediaFolder: (payload) => invoke(CHANNELS.SOCIAL_MEDIA_FOLDER_UPDATE, payload),
    removeMediaFolder: (payload) => invoke(CHANNELS.SOCIAL_MEDIA_FOLDER_REMOVE, payload),
    setMediaRights: (payload) => invoke(CHANNELS.SOCIAL_MEDIA_RIGHTS, payload),
    // Live progress of the queue: { type: 'target' | 'post', postId, targetId?, status, percent?, ... }.
    onPostEvent: (callback) => {
      const listener = (_event, data) => { try { callback(data); } catch (e) { /* ignore */ } };
      ipcRenderer.on(CHANNELS.SOCIAL_POSTS_EVENT, listener);
      return () => ipcRenderer.removeListener(CHANNELS.SOCIAL_POSTS_EVENT, listener);
    }
  }),
  payments: Object.freeze({
    getConfig: () => invoke(CHANNELS.PAYMENT_CONFIG_GET),
    setConfig: (payload) => invoke(CHANNELS.PAYMENT_CONFIG_SET, payload),
    validate: (payload) => invoke(CHANNELS.PAYMENT_CONFIG_VALIDATE, payload),
    startCheckout: (payload) => invoke(CHANNELS.PAYMENT_CHECKOUT_START, payload),
    pollCheckout: (payload) => invoke(CHANNELS.PAYMENT_CHECKOUT_POLL, payload),
    listMethods: () => invoke(CHANNELS.PAYMENT_LIST_METHODS),
    submitManual: (payload) => invoke(CHANNELS.PAYMENT_SUBMIT_MANUAL, payload),
    manualList: () => invoke(CHANNELS.PAYMENT_MANUAL_LIST),
    manualResolve: (payload) => invoke(CHANNELS.PAYMENT_MANUAL_RESOLVE, payload)
  }),
  billing: Object.freeze({
    getPlans: () => invoke(CHANNELS.BILLING_GET_PLANS),
    // Public sale offers for the Holiday Sale banner: { offers: [...] | null }.
    getOffers: () => invoke(CHANNELS.BILLING_GET_OFFERS),
    plansAdmin: () => invoke(CHANNELS.BILLING_PLANS_ADMIN),
    savePlan: (payload) => invoke(CHANNELS.BILLING_PLAN_SAVE, payload),
    deletePlan: (payload) => invoke(CHANNELS.BILLING_PLAN_DELETE, payload),
    assignPlan: (payload) => invoke(CHANNELS.BILLING_ASSIGN, payload),
    subscribers: () => invoke(CHANNELS.BILLING_SUBSCRIBERS)
  }),
  // Microsoft Store purchases (Store build only; elsewhere status() answers available: false).
  store: Object.freeze({
    status: () => invoke(CHANNELS.STORE_STATUS),
    purchase: (payload) => invoke(CHANNELS.STORE_PURCHASE, payload),
    restore: (payload) => invoke(CHANNELS.STORE_RESTORE, payload)
  }),
  // Microsoft Store rating (Store build only; elsewhere status() answers storeBuild: false and rate() does nothing).
  storeRating: Object.freeze({
    status: () => invoke(CHANNELS.STORE_RATING_STATUS),
    choose: (choice) => invoke(CHANNELS.STORE_RATING_CHOOSE, { choice }),
    rate: () => invoke(CHANNELS.STORE_RATING_RATE)
  }),
  invoices: Object.freeze({
    list: (payload) => invoke(CHANNELS.INVOICE_LIST, payload),
    create: (payload) => invoke(CHANNELS.INVOICE_CREATE, payload),
    update: (payload) => invoke(CHANNELS.INVOICE_UPDATE, payload),
    remove: (payload) => invoke(CHANNELS.INVOICE_DELETE, payload)
  }),
  ipProviders: Object.freeze({
    getAll: () => invoke(CHANNELS.IP_PROVIDERS_GET_ALL),
    updateCredentials: (payload) => invoke(CHANNELS.IP_PROVIDERS_UPDATE_CREDENTIALS, payload),
    toggleStatus: (payload) => invoke(CHANNELS.IP_PROVIDERS_TOGGLE_STATUS, payload)
  }),
  monetization: Object.freeze({
    getLinks: () => invoke(CHANNELS.MONETIZATION_GET_LINKS),
    setLinks: (payload) => invoke(CHANNELS.MONETIZATION_SET_LINKS, payload)
  }),
  extensions: Object.freeze({
    list: () => invoke(CHANNELS.EXTENSIONS_LIST),
    installFromId: (idOrUrl) => invoke(CHANNELS.EXTENSIONS_INSTALL_FROM_ID, { idOrUrl }),
    delete: (id) => invoke(CHANNELS.EXTENSIONS_DELETE, { id }),
    toggleGlobal: (id, isGlobal) => invoke(CHANNELS.EXTENSIONS_TOGGLE_GLOBAL, { id, isGlobal })
  }),
  personas: Object.freeze({
    importBatch: (personas) => invoke(CHANNELS.PERSONA_IMPORT_BATCH, { personas }),
    createManual: (payload) => invoke(CHANNELS.PERSONA_CREATE_MANUAL, payload),
    getAll: () => invoke(CHANNELS.PERSONA_GET_ALL),
    getAvailableForUrl: (url) => invoke(CHANNELS.PERSONA_GET_AVAILABLE_FOR_URL, { url }),
    markUsed: (id, url) => invoke(CHANNELS.PERSONA_MARK_USED, { id, url }),
    clearUsed: (payload) => invoke(CHANNELS.PERSONA_CLEAR_USED, payload),
    delete: (payload) => invoke(CHANNELS.PERSONA_DELETE, payload),
    update: (payload) => invoke(CHANNELS.PERSONA_UPDATE, payload),
    previewFile: () => invoke(CHANNELS.PERSONA_PREVIEW_FILE)
  }),
  vault: Object.freeze({
    status: () => invoke(CHANNELS.VAULT_STATUS),
    setPassword: (payload) => invoke(CHANNELS.VAULT_SET_PASSWORD, payload),
    unlock: (password, remember) => invoke(CHANNELS.VAULT_UNLOCK, { password, remember }),
    lock: () => invoke(CHANNELS.VAULT_LOCK),
    disable: (password) => invoke(CHANNELS.VAULT_DISABLE, { password }),
    setAutoLock: (minutes) => invoke(CHANNELS.VAULT_SET_AUTOLOCK, { minutes })
  }),
  auth: Object.freeze({
    rememberStatus: () => invoke(CHANNELS.AUTH_REMEMBER_STATUS),
    forget: () => invoke(CHANNELS.AUTH_FORGET)
  }),
  account: Object.freeze({
    get: () => invoke(CHANNELS.ACCOUNT_GET),
    save: (payload) => invoke(CHANNELS.ACCOUNT_SAVE, payload),
    // extra (tenant builds): { firstName, lastName, consentMarketing, lang, phone, useCase, useCaseOther,
    // company } for the server-sent code.
    sendOtp: (email, extra) => invoke(CHANNELS.ACCOUNT_SEND_OTP, { ...(extra && typeof extra === 'object' ? extra : {}), email }),
    verifyOtp: (email, code) => invoke(CHANNELS.ACCOUNT_VERIFY_OTP, { email, code }),
    register: (payload) => invoke(CHANNELS.ACCOUNT_REGISTER, payload),
    // Tenant builds, "Confirm your email" (1.0.23): -> { enabled, state, required, canConfirm, canDefer, prefill }
    signupStatus: () => invoke(CHANNELS.ACCOUNT_SIGNUP_STATUS),
    // The affiliate referral code the app kept (softglaze://ref link), for the optional field: -> { code: string | null }
    referral: () => invoke(CHANNELS.ACCOUNT_REFERRAL),
    // { email, firstName, lastName, phone, useCase, useCaseOther, company, consentMarketing, lang }
    confirmStart: (payload) => invoke(CHANNELS.ACCOUNT_CONFIRM_START, payload),
    confirmCheck: (payload) => invoke(CHANNELS.ACCOUNT_CONFIRM_CHECK, payload),
    confirmLater: () => invoke(CHANNELS.ACCOUNT_CONFIRM_LATER)
  }),
  // One-click sign-in (1.0.26). purpose: 'signup' (a new workspace) | 'unlock' (a one-click workspace after
  // Sign out) | 'link' (Settings > Account). The session token never reaches the renderer.
  signin: Object.freeze({
    // -> { tenant, providers: ['github'], email: true, purpose, account, keychain }
    info: () => invoke(CHANNELS.SIGNIN_INFO),
    // Opens the system browser and resolves when the sign-in came back (or rejects: SIGNIN_CANCELLED, ...).
    // mode 'loopback' = "Try another way". -> { outcome: created | unlocked | linked, askUseCase, licence }
    start: (provider, purpose, mode, rerequest) => invoke(CHANNELS.SIGNIN_START, { provider, purpose, mode, rerequest: rerequest === true }),
    cancel: () => invoke(CHANNELS.SIGNIN_CANCEL),
    emailStart: (email, purpose, lang) => invoke(CHANNELS.SIGNIN_EMAIL_START, { email, purpose, lang }),
    emailVerify: (email, code, purpose) => invoke(CHANNELS.SIGNIN_EMAIL_VERIFY, { email, code, purpose }),
    // Settings > Account -> { tenant, signedIn, email, name, provider, methods, offline, signInWorkspace, providers }
    account: () => invoke(CHANNELS.SIGNIN_ACCOUNT),
    signOut: () => invoke(CHANNELS.SIGNIN_SIGN_OUT),
    saveUseCase: (payload) => invoke(CHANNELS.SIGNIN_USE_CASE, payload),
    licenceState: () => invoke(CHANNELS.SIGNIN_LICENCE_STATE),
    moveLicence: () => invoke(CHANNELS.SIGNIN_MOVE_LICENCE)
  }),
  batch: Object.freeze({
    previewProfilesFromSpreadsheet: () => invoke(CHANNELS.BATCH_PREVIEW_PROFILES_DIALOG),
    // Tools > Bulk profile CSV builder: the CSV text from the window instead of a chosen file.
    previewProfilesFromText: (text) => invoke(CHANNELS.BATCH_PREVIEW_PROFILES_TEXT, { text }),
    commitProfileImport: (token, options = {}) => invoke(CHANNELS.BATCH_COMMIT_PROFILE_IMPORT, {
      token,
      autoBindByCountry: Boolean(options.autoBindByCountry),
      autoBindSource: options.autoBindSource === 'free' ? 'free' : 'paid'
    }),
    exportProfiles: () => invoke(CHANNELS.BATCH_EXPORT_PROFILES),
    exportProfilesToFile: (options = {}) => invoke(CHANNELS.BATCH_EXPORT_PROFILES_FILE, options),
    onImportProgress: (callback) => {
      const listener = (_event, data) => { try { callback(data); } catch (e) { /* ignore */ } };
      ipcRenderer.on(CHANNELS.BATCH_IMPORT_PROGRESS, listener);
      return () => ipcRenderer.removeListener(CHANNELS.BATCH_IMPORT_PROGRESS, listener);
    }
  }),
  // Tools page (Test this profile, Fix buttons).
  tools: Object.freeze({
    testProfile: (id, options = {}) => invoke(CHANNELS.TOOLS_PROFILE_TEST, { id, launch: options.launch === true }),
    openTestPage: (id, url) => invoke(CHANNELS.TOOLS_OPEN_IN_PROFILE, { id, url }),
    applyProfileLocale: (payload) => invoke(CHANNELS.TOOLS_APPLY_PROFILE_LOCALE, payload)
  }),
  migration: Object.freeze({
    startTransfer: (payload) => invoke(CHANNELS.MIGRATION_START_TRANSFER, payload),
    onProgress: (callback) => {
      const listener = (_event, data) => { try { callback(data); } catch (e) { /* ignore */ } };
      ipcRenderer.on(CHANNELS.MIGRATION_PROGRESS, listener);
      return () => ipcRenderer.removeListener(CHANNELS.MIGRATION_PROGRESS, listener);
    }
  }),
  automation: Object.freeze({
    getMacros: () => invoke(CHANNELS.AUTOMATION_GET_MACROS),
    saveMacro: (payload) => invoke(CHANNELS.AUTOMATION_SAVE_MACRO, payload),
    deleteMacro: (id) => invoke(CHANNELS.AUTOMATION_DELETE_MACRO, { id }),
    startWarmer: (payload) => invoke(CHANNELS.AUTOMATION_START_WARMER, payload),
    stopWarmer: (payload) => invoke(CHANNELS.AUTOMATION_STOP_WARMER, payload),
    listActiveWarmers: () => invoke(CHANNELS.AUTOMATION_LIST_WARMERS),
    getHistory: () => invoke(CHANNELS.AUTOMATION_GET_HISTORY),
    runMacro: (payload) => invoke(CHANNELS.AUTOMATION_RUN_MACRO, payload),
    controlMacro: (payload) => invoke(CHANNELS.AUTOMATION_CONTROL_MACRO, payload),
    startRecording: (payload) => invoke(CHANNELS.AUTOMATION_START_RECORDING, payload),
    stopRecording: (payload) => invoke(CHANNELS.AUTOMATION_STOP_RECORDING, payload),
    getSchedule: () => invoke(CHANNELS.AUTOMATION_GET_SCHEDULE),
    setSchedule: (payload) => invoke(CHANNELS.AUTOMATION_SET_SCHEDULE, payload),
    runParallel: (payload) => invoke(CHANNELS.AUTOMATION_RUN_PARALLEL, payload),
    parallelStatus: (runId) => invoke(CHANNELS.AUTOMATION_PARALLEL_STATUS, { runId }),
    pickDataFile: () => invoke(CHANNELS.AUTOMATION_PICK_DATA_FILE),
    getWarmAutopilot: () => invoke(CHANNELS.AUTOMATION_WARM_AUTOPILOT_GET),
    setWarmAutopilot: (payload) => invoke(CHANNELS.AUTOMATION_WARM_AUTOPILOT_SET, payload),
    onWarmerProgress: (callback) => {
      const listener = (_event, data) => { try { callback(data); } catch (e) { /* ignore */ } };
      ipcRenderer.on(CHANNELS.AUTOMATION_WARMER_PROGRESS, listener);
      return () => ipcRenderer.removeListener(CHANNELS.AUTOMATION_WARMER_PROGRESS, listener);
    },
    onMacroProgress: (callback) => {
      const listener = (_event, data) => { try { callback(data); } catch (e) { /* ignore */ } };
      ipcRenderer.on(CHANNELS.AUTOMATION_MACRO_PROGRESS, listener);
      return () => ipcRenderer.removeListener(CHANNELS.AUTOMATION_MACRO_PROGRESS, listener);
    },
    onRunProgress: (callback) => {
      const listener = (_event, frame) => { try { callback(frame); } catch (e) { /* ignore */ } };
      ipcRenderer.on(CHANNELS.AUTOMATION_RUN_PROGRESS, listener);
      return () => ipcRenderer.removeListener(CHANNELS.AUTOMATION_RUN_PROGRESS, listener);
    }
  }),
  developerApi: Object.freeze({
    listTokens: () => invoke(CHANNELS.API_TOKEN_LIST),
    createToken: (payload) => invoke(CHANNELS.API_TOKEN_CREATE, payload),
    revokeToken: (id) => invoke(CHANNELS.API_TOKEN_REVOKE, { id }),
    serverStatus: () => invoke(CHANNELS.API_SERVER_STATUS),
    setServerEnabled: (enabled) => invoke(CHANNELS.API_SERVER_SET_ENABLED, { enabled })
  }),
  // SoftGlaze AI page and approvals (spec §10). Payloads: objects, like the rest of this file.
  ai: Object.freeze({
    getStatus: () => invokeAi(AI_CHANNELS.STATUS),
    setEnabled: (on) => invokeAi(AI_CHANNELS.SET_ENABLED, { enabled: Boolean(on) }),
    getSettings: () => invokeAi(AI_CHANNELS.SETTINGS_GET),
    setSettings: (patch) => invokeAi(AI_CHANNELS.SETTINGS_SET, patch || {}),
    tokens: Object.freeze({
      list: () => invokeAi(AI_CHANNELS.TOKENS_LIST),
      // input { name, memberId, scope, expiresInDays|null, groupIds[], preApprovedTools?, maxProfilesPerCall?, maxCallsPerHour? }
      create: (input) => invokeAi(AI_CHANNELS.TOKENS_CREATE, input),
      revoke: (id) => invokeAi(AI_CHANNELS.TOKENS_REVOKE, { id })
    }),
    approvals: Object.freeze({
      list: () => invokeAi(AI_CHANNELS.APPROVALS_LIST),
      // decision: 'allow-once' | 'allow-hour' | 'deny'
      respond: (id, decision) => invokeAi(AI_CHANNELS.APPROVALS_RESPOND, { id, decision })
    }),
    // One approval object per event; the app-wide dialog listens on every page.
    onApprovalRequested: (callback) => {
      const listener = (_event, data) => { try { callback(data); } catch (e) { /* ignore */ } };
      ipcRenderer.on(AI_CHANNELS.APPROVAL_REQUESTED, listener);
      return () => ipcRenderer.removeListener(AI_CHANNELS.APPROVAL_REQUESTED, listener);
    },
    onApprovalsChanged: (callback) => {
      const listener = (_event, data) => { try { callback(data); } catch (e) { /* ignore */ } };
      ipcRenderer.on(AI_CHANNELS.APPROVALS_CHANGED, listener);
      return () => ipcRenderer.removeListener(AI_CHANNELS.APPROVALS_CHANGED, listener);
    },
    onStatusChanged: (callback) => {
      const listener = (_event, data) => { try { callback(data); } catch (e) { /* ignore */ } };
      ipcRenderer.on(AI_CHANNELS.STATUS_CHANGED, listener);
      return () => ipcRenderer.removeListener(AI_CHANNELS.STATUS_CHANGED, listener);
    },
    stopAll: () => invokeAi(AI_CHANNELS.STOP_ALL),
    audit: Object.freeze({
      // q { limit, cursor?, outcome?, clientName?, search? } -> { items, nextCursor }
      list: (q) => invokeAi(AI_CHANNELS.AUDIT_LIST, q || {})
    }),
    memories: Object.freeze({
      get: () => invokeAi(AI_CHANNELS.MEMORY_GET),
      set: (markdown) => invokeAi(AI_CHANNELS.MEMORY_SET, { markdown: String(markdown == null ? '' : markdown) }),
      reset: () => invokeAi(AI_CHANNELS.MEMORY_RESET)
    }),
    prompts: Object.freeze({
      list: () => invokeAi(AI_CHANNELS.PROMPTS_LIST)
    }),
    snippets: () => invokeAi(AI_CHANNELS.SNIPPETS),
    bridgeInfo: () => invokeAi(AI_CHANNELS.BRIDGE_INFO),
    // One-click connect. status() -> [{ client, path, exists, hasEntry, tokenMode }]; preview(client) ->
    // { path, entryText, exists, hasEntry, tokenMode }; connect(client, scope) writes the entry (and creates
    // a token when the file must hold one); disconnect(client) removes only our entry. All keep a backup.
    clients: Object.freeze({
      status: () => invokeAi(AI_CHANNELS.CLIENTS_STATUS),
      preview: (client) => invokeAi(AI_CHANNELS.CLIENT_PREVIEW, { client }),
      connect: (client, scope) => invokeAi(AI_CHANNELS.CLIENT_CONNECT, { client, scope }),
      disconnect: (client) => invokeAi(AI_CHANNELS.CLIENT_DISCONNECT, { client })
    }),
    // Saves the Claude Desktop extension (softglaze-browser.mcpb, no token inside) where the user picks.
    saveMcpb: () => invokeAi(AI_CHANNELS.MCPB_SAVE),
    // -> [{ name, title, scope, destructive }]
    preapprovableTools: () => invokeAi(AI_CHANNELS.PREAPPROVABLE_TOOLS),
    devtools: Object.freeze({
      // -> [{ profileId, name, engine: 'chromium' | 'firefox', running }]
      sessions: () => invokeAi(AI_CHANNELS.DEVTOOLS_SESSIONS),
      // -> { profileId, wsEndpoint, snippets, snippetsWithUsageStats }; call only when the Owner presses Show.
      endpoint: (input) => {
        const src = input && typeof input === 'object' ? input : {};
        return invokeAi(AI_CHANNELS.DEVTOOLS_ENDPOINT, { profileId: src.profileId, tool: src.tool, client: src.client });
      },
      onSessionEnded: (callback) => {
        const listener = (_event, data) => { try { callback(data); } catch (e) { /* ignore */ } };
        ipcRenderer.on(AI_CHANNELS.DEVTOOLS_SESSION_ENDED, listener);
        return () => ipcRenderer.removeListener(AI_CHANNELS.DEVTOOLS_SESSION_ENDED, listener);
      }
    })
  }),
  // Phones paired with this PC: pairing by QR, permissions, revoke, profile sync.
  mobile: Object.freeze({
    status: () => invoke(MOBILE_CHANNELS.STATUS),
    setEnabled: (on) => invoke(MOBILE_CHANNELS.SET_ENABLED, { enabled: Boolean(on) }),
    setSettings: (patch) => invoke(MOBILE_CHANNELS.SET_SETTINGS, patch && typeof patch === 'object' ? { pcName: patch.pcName, relayUrl: patch.relayUrl } : {}),
    members: () => invoke(MOBILE_CHANNELS.MEMBERS),
    pairing: Object.freeze({
      // -> { pairingId, stage: 'open', qrText, qrImage, expiresAt }
      start: () => invoke(MOBILE_CHANNELS.PAIR_START),
      cancel: () => invoke(MOBILE_CHANNELS.PAIR_CANCEL),
      reject: (pairingId) => invoke(MOBILE_CHANNELS.PAIR_REJECT, { pairingId: String(pairingId || '') }),
      // input { pairingId, memberId, scopes[], name? }
      confirm: (input) => {
        const src = input && typeof input === 'object' ? input : {};
        return invoke(MOBILE_CHANNELS.PAIR_CONFIRM, { pairingId: String(src.pairingId || ''), memberId: src.memberId == null ? null : src.memberId, scopes: Array.isArray(src.scopes) ? src.scopes.map(String) : ['view'], name: typeof src.name === 'string' ? src.name : undefined });
      }
    }),
    devices: Object.freeze({
      rename: (deviceId, name) => invoke(MOBILE_CHANNELS.DEVICE_RENAME, { deviceId: String(deviceId || ''), name: String(name || '') }),
      // patch { scopes?, memberId? }
      update: (deviceId, patch) => {
        const src = patch && typeof patch === 'object' ? patch : {};
        const out = { deviceId: String(deviceId || '') };
        if (Array.isArray(src.scopes)) out.scopes = src.scopes.map(String);
        if (src.memberId !== undefined) out.memberId = src.memberId;
        return invoke(MOBILE_CHANNELS.DEVICE_UPDATE, out);
      },
      revoke: (deviceId) => invoke(MOBILE_CHANNELS.DEVICE_REVOKE, { deviceId: String(deviceId || '') })
    }),
    resetKeys: () => invoke(MOBILE_CHANNELS.RESET_KEYS),
    sync: Object.freeze({
      setProfile: (profileId, enabled, removeFromCloud = false) => invoke(MOBILE_CHANNELS.SYNC_SET_PROFILE, { profileId: Number(profileId), enabled: Boolean(enabled), removeFromCloud: Boolean(removeFromCloud) }),
      setProxyPassword: (profileId, enabled) => invoke(MOBILE_CHANNELS.SYNC_SET_PROXY_PASSWORD, { profileId: Number(profileId), enabled: Boolean(enabled) }),
      now: () => invoke(MOBILE_CHANNELS.SYNC_NOW),
      removeAll: () => invoke(MOBILE_CHANNELS.SYNC_REMOVE_ALL)
    }),
    onChanged: (callback) => {
      const listener = (_event, data) => { try { callback(data); } catch (e) { /* ignore */ } };
      ipcRenderer.on(MOBILE_CHANNELS.CHANGED, listener);
      return () => ipcRenderer.removeListener(MOBILE_CHANNELS.CHANGED, listener);
    }
  }),
  cloudSync: Object.freeze({
    status: () => invoke(CLOUD_SYNC_CHANNELS.STATUS),
    // -> { words[24], check: [a, b], workspaceId }; nothing leaves the PC until confirm.
    turnOnStart: () => invoke(CLOUD_SYNC_CHANNELS.TURN_ON_START),
    // answers { [position]: word }
    turnOnConfirm: (answers) => invoke(CLOUD_SYNC_CHANNELS.TURN_ON_CONFIRM, { answers: answers && typeof answers === 'object' ? Object.fromEntries(Object.entries(answers).map(([k, v]) => [String(k), String(v || '')])) : {} }),
    turnOnCancel: () => invoke(CLOUD_SYNC_CHANNELS.TURN_ON_CANCEL),
    recover: (words) => invoke(CLOUD_SYNC_CHANNELS.RECOVER, { words: String(words || '') }),
    syncNow: () => invoke(CLOUD_SYNC_CHANNELS.SYNC_NOW),
    enrol: Object.freeze({
      // -> { code, qr, qrImage, expiresAt }
      start: () => invoke(CLOUD_SYNC_CHANNELS.ENROL_START),
      poll: () => invoke(CLOUD_SYNC_CHANNELS.ENROL_POLL),
      approve: (id) => invoke(CLOUD_SYNC_CHANNELS.ENROL_APPROVE, { id: String(id || '') }),
      deny: (id) => invoke(CLOUD_SYNC_CHANNELS.ENROL_DENY, { id: String(id || '') }),
      cancel: () => invoke(CLOUD_SYNC_CHANNELS.ENROL_CANCEL)
    }),
    devices: () => invoke(CLOUD_SYNC_CHANNELS.DEVICES),
    revokeDevice: (tag) => invoke(CLOUD_SYNC_CHANNELS.DEVICE_REVOKE, { tag: String(tag || '') }),
    reissueKit: () => invoke(CLOUD_SYNC_CHANNELS.REISSUE_KIT),
    turnOff: (deleteCloud = false) => invoke(CLOUD_SYNC_CHANNELS.TURN_OFF, { deleteCloud: deleteCloud === true }),
    onChanged: (callback) => {
      const listener = (_event, data) => { try { callback(data); } catch (e) { /* ignore */ } };
      ipcRenderer.on(CLOUD_SYNC_CHANNELS.CHANGED, listener);
      return () => ipcRenderer.removeListener(CLOUD_SYNC_CHANNELS.CHANGED, listener);
    }
  }),
  updater: Object.freeze({
    getState: () => invoke(CHANNELS.UPDATER_GET_STATE),
    install: () => invoke(CHANNELS.UPDATER_INSTALL),
    check: () => invoke(CHANNELS.UPDATER_CHECK),
    // The website installer's new-version notice: "Later" for that version, "Download" opens the
    // download page (main holds the checked link; nothing is passed from here but the version).
    noticeLater: (version) => invoke(CHANNELS.UPDATER_NOTICE_LATER, { version: typeof version === 'string' ? version : '' }),
    noticeDownload: () => invoke(CHANNELS.UPDATER_NOTICE_DOWNLOAD),
    // Version card: build facts, a manual check of the release file, a fixed link opened by key, the Play QR.
    versionInfo: () => invoke(CHANNELS.UPDATER_VERSION_INFO),
    checkRelease: () => invoke(CHANNELS.UPDATER_CHECK_RELEASE),
    openLink: (key) => invoke(CHANNELS.UPDATER_OPEN_LINK, { key: typeof key === 'string' ? key : '' }),
    playQr: () => invoke(CHANNELS.UPDATER_PLAY_QR),
    // Updater events: available, downloading, downloaded, notice.
    onEvent: (callback) => {
      const listener = (_event, data) => { try { callback(data); } catch (e) { /* ignore */ } };
      ipcRenderer.on(CHANNELS.UPDATER_EVENT, listener);
      return () => ipcRenderer.removeListener(CHANNELS.UPDATER_EVENT, listener);
    }
  })
});

// contextBridge drops `code` from an Error, so every call rejects with a plain { message, code, platform? } object instead;
// src/renderer/lib/errorCodes.mjs makes it an Error again. Pages decide by the code (sign-in, seats, add-ons, phones).
function withCodes(group) {
  return Object.freeze(Object.fromEntries(Object.entries(group).map(([name, v]) => {
    if (v && typeof v === 'object') return [name, withCodes(v)];
    if (typeof v !== 'function') return [name, v];
    return [name, (...args) => {
      const r = v(...args);
      if (!r || typeof r.then !== 'function') return r; // onEvent(...) and the like answer at once
      return r.catch((e) => {
        const plain = { message: String((e && e.message) || 'IPC request failed.'), code: (e && e.code) || 'IPC_ERROR' };
        if (e && typeof e.platform === 'string') plain.platform = e.platform;
        throw plain; // eslint-disable-line no-throw-literal
      });
    }];
  })));
}

contextBridge.exposeInMainWorld('softglaze', withCodes(api));
