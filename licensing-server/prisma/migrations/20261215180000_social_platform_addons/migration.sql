-- Social Publisher, one add-on per platform plus an all-in-one bundle (15 Dec 2026, owner decision).
-- Additive: two nullable columns (Addon.platforms, AddonGrant.platforms) and new Addon rows. Nothing is dropped or
-- renamed. The ADD COLUMN lines cannot run twice (Prisma records the migration as applied); the INSERT can.
-- The previous build keeps running on this schema (it never reads the new columns). Rollback = redeploy the previous build.
-- platforms = JSON array of platform ids the add-on unlocks (tiktok, instagram, youtube, facebook, x, linkedin);
-- NULL = all of them (every grant made before this migration, which came from the size tiers below).
-- The size tiers social-25 / social-100 / social-unlimited (never sold) are switched off, not deleted: a grant that
-- still points at one keeps working and unlocks every platform.
-- Prices (cents, USD): each platform 100 per month / 1000 per year; the bundle 500 / 5000 (the six minus 1 dollar).
-- Change them in the admin (PATCH /v1/admin/addons/:key). src/addons/service.js ensureAddons seeds the same rows for new tenants.

ALTER TABLE `Addon` ADD COLUMN `platforms` JSON NULL;
ALTER TABLE `AddonGrant` ADD COLUMN `platforms` JSON NULL;

UPDATE `Addon` SET `active` = FALSE, `updatedAt` = CURRENT_TIMESTAMP(3)
WHERE `key` IN ('social-25', 'social-25-yearly', 'social-100', 'social-100-yearly', 'social-unlimited', 'social-unlimited-yearly');

INSERT INTO `Addon` (`id`, `tenantId`, `key`, `kind`, `name`, `maxAccounts`, `platforms`, `amount`, `currency`, `interval`, `months`, `active`, `sortOrder`, `createdAt`, `updatedAt`)
SELECT CONCAT('addon', SUBSTRING(SHA2(CONCAT(t.`id`, d.`k`), 256), 1, 20)), t.`id`, d.`k`, 'social', d.`n`, NULL,
  CASE WHEN d.`p` = 'all' THEN JSON_ARRAY('tiktok', 'instagram', 'youtube', 'facebook', 'x', 'linkedin') ELSE JSON_ARRAY(d.`p`) END,
  d.`a`, 'USD', d.`i`, d.`mo`, TRUE, d.`s`, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)
FROM `Tenant` t
JOIN (
  SELECT 'social-bundle' AS `k`, 'Social Publisher: all-in-one' AS `n`, 'all' AS `p`, 500 AS `a`, 'month' AS `i`, 1 AS `mo`, 10 AS `s`
  UNION ALL SELECT 'social-bundle-yearly', 'Social Publisher: all-in-one (yearly)', 'all', 5000, 'year', 12, 11
  UNION ALL SELECT 'social-tiktok', 'TikTok Auto Poster', 'tiktok', 100, 'month', 1, 20
  UNION ALL SELECT 'social-tiktok-yearly', 'TikTok Auto Poster (yearly)', 'tiktok', 1000, 'year', 12, 21
  UNION ALL SELECT 'social-instagram', 'Instagram Auto Poster', 'instagram', 100, 'month', 1, 30
  UNION ALL SELECT 'social-instagram-yearly', 'Instagram Auto Poster (yearly)', 'instagram', 1000, 'year', 12, 31
  UNION ALL SELECT 'social-youtube', 'YouTube Uploader', 'youtube', 100, 'month', 1, 40
  UNION ALL SELECT 'social-youtube-yearly', 'YouTube Uploader (yearly)', 'youtube', 1000, 'year', 12, 41
  UNION ALL SELECT 'social-facebook', 'Facebook Page Poster', 'facebook', 100, 'month', 1, 50
  UNION ALL SELECT 'social-facebook-yearly', 'Facebook Page Poster (yearly)', 'facebook', 1000, 'year', 12, 51
  UNION ALL SELECT 'social-x', 'X Poster', 'x', 100, 'month', 1, 60
  UNION ALL SELECT 'social-x-yearly', 'X Poster (yearly)', 'x', 1000, 'year', 12, 61
  UNION ALL SELECT 'social-linkedin', 'LinkedIn Poster', 'linkedin', 100, 'month', 1, 70
  UNION ALL SELECT 'social-linkedin-yearly', 'LinkedIn Poster (yearly)', 'linkedin', 1000, 'year', 12, 71
) d
WHERE NOT EXISTS (SELECT 1 FROM `Addon` a WHERE a.`tenantId` = t.`id` AND a.`key` = d.`k`);
