'use strict';
// SoftGlaze Social Publisher: the separate desktop app from the same source (src/main/socialApp/main.js). Its own name,
// app id, data folder and output, so it installs beside SoftGlaze Browser and removing one leaves the other.
// Private test build: no update feed, and it does not register softglaze:// (that belongs to the browser).
//   npm run build:social   ->   dist_installer_social/
const base = require('./package.json').build;

const { include, ...nsis } = base.nsis; // build/installer.nsh is the browser's: its prompt and its link type
void include;
module.exports = {
  ...base,
  extraMetadata: { name: 'softglaze-social-publisher', productName: 'SoftGlaze Social Publisher', main: 'src/main/socialApp/main.js' },
  appId: 'com.softglaze.socialpublisher',
  productName: 'SoftGlaze Social Publisher',
  protocols: [],
  nsis: { ...nsis, shortcutName: 'SoftGlaze Social Publisher' },
  directories: { ...base.directories, output: 'dist_installer_social' },
  publish: null
};
