'use strict';
// The Microsoft Store product this build belongs to (its Store ID, e.g. 9NQZMTHN87CB).
//
// Used for the "Rate" fallback link (storeRating.js) and the Store links on the version card
// (versionInfo.js). A Store package must point at the product it was installed from, so
// scripts/build-store.js can bake another Store ID into tenant.config.json (--store-product-id),
// for example when the app is published as a new product under another publisher account.
// Website and base builds bake nothing and keep the default, which is the live Store listing.
//
// Baked value only (no env override at runtime), and it must look like a Store ID; anything else is
// ignored so a typo can never produce a broken ms-windows-store:// link.

const DEFAULT_STORE_PRODUCT_ID = '9NQZMTHN87CB';
const STORE_ID_RE = /^9[A-Z0-9]{11}$/;

function resolveStoreProductId(raw) {
  const s = String(raw || '').trim().toUpperCase();
  return STORE_ID_RE.test(s) ? s : DEFAULT_STORE_PRODUCT_ID;
}

function storeProductId() {
  let baked = '';
  try { baked = require('./tenantConfig').tenantConfig().storeProductId; } catch (_) { baked = ''; }
  return resolveStoreProductId(baked);
}

module.exports = { DEFAULT_STORE_PRODUCT_ID, STORE_ID_RE, resolveStoreProductId, storeProductId };
