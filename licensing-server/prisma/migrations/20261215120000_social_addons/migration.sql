-- Social Publisher add-on (15 Dec 2026): two new tables (Addon, AddonGrant) and the default Social Publisher offers.
-- Additive only: nothing is dropped, renamed or changed, no existing table is altered. Plain SQL for MySQL 8 and
-- MariaDB 12. The CREATE TABLE and INSERT statements can run twice; the ADD CONSTRAINT lines cannot (Prisma records the
-- migration as applied). The previous build keeps running on this schema (it never reads the new tables).
-- Rollback = redeploy the previous build.
-- Default prices (US$ per month 19 / 49 / 99, yearly = 10 x monthly) are starting points; change them in the admin
-- (PATCH /v1/admin/addons/:key). src/addons/service.js ensureAddons seeds the same rows for new tenants.

-- CreateTable
CREATE TABLE IF NOT EXISTS `Addon` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(191) NOT NULL,
    `key` VARCHAR(60) NOT NULL,
    `kind` VARCHAR(30) NOT NULL DEFAULT 'social',
    `name` VARCHAR(120) NOT NULL,
    `maxAccounts` INTEGER NULL,
    `amount` INTEGER NOT NULL,
    `currency` VARCHAR(3) NOT NULL DEFAULT 'USD',
    `interval` VARCHAR(10) NOT NULL DEFAULT 'month',
    `months` INTEGER NOT NULL DEFAULT 1,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `sortOrder` INTEGER NOT NULL DEFAULT 0,
    `description` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `Addon_tenantId_key_key`(`tenantId`, `key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE IF NOT EXISTS `AddonGrant` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(191) NOT NULL,
    `installId` VARCHAR(191) NOT NULL,
    `addonKey` VARCHAR(60) NOT NULL,
    `kind` VARCHAR(30) NOT NULL DEFAULT 'social',
    `maxAccounts` INTEGER NULL,
    `status` VARCHAR(12) NOT NULL DEFAULT 'active',
    `currentPeriodEnd` DATETIME(3) NOT NULL,
    `providerRef` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AddonGrant_tenantId_installId_idx`(`tenantId`, `installId`),
    INDEX `AddonGrant_tenantId_providerRef_idx`(`tenantId`, `providerRef`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Addon` ADD CONSTRAINT `Addon_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AddonGrant` ADD CONSTRAINT `AddonGrant_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- Default offers for every tenant that does not have them yet (price in cents; yearly = 10 x monthly).
INSERT INTO `Addon` (`id`, `tenantId`, `key`, `kind`, `name`, `maxAccounts`, `amount`, `currency`, `interval`, `months`, `active`, `sortOrder`, `createdAt`, `updatedAt`)
SELECT CONCAT('addon', SUBSTRING(SHA2(CONCAT(t.`id`, d.`k`), 256), 1, 20)), t.`id`, d.`k`, 'social', d.`n`, d.`m`, d.`a`, 'USD', d.`i`, d.`mo`, TRUE, d.`s`, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)
FROM `Tenant` t
JOIN (
  SELECT 'social-25' AS `k`, 'Social Publisher 25' AS `n`, 25 AS `m`, 1900 AS `a`, 'month' AS `i`, 1 AS `mo`, 10 AS `s`
  UNION ALL SELECT 'social-25-yearly', 'Social Publisher 25 (yearly)', 25, 19000, 'year', 12, 11
  UNION ALL SELECT 'social-100', 'Social Publisher 100', 100, 4900, 'month', 1, 20
  UNION ALL SELECT 'social-100-yearly', 'Social Publisher 100 (yearly)', 100, 49000, 'year', 12, 21
  UNION ALL SELECT 'social-unlimited', 'Social Publisher Unlimited', NULL, 9900, 'month', 1, 30
  UNION ALL SELECT 'social-unlimited-yearly', 'Social Publisher Unlimited (yearly)', NULL, 99000, 'year', 12, 31
) d
WHERE NOT EXISTS (SELECT 1 FROM `Addon` a WHERE a.`tenantId` = t.`id` AND a.`key` = d.`k`);
