'use strict';
// Who may do what in Team Hub. Pure rules (no database, no Electron) so every role can be tested.
// The role ranks and the per-member revokes are permissions.js; the workspace choices (Team Hub on or
// off, who may create channels, the edit window, retention) are the "teamHub" setting.

const permissions = require('../permissions');

const SUBJECT_TYPES = Object.freeze(['profile', 'proxy', 'group', 'macro']);
const RETENTION_CHOICES = Object.freeze([null, 365, 90, 30]);
const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  retentionDays: null, // keep forever
  channelCreators: 'admins', // 'admins' (Owner and Admins) | 'managers' (Managers too)
  editWindowMin: 15,
  osNotifications: false
});

function normalizeSettings(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const edit = Math.round(Number(s.editWindowMin));
  return {
    enabled: s.enabled !== false,
    retentionDays: RETENTION_CHOICES.includes(s.retentionDays) ? s.retentionDays : null,
    channelCreators: s.channelCreators === 'managers' ? 'managers' : 'admins',
    editWindowMin: Number.isFinite(edit) ? Math.min(Math.max(edit, 0), 1440) : DEFAULT_SETTINGS.editWindowMin,
    osNotifications: s.osNotifications === true
  };
}

// The Super Admin (the source owner's pseudo-member, id -1) takes part like an Owner.
const isSuper = (m) => Boolean(m) && String(m.role).toUpperCase() === 'SUPER_ADMIN';
function isActive(member) {
  return Boolean(member) && member.id != null && (member.id > 0 || isSuper(member)) && member.status !== 'suspended' && member.status !== 'banned'
    && member.inviteStatus !== 'pending';
}

function action(member, key) {
  if (!isActive(member)) return false;
  const eff = permissions.effectivePermissions(member);
  return Boolean(eff.actions && eff.actions[key]);
}

const rank = (m) => permissions.rankOf(m && m.role);
const isOwner = (m) => Boolean(m) && (String(m.role).toUpperCase() === 'OWNER' || isSuper(m));

const canUse = (member, settings) => settings.enabled && action(member, 'chat.use');
const canAnnounce = (member) => action(member, 'chat.announce') && rank(member) >= permissions.ROLE_RANK.ADMIN;
const canModerate = (member) => action(member, 'chat.moderate') && rank(member) >= permissions.ROLE_RANK.ADMIN;
const canCreateChannel = (member, settings) => {
  if (!action(member, 'chat.channels')) return false;
  const need = settings.channelCreators === 'managers' ? permissions.ROLE_RANK.MANAGER : permissions.ROLE_RANK.ADMIN;
  return rank(member) >= need;
};
// Owner, or an Admin allowed to change workspace settings: turns Team Hub off and sets retention.
const canManageSettings = (member) => isOwner(member) || (rank(member) >= permissions.ROLE_RANK.ADMIN && action(member, 'settings.manage'));
// Assign a task to someone else; everyone with chat may take or give themselves a task.
const canAssignOthers = (member) => action(member, 'tasks.assign');

// A private conversation: its two members, and the Owner (read only, with the notice on screen).
function directAccess(member, participantIds) {
  if (!isActive(member)) return { read: false, post: false, ownerView: false };
  if (participantIds.includes(member.id)) return { read: true, post: true, ownerView: false };
  if (isOwner(member)) return { read: true, post: false, ownerView: true };
  return { read: false, post: false, ownerView: false };
}

// Own message: edit or delete inside the window. The window is measured from the send time.
function withinEditWindow(message, settings, now) {
  if (!message || settings.editWindowMin <= 0) return false;
  return now - Number(message.createdAt) <= settings.editWindowMin * 60000;
}

module.exports = {
  SUBJECT_TYPES, RETENTION_CHOICES, DEFAULT_SETTINGS, normalizeSettings,
  isActive, isOwner, isSuper, rank, canUse, canAnnounce, canModerate, canCreateChannel, canManageSettings, canAssignOthers,
  directAccess, withinEditWindow
};
