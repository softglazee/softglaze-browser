'use strict';
// The owner's own version: the same source, packaged without a licensing backend, so owner.cert in the data folder gives
// Owner access (src/main/ownerCert.js). It keeps `name`, so it opens the SAME data folder as the installed SoftGlaze
// Browser: only one of the two can run at a time (single-instance lock). No update feed: it must never turn itself into
// the customer version. Not for customers, never published.
//   SG_ALLOW_BASE_BUILD=1 npm run build:owner   ->   dist_owner/win-unpacked
const base = require('./package.json').build;

module.exports = {
  ...base,
  appId: 'com.softglaze.browser.owner',
  productName: 'SoftGlaze Owner',
  win: { ...base.win, target: ['dir'] },
  directories: { ...base.directories, output: 'dist_owner' },
  publish: null
};
