'use strict';
// The November 2026 migrations must be safe on the live MySQL database with real Install rows:
// additive only, no column on an existing table that is NOT NULL without a default, and the data
// migration is exactly what scripts/gen-data-migration.js produces from the built-in copy.
process.env.MASTER_KEY = require('node:crypto').randomBytes(32).toString('base64');
process.env.DATABASE_URL = 'mysql://test@127.0.0.1/test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('../scripts/gen-data-migration');
const { defaultRows } = require('../src/email/defaults');

const MIG = path.join(__dirname, '..', 'prisma', 'migrations');
const read = (d) => fs.readFileSync(path.join(MIG, d, 'migration.sql'), 'utf8').replace(/\r\n/g, '\n');
const DDL = '20261107120000_customers_trials_email';
const DATA = '20261107120100_backfill_customers_and_seed';
const CHANNEL = '20261108120000_install_channel';
const migrationDirs = () => fs.readdirSync(MIG).filter((d) => fs.statSync(path.join(MIG, d)).isDirectory()).sort();
const EXISTING = ['Tenant', 'TenantPaymentConfig', 'Plan', 'Install', 'License', 'Payment', 'WebhookEvent', 'LicenseCode'];

test('the schema migration only adds: no DROP, no RENAME, no type change of existing columns', () => {
  const sql = read(DDL);
  assert.ok(!/\bDROP\b/i.test(sql), 'nothing is dropped');
  assert.ok(!/\bRENAME\b/i.test(sql));
  assert.ok(!/\bMODIFY\b|\bCHANGE\s+COLUMN\b/i.test(sql), 'existing columns keep their type');
  for (const t of EXISTING) assert.ok(!new RegExp('CREATE TABLE `' + t + '`').test(sql), `${t} is not re-created`);
});

test('every column added to an existing table is NULL or has a DEFAULT', () => {
  const sql = read(DDL);
  for (const t of EXISTING) {
    const m = new RegExp('ALTER TABLE `' + t + '` ([\\s\\S]*?);').exec(sql);
    if (!m) continue;
    for (const col of m[1].split(/,\s*\n?\s*(?=ADD )/)) {
      if (!/ADD COLUMN/.test(col)) continue;
      assert.ok(/\bNULL\b/.test(col) && (!/NOT NULL/.test(col) || /DEFAULT/.test(col)), `${t}: ${col.trim()}`);
    }
  }
});

test('the migrations cover every new model and the lock file is MySQL', () => {
  const sql = read(DDL);
  for (const t of ['Customer', 'CustomerEvent', 'EmailVerification', 'Trial', 'TrialAttempt', 'EmailTemplate', 'EmailOutbox', 'Setting', 'AdminKey', 'AdminAudit', 'PlanPriceHistory', 'Segment', 'MetricSnapshot', 'JobLock']) {
    assert.match(sql, new RegExp('CREATE TABLE `' + t + '`'), t);
  }
  assert.match(sql, /UNIQUE INDEX `Trial_tenantId_machineLock_key`/);
  assert.match(sql, /UNIQUE INDEX `Trial_tenantId_emailLock_key`/);
  assert.match(sql, /UNIQUE INDEX `Customer_tenantId_emailKey_key`/);
  const dirs = migrationDirs();
  assert.equal(dirs.indexOf(DATA), dirs.indexOf(DDL) + 1, 'applied in this order');
  assert.ok(dirs.indexOf(DDL) > dirs.indexOf('20261007120000_install_machine'), 'after the existing ones');
});

test('the install channel migration only adds two NULL columns and an index, after the November ones', () => {
  const sql = read(CHANNEL);
  assert.ok(!/\bDROP\b|\bRENAME\b|\bMODIFY\b|\bCHANGE\s+COLUMN\b|\bUPDATE\b|\bDELETE\b|\bTRUNCATE\b/i.test(sql), 'additive only');
  assert.match(sql, /ALTER TABLE `Install` ADD COLUMN `channel` VARCHAR\(16\) NULL;/);
  assert.match(sql, /ALTER TABLE `Customer` ADD COLUMN `firstChannel` VARCHAR\(16\) NULL;/);
  assert.match(sql, /CREATE INDEX `Install_tenantId_channel_idx` ON `Install`\(`tenantId`, `channel`\);/);
  for (const [col] of sql.matchAll(/ADD COLUMN [^;]+;/g)) assert.ok(!/NOT NULL/.test(col), col);
  const dirs = migrationDirs();
  assert.ok(dirs.indexOf(CHANNEL) > dirs.indexOf(DATA), 'runs after the customers backfill');
  // The schema says the same thing as the SQL.
  const schema = fs.readFileSync(path.join(__dirname, '..', 'prisma', 'schema.prisma'), 'utf8');
  const block = (name) => (new RegExp(`model ${name} \\{([\\s\\S]*?)\\n\\}`).exec(schema) || [])[1] || '';
  assert.match(block('Install'), /\n\s+channel\s+String\?\s+@db\.VarChar\(16\)/);
  assert.match(block('Install'), /@@index\(\[tenantId, channel\]\)/);
  assert.match(block('Customer'), /\n\s+firstChannel\s+String\?\s+@db\.VarChar\(16\)/);
});

test('the data migration is the generator output, guarded, and seeds the built-in copy word for word', () => {
  assert.equal(read(DATA), build().replace(/\r\n/g, '\n'));
  const sql = read(DATA);
  for (const stmt of sql.split(/;\n/).filter((s) => /^\s*(INSERT|UPDATE)/m.test(s))) {
    assert.ok(/NOT EXISTS|IS NULL/.test(stmt), `guarded: ${stmt.slice(0, 80)}`);
  }
  assert.ok(!/\bDELETE\b|\bTRUNCATE\b/i.test(sql));
  const rows = defaultRows();
  assert.equal(rows.length, 14);
  for (const r of rows) {
    assert.ok(sql.includes(`'${r.subject.replace(/'/g, "''")}'`), `${r.key}/${r.lang} subject`);
    assert.ok(sql.includes(`'${r.text.replace(/'/g, "''")}'`), `${r.key}/${r.lang} text`);
  }
});

test('the SQL email key matches emailKeyOf (Gmail and Googlemail folding)', () => {
  const sql = read(DATA);
  assert.match(sql, /IN \('gmail\.com', 'googlemail\.com'\)/);
  assert.match(sql, /REPLACE\(SUBSTRING_INDEX\(SUBSTRING_INDEX\(LOWER\(TRIM\(i\.`account`\)\), '@', 1\), '\+', 1\), '\.', ''\), '@gmail\.com'/);
});

test('the built-in copy has no em or en dashes and no hype words', () => {
  for (const r of defaultRows()) {
    const all = `${r.subject}\n${r.html}\n${r.text}`;
    assert.ok(!/[–—]/.test(all), `${r.key}/${r.lang}: no em/en dash`);
    assert.ok(!/\b(amazing|revolutionary|game.?changer|unlock|supercharge|best-in-class|cutting.?edge)\b/i.test(all), `${r.key}/${r.lang}: plain words`);
  }
});

// November 2026, Microsoft Store subscriptions: one new table, nothing else.
test('the Store entitlements migration only creates its own table', () => {
  const sql = read('20261108130000_store_entitlements');
  assert.ok(!/\bDROP\b|\bRENAME\b|\bMODIFY\b|\bCHANGE\s+COLUMN\b/i.test(sql));
  assert.match(sql, /CREATE TABLE `StoreEntitlement`/);
  assert.match(sql, /UNIQUE INDEX `StoreEntitlement_tenantId_installId_productId_key`/);
  const altered = [...sql.matchAll(/ALTER TABLE `(\w+)`/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(altered)], ['StoreEntitlement'], 'only the new table gets its foreign key');
  for (const t of EXISTING) assert.ok(!new RegExp('CREATE TABLE `' + t + '`').test(sql), `${t} is not re-created`);
});

// November 2026, app 1.0.23 sign-up lead details: six NULL columns on two existing tables, nothing else.
test('the sign-up lead fields migration only adds NULL columns, after the Store entitlements one', () => {
  const name = '20261108140000_signup_lead_fields';
  const sql = read(name);
  assert.ok(!/\bDROP\b|\bRENAME\b|\bMODIFY\b|\bCHANGE\s+COLUMN\b|\bUPDATE\b|\bDELETE\b|\bTRUNCATE\b|\bCREATE\b/i.test(sql), 'additive only, no table or index');
  const added = [...sql.matchAll(/ADD COLUMN `(\w+)` ([^,;]+)/g)].map((m) => [m[1], m[2].trim()]);
  assert.deepEqual(added, [
    ['useCase', 'VARCHAR(40) NULL'], ['useCaseOther', 'VARCHAR(200) NULL'],
    ['phone', 'VARCHAR(40) NULL'], ['company', 'VARCHAR(200) NULL'], ['useCase', 'VARCHAR(40) NULL'], ['useCaseOther', 'VARCHAR(200) NULL']
  ]);
  for (const [, def] of added) assert.ok(!/NOT NULL/.test(def), def);
  assert.deepEqual([...new Set([...sql.matchAll(/ALTER TABLE `(\w+)`/g)].map((m) => m[1]))], ['Customer', 'EmailVerification']);
  const dirs = migrationDirs();
  assert.equal(dirs.indexOf(name), dirs.indexOf('20261108130000_store_entitlements') + 1, 'runs right after the Store entitlements');
  // The schema says the same thing as the SQL.
  const schema = fs.readFileSync(path.join(__dirname, '..', 'prisma', 'schema.prisma'), 'utf8');
  const block = (m) => (new RegExp(`model ${m} \\{([\\s\\S]*?)\\n\\}`).exec(schema.replace(/\r\n/g, '\n')) || [])[1] || '';
  assert.match(block('Customer'), /\n\s+useCase\s+String\?\s+@db\.VarChar\(40\)/);
  assert.match(block('Customer'), /\n\s+useCaseOther\s+String\?\s+@db\.VarChar\(200\)/);
  for (const [col, n] of [['phone', 40], ['company', 200], ['useCase', 40], ['useCaseOther', 200]]) {
    assert.match(block('EmailVerification'), new RegExp(`\\n\\s+${col}\\s+String\\?\\s+@db\\.VarChar\\(${n}\\)`), col);
  }
});

// November 2026, app 1.0.26 one-click sign-in: four new tables, nothing else.
test('the one-click sign-in migration only creates its own four tables, last', () => {
  const name = '20261110120000_one_click_signin';
  const sql = read(name);
  // (ON DELETE / ON UPDATE CASCADE in the foreign keys are not statements.)
  assert.ok(!/\bDROP\b|\bRENAME\b|\bMODIFY\b|\bCHANGE\s+COLUMN\b|^\s*(UPDATE|DELETE|TRUNCATE|INSERT)\b/im.test(sql), 'additive only');
  assert.deepEqual([...sql.matchAll(/CREATE TABLE `(\w+)`/g)].map((m) => m[1]), ['Identity', 'AuthState', 'AuthCode', 'AuthSession']);
  assert.deepEqual([...new Set([...sql.matchAll(/ALTER TABLE `(\w+)`/g)].map((m) => m[1]))], ['Identity', 'AuthState', 'AuthCode', 'AuthSession'], 'only the new tables get foreign keys');
  assert.match(sql, /UNIQUE INDEX `Identity_tenantId_provider_providerUserId_key`\(`tenantId`, `provider`, `providerUserId`\)/);
  assert.match(sql, /UNIQUE INDEX `AuthState_stateHash_key`/);
  assert.match(sql, /UNIQUE INDEX `AuthCode_codeHash_key`/);
  assert.match(sql, /UNIQUE INDEX `AuthSession_tokenHash_key`/);
  assert.ok(!/ADD COLUMN/.test(sql), 'no column on an existing table');
  for (const t of EXISTING) assert.ok(!new RegExp('CREATE TABLE `' + t + '`').test(sql), `${t} is not re-created`);
  const dirs = migrationDirs();
  assert.ok(dirs.indexOf(name) > dirs.indexOf('20261108140000_signup_lead_fields'), 'after the earlier November ones');
  // No secret or token column in clear: hashes only.
  for (const col of ['stateHash', 'nonceHash', 'codeHash', 'tokenHash']) assert.match(sql, new RegExp('`' + col + '` VARCHAR[(]64[)] NOT NULL'));
  assert.ok(!/`(token|code|state|nonce|accessToken|secret)` /.test(sql), 'no raw token column');
});

test('the accounts migration (Google, phone, web) only adds NULL or defaulted columns, MobileDevice and indexes', () => {
  const name = '20261119120000_accounts_google_mobile_web';
  const sql = read(name);
  // Statements only (the header comment explains in words what is NOT done).
  const stmts = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.ok(!/\bDROP\b|\bRENAME\b|\bMODIFY\b|\bCHANGE\s+COLUMN\b|^\s*(UPDATE|DELETE|TRUNCATE|INSERT)\b/im.test(stmts), 'additive only');
  assert.deepEqual([...sql.matchAll(/CREATE TABLE `(\w+)`/g)].map((m) => m[1]), ['MobileDevice']);
  // Every added column is NULL, or NOT NULL with a DEFAULT (existing AuthSession rows become kind 'desktop').
  const added = [...sql.matchAll(/ADD COLUMN `(\w+)` ([^,;]+)/g)];
  assert.equal(added.length, 9);
  for (const [, col, def] of added) assert.ok(/\bNULL\b/.test(def) && (!/NOT NULL/.test(def) || /DEFAULT/.test(def)), `${col}: ${def}`);
  assert.match(sql, /ADD COLUMN `kind` VARCHAR\(10\) NOT NULL DEFAULT 'desktop'/);
  assert.match(sql, /ADD COLUMN `expiresAt` DATETIME\(3\) NULL/, 'legacy sessions keep NULL = no end');
  assert.match(sql, /UNIQUE INDEX `AuthSession_refreshHash_key`/);
  assert.match(sql, /UNIQUE INDEX `MobileDevice_authSessionId_key`/);
  assert.ok(!/`(token|refreshToken|accessToken|code|secret)` /.test(sql), 'hashes only');
  const dirs = migrationDirs();
  assert.ok(dirs.indexOf(name) > dirs.indexOf('20261110120000_one_click_signin'), 'after the one-click sign-in one');
});

// November 2026, Free plan: the PartnerDeal table, the Free plan row per tenant and the Free plan copy of the
// trial emails (untouched template rows only). Generated, re-runnable, the newest.
test('the Free plan migration is the generator output, re-runnable, additive, guarded, and the newest', () => {
  const { build, NAME } = require('../scripts/gen-free-plan-migration');
  const { freePlanCopyRows } = require('../src/email/defaults');
  const { TIER_LIMITS } = require('../src/plans/service');
  const name = '20261120120000_free_plan_partner_deals';
  assert.equal(NAME, name);
  const dirs = migrationDirs();
  // The newest of the 20 November ones (cloud sync, 25 November, only adds its own tables after it).
  assert.equal(dirs.filter((d) => d < '20261125').pop(), name, 'the newest migration of its batch');
  assert.ok(dirs.indexOf(name) > dirs.indexOf('20261119120000_accounts_google_mobile_web'), 'after the accounts one');
  const sql = read(name);
  // The 20 Nov SQL is already deployed (its checksum must not change), so it is no longer compared with the live
  // generator: the copy it seeds (25 AI actions a day) was replaced by migration 20261208120000_free_plan_unlimited_ai.
  assert.ok(typeof build === 'function');
  const stmts = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.ok(!/\bDROP\b|\bRENAME\b|\bMODIFY\b|\bCHANGE\s+COLUMN\b|\bALTER\s+TABLE\b|\bTRUNCATE\b|^\s*DELETE\b/im.test(stmts), 'additive only');
  assert.deepEqual([...sql.matchAll(/CREATE TABLE (IF NOT EXISTS )?`(\w+)`/g)].map((m) => [m[1], m[2]]), [['IF NOT EXISTS ', 'PartnerDeal']]);
  assert.match(sql, /`url` VARCHAR\(500\) NOT NULL/);
  assert.match(sql, /`clicks` INTEGER NOT NULL DEFAULT 0/);
  assert.match(sql, /INDEX `PartnerDeal_tenantId_active_sortOrder_idx`\(`tenantId`, `active`, `sortOrder`\)/);
  assert.match(sql, /FOREIGN KEY \(`tenantId`\) REFERENCES `Tenant`\(`id`\) ON DELETE CASCADE/);
  // The Free plan: one per tenant, only where none exists, deterministic id within VARCHAR(191).
  assert.match(sql, /INSERT INTO `Plan` \([^)]*`key`[^)]*`interval`[^)]*\)/);
  assert.match(sql, /CONCAT\('freeplan', SUBSTRING\(SHA2\(t\.`id`, 256\), 1, 17\)\), t\.`id`, 'free', 'Free', 'free', 0, 'USD', 'month', 1, FALSE, TRUE/);
  assert.match(sql, /WHERE NOT EXISTS \(SELECT 1 FROM `Plan` p WHERE p\.`tenantId` = t\.`id` AND p\.`key` = 'free'\);/);
  assert.ok(sql.includes('"aiActionsPerDay":25'), 'the limits as first deployed (updated by 20261208120000_free_plan_unlimited_ai)');
  // Every INSERT and UPDATE is guarded; the UPDATEs touch only unedited built-in rows.
  for (const stmt of sql.split(/;\n/).filter((s) => /^\s*(INSERT|UPDATE)/m.test(s))) {
    assert.ok(/NOT EXISTS|`isDefault` = TRUE/.test(stmt), `guarded: ${stmt.slice(0, 80)}`);
  }
  const updates = [...sql.matchAll(/WHERE `key` = '(\w+)' AND `lang` = '(\w+)' AND `builtIn` = TRUE AND `isDefault` = TRUE;/g)].map((m) => `${m[1]}/${m[2]}`);
  assert.deepEqual(updates, ['trial_ending/en', 'trial_ending/es', 'trial_ended/en', 'trial_ended/es', 'locks_tomorrow/en', 'locks_tomorrow/es']);
  // The schema says the same thing as the SQL.
  const schema = fs.readFileSync(path.join(__dirname, '..', 'prisma', 'schema.prisma'), 'utf8').replace(/\r\n/g, '\n');
  const block = (/model PartnerDeal \{([\s\S]*?)\n\}/.exec(schema) || [])[1] || '';
  for (const [col, n] of [['title', 120], ['vendor', 80], ['url', 500], ['code', 60], ['badge', 40], ['logoUrl', 500], ['description', 300]]) {
    assert.match(block, new RegExp(`\\n\\s+${col}\\s+String\\??\\s+@db\\.VarChar\\(${n}\\)`), col);
  }
  assert.match(block, /@@index\(\[tenantId, active, sortOrder\]\)/);
  assert.match(block, /onDelete: Cascade/);
  assert.match(schema, /partnerDeals\s+PartnerDeal\[\]/);
});

// Black Friday 2026: Plan.saleCap / saleStartsAt / saleEndsAt and one Payment index (src/plans/sales.js).
// Named before 20261120120000_free_plan_partner_deals (feat/free-plan-server) so both branches can merge in
// either order; the two touch different tables and do not depend on each other.
test('the Black Friday migration only adds three NULL Plan columns and one Payment index', () => {
  const name = '20261120110000_black_friday_lifetime_sales';
  const sql = read(name);
  const stmts = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.ok(!/\bDROP\b|\bRENAME\b|\bMODIFY\b|\bCHANGE\s+COLUMN\b|^\s*(UPDATE|DELETE|TRUNCATE|INSERT)\b|CREATE TABLE/im.test(stmts), 'additive only');
  const added = [...stmts.matchAll(/ADD COLUMN `(\w+)` ([^,;]+)/g)];
  assert.deepEqual(added.map((m) => m[1]), ['saleCap', 'saleStartsAt', 'saleEndsAt']);
  for (const [, col, def] of added) assert.ok(/\bNULL\b/.test(def) && !/NOT NULL/.test(def), `${col}: ${def}`);
  assert.match(stmts, /^ALTER TABLE `Plan` ADD COLUMN/m);
  assert.match(stmts, /CREATE INDEX `Payment_tenantId_plan_status_idx` ON `Payment`\(`tenantId`, `plan`, `status`\);/);
  const dirs = migrationDirs();
  assert.ok(dirs.indexOf(name) > dirs.indexOf('20261119120000_accounts_google_mobile_web'), 'after the accounts one');
  const schema = fs.readFileSync(path.join(__dirname, '..', 'prisma', 'schema.prisma'), 'utf8');
  assert.match(schema, /saleCap\s+Int\?/);
  assert.match(schema, /saleStartsAt\s+DateTime\?/);
  assert.match(schema, /@@index\(\[tenantId, plan, status\]\)/);
});

// Cloud sync phase 1: four new tables of its own, nothing else, re-runnable, and the schema matches.
test('the cloud sync migration only creates its four tables, re-runnably, newest', () => {
  const name = '20261125120000_cloud_sync_p1';
  const sql = read(name);
  const stmts = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.ok(!/\bDROP\b|\bRENAME\b|\bMODIFY\b|\bCHANGE\s+COLUMN\b|\bALTER\s+TABLE\b|^\s*(UPDATE|DELETE|TRUNCATE|INSERT)\b/im.test(stmts), 'additive only');
  assert.deepEqual([...sql.matchAll(/CREATE TABLE (IF NOT EXISTS )?`(\w+)`/g)].map((m) => [m[1], m[2]]),
    ['SyncWorkspace', 'SyncDevice', 'SyncRecord', 'SyncEnrolment'].map((t) => ['IF NOT EXISTS ', t]));
  assert.match(sql, /UNIQUE INDEX `SyncWorkspace_customerId_key`\(`customerId`\)/);
  assert.match(sql, /UNIQUE INDEX `SyncDevice_workspaceId_tag_key`\(`workspaceId`, `tag`\)/);
  assert.match(sql, /UNIQUE INDEX `SyncRecord_workspaceId_rid_key`\(`workspaceId`, `rid`\)/);
  assert.match(sql, /INDEX `SyncRecord_workspaceId_seq_idx`\(`workspaceId`, `seq`\)/);
  assert.match(sql, /`body` LONGBLOB NOT NULL/);
  const dirs = migrationDirs();
  assert.equal(dirs.filter((d) => d < '20261208').pop(), name, 'the newest migration of its batch');
  const schema = fs.readFileSync(path.join(__dirname, '..', 'prisma', 'schema.prisma'), 'utf8').replace(/\r\n/g, '\n');
  for (const m of ['SyncWorkspace', 'SyncDevice', 'SyncRecord', 'SyncEnrolment']) assert.match(schema, new RegExp(`model ${m} \\{`), m);
  assert.match(schema, /body\s+Bytes\s+@db\.LongBlob/);
});

// 8 Dec 2026: every plan gets all SoftGlaze AI tools, so the Free plan row loses its 25 AI actions a day.
test('the unlimited AI migration only updates the built-in Free plan row, re-runnably, and is the newest', () => {
  const name = '20261208120000_free_plan_unlimited_ai';
  const sql = read(name);
  const stmts = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.ok(!/\bDROP\b|\bRENAME\b|\bALTER\b|\bDELETE\b|\bTRUNCATE\b|\bINSERT\b/i.test(stmts), 'data update only');
  assert.equal([...stmts.matchAll(/^UPDATE `Plan`/gm)].length, 2);
  assert.match(stmts, /`key` = 'free' AND `tier` = 'free' AND JSON_EXTRACT\(`limits`, '\$\.aiActionsPerDay'\) = 25/, 'only a row still at the built-in 25');
  assert.match(stmts, /JSON_SET\(`limits`, '\$\.aiActionsPerDay', JSON_EXTRACT\('null', '\$'\)\)/);
  assert.ok(!/AS JSON/i.test(stmts), 'no CAST(.. AS JSON): MySQL only, fails on MariaDB (production)');
  assert.match(stmts, /'"25 AI actions per day"', '"Unlimited AI actions"'/);
  const dirs = migrationDirs();
  assert.equal(dirs.filter((d) => d < '20261209').pop(), name, 'the newest migration of its batch (the affiliate program one, 9 December, comes after it)');
});

// 9 Dec 2026, affiliate program: eight new tables and one NULL column, plain SQL for MySQL 8 and MariaDB 12.
test('the affiliate program migration only creates its eight tables and one NULL column, in SQL that MariaDB 12 runs as well as MySQL', () => {
  const name = '20261209120000_affiliate_program';
  const sql = read(name);
  const stmts = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.ok(!/\bDROP\b|\bRENAME\b|\bMODIFY\b|\bCHANGE\s+COLUMN\b|^\s*(UPDATE|DELETE|TRUNCATE|INSERT)\b/im.test(stmts), 'additive only, no data written');
  // MariaDB 12 (production) has no CAST(.. AS JSON) and MySQL has no ADD COLUMN IF NOT EXISTS: neither is used, nor any JSON function.
  assert.ok(!/AS\s+JSON/i.test(stmts), 'no CAST(.. AS JSON): MySQL only, fails on MariaDB');
  assert.ok(!/JSON_[A-Z_]+\s*\(|->>?|\bJSON_TABLE\b/i.test(stmts), 'no JSON functions or operators');
  assert.ok(!/ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS|ADD\s+(CONSTRAINT|INDEX)\s+IF\s+NOT\s+EXISTS|DROP\s+.*IF\s+EXISTS/i.test(stmts), 'no MariaDB-only IF [NOT] EXISTS on columns or indexes');
  assert.ok(!/\bGENERATED\b|\bVIRTUAL\b|\bINVISIBLE\b|\bCHECK\s*\(|\bRETURNING\b|\bUUID\b|\bDEFAULT\s*\(/i.test(stmts), 'no generated columns, CHECK, UUID type or expression defaults (they differ between the two servers)');
  assert.deepEqual([...sql.matchAll(/CREATE TABLE IF NOT EXISTS `(\w+)`/g)].map((m) => m[1]),
    ['AffiliateAccount', 'AffiliateClick', 'AffiliateDownload', 'Referral', 'Commission', 'Payout', 'PayoutItem', 'AffiliateFlag']);
  assert.ok(!/CREATE TABLE `/.test(sql), 'every CREATE TABLE can run twice');
  assert.deepEqual([...stmts.matchAll(/ALTER TABLE `(\w+)` ADD COLUMN `(\w+)` ([^;]+);/g)].map((m) => [m[1], m[2], m[3]]), [['AuthState', 'refCode', 'VARCHAR(60) NULL']]);
  // The other ALTER TABLEs only add the tenant foreign key of the new tables.
  const fks = [...stmts.matchAll(/ALTER TABLE `(\w+)` ADD CONSTRAINT `\w+_tenantId_fkey` FOREIGN KEY \(`tenantId`\) REFERENCES `Tenant`\(`id`\) ON DELETE CASCADE ON UPDATE CASCADE;/g)].map((m) => m[1]);
  assert.equal(fks.length, 8);
  assert.equal([...stmts.matchAll(/ALTER TABLE/g)].length, 9);
  // Money is integer cents, the idempotency key and one-referral-per-customer are unique indexes, and no secret is in the clear.
  assert.match(sql, /`amountCents` INTEGER NOT NULL,/);
  assert.match(sql, /UNIQUE INDEX `Commission_tenantId_sourceKey_key`\(`tenantId`, `sourceKey`\)/);
  assert.match(sql, /UNIQUE INDEX `Referral_tenantId_customerId_key`\(`tenantId`, `customerId`\)/);
  assert.match(sql, /UNIQUE INDEX `AffiliateAccount_tenantId_code_key`\(`tenantId`, `code`\)/);
  assert.match(sql, /UNIQUE INDEX `PayoutItem_commissionId_key`\(`commissionId`\)/);
  assert.match(sql, /`payoutSealed` TEXT NULL/);
  assert.match(sql, /`destinationSealed` TEXT NOT NULL/);
  assert.ok(!/`(address|wallet|uid|details|ip)` /.test(sql), 'no clear payout details or IP column (ipHash only)');
  // Unique index keys stay under InnoDB's 3072 bytes (utf8mb4 = 4 bytes a character): tenantId(191) + sourceKey(120).
  assert.ok((191 + 120) * 4 <= 3072);
  const dirs = migrationDirs();
  assert.ok(dirs.indexOf(name) >= 0 && dirs.indexOf(name) < dirs.length, 'present, and later migrations may follow');
  // The schema says the same thing as the SQL.
  const schema = fs.readFileSync(path.join(__dirname, '..', 'prisma', 'schema.prisma'), 'utf8').replace(/\r\n/g, '\n');
  for (const m of ['AffiliateAccount', 'AffiliateClick', 'AffiliateDownload', 'Referral', 'Commission', 'Payout', 'PayoutItem', 'AffiliateFlag']) assert.match(schema, new RegExp(`model ${m} \{`), m);
  assert.match(schema, /@@unique\(\[tenantId, sourceKey\]\)/);
  assert.match(schema, /refCode\s+String\?\s+@db\.VarChar\(60\)/);
});

// Every migration file, old and new, must run on MariaDB 12: CAST(.. AS JSON) is the one MySQL-only spelling that bit production (see 154524b).
test('no migration uses CAST(.. AS JSON) (MariaDB 12 production has no such cast)', () => {
  for (const d of migrationDirs()) {
    const stmts = read(d).split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
    assert.ok(!/CAST\s*\([^)]*AS\s+JSON\s*\)/i.test(stmts), d);
  }
});
