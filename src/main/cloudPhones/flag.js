'use strict';
// Cloud phones are off in every build a customer gets. The certified owner (owner.cert) sees the page. Set this to true to turn
// the page on for everybody, after a test with real phones and the other 17 languages.
const CLOUD_PHONES_FOR_ALL = false;
const phonesEnabled = (certifiedOwner) => CLOUD_PHONES_FOR_ALL || certifiedOwner === true;
module.exports = { CLOUD_PHONES_FOR_ALL, phonesEnabled };
