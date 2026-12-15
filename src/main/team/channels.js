'use strict';
// Team Hub talks to the page through ONE request channel and one event channel. The request carries
// { op, args }; register.js owns the list of ops. A member whose "Team Hub" feature is switched off
// (Members > permissions > Visible features) is refused on the request channel by featureGate.js.
const TEAM_CALL = 'team:call';
const TEAM_EVENT = 'team:event';
const TEAM_ACTION_CHANNELS = Object.freeze([TEAM_CALL]);
module.exports = { TEAM_CALL, TEAM_EVENT, TEAM_ACTION_CHANNELS };
