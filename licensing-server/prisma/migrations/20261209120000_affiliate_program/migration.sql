-- Affiliate program (8 Dec 2026): eight new tables (AffiliateAccount, AffiliateClick, AffiliateDownload, Referral,
-- Commission, Payout, PayoutItem, AffiliateFlag) and one NULL column (AuthState.refCode: the referral code a browser
-- sign-in started with). Additive only: nothing is dropped, renamed, changed or backfilled, no row is read or written.
-- Plain SQL that runs on MySQL 8 and on MariaDB 12 (production): no CAST(.. AS JSON), no JSON functions, no
-- ADD COLUMN IF NOT EXISTS (MySQL does not know it). The CREATE TABLE statements can run twice; the one ALTER TABLE
-- cannot (Prisma records the migration as applied). The previous build keeps running on this schema (it never reads
-- the new tables or the column). Rollback = redeploy the previous build; the empty tables are then unused.
-- Generated with: prisma migrate diff --from-schema-datamodel <previous schema> --to-schema-datamodel prisma/schema.prisma --script

-- AlterTable
ALTER TABLE `AuthState` ADD COLUMN `refCode` VARCHAR(60) NULL;

-- CreateTable
CREATE TABLE IF NOT EXISTS `AffiliateAccount` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(191) NOT NULL,
    `customerId` VARCHAR(40) NOT NULL,
    `code` VARCHAR(24) NOT NULL,
    `codeEdits` INTEGER NOT NULL DEFAULT 0,
    `status` VARCHAR(12) NOT NULL DEFAULT 'pending',
    `displayName` VARCHAR(120) NULL,
    `website` VARCHAR(300) NULL,
    `channels` JSON NULL,
    `audience` VARCHAR(1000) NULL,
    `howPromote` TEXT NULL,
    `termsAcceptedAt` DATETIME(3) NULL,
    `rateBps` INTEGER NULL,
    `payoutMethod` VARCHAR(20) NULL,
    `payoutSealed` TEXT NULL,
    `payoutMask` VARCHAR(80) NULL,
    `payoutChangedAt` DATETIME(3) NULL,
    `appliedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `decidedAt` DATETIME(3) NULL,
    `decidedBy` VARCHAR(160) NULL,
    `decisionNote` VARCHAR(500) NULL,
    `suspendedAt` DATETIME(3) NULL,
    `adminNote` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AffiliateAccount_tenantId_status_idx`(`tenantId`, `status`),
    UNIQUE INDEX `AffiliateAccount_tenantId_customerId_key`(`tenantId`, `customerId`),
    UNIQUE INDEX `AffiliateAccount_tenantId_code_key`(`tenantId`, `code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE IF NOT EXISTS `AffiliateClick` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(191) NOT NULL,
    `affiliateId` VARCHAR(40) NOT NULL,
    `page` VARCHAR(300) NULL,
    `referrer` VARCHAR(300) NULL,
    `ipHash` VARCHAR(64) NULL,
    `uaHash` VARCHAR(64) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AffiliateClick_tenantId_affiliateId_createdAt_idx`(`tenantId`, `affiliateId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE IF NOT EXISTS `AffiliateDownload` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(191) NOT NULL,
    `affiliateId` VARCHAR(40) NOT NULL,
    `clickId` VARCHAR(40) NULL,
    `ipHash` VARCHAR(64) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AffiliateDownload_tenantId_affiliateId_createdAt_idx`(`tenantId`, `affiliateId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE IF NOT EXISTS `Referral` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(191) NOT NULL,
    `affiliateId` VARCHAR(40) NOT NULL,
    `customerId` VARCHAR(40) NOT NULL,
    `clickId` VARCHAR(40) NULL,
    `source` VARCHAR(20) NOT NULL DEFAULT 'web',
    `status` VARCHAR(12) NOT NULL DEFAULT 'active',
    `blockReason` VARCHAR(40) NULL,
    `installId` VARCHAR(40) NULL,
    `attributedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `Referral_tenantId_affiliateId_idx`(`tenantId`, `affiliateId`),
    UNIQUE INDEX `Referral_tenantId_customerId_key`(`tenantId`, `customerId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE IF NOT EXISTS `Commission` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(191) NOT NULL,
    `affiliateId` VARCHAR(40) NOT NULL,
    `referralId` VARCHAR(40) NULL,
    `customerId` VARCHAR(40) NULL,
    `kind` VARCHAR(16) NOT NULL DEFAULT 'percent',
    `sourceKey` VARCHAR(120) NOT NULL,
    `paymentId` VARCHAR(40) NULL,
    `baseCents` INTEGER NOT NULL DEFAULT 0,
    `rateBps` INTEGER NULL,
    `amountCents` INTEGER NOT NULL,
    `currency` VARCHAR(3) NOT NULL DEFAULT 'USD',
    `state` VARCHAR(12) NOT NULL DEFAULT 'pending',
    `paidAt` DATETIME(3) NULL,
    `approveAt` DATETIME(3) NULL,
    `approvedAt` DATETIME(3) NULL,
    `approvedBy` VARCHAR(160) NULL,
    `reversedAt` DATETIME(3) NULL,
    `reversedBy` VARCHAR(160) NULL,
    `reverseReason` VARCHAR(300) NULL,
    `adjustsId` VARCHAR(40) NULL,
    `payoutId` VARCHAR(40) NULL,
    `note` TEXT NULL,
    `createdBy` VARCHAR(160) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `Commission_tenantId_affiliateId_state_idx`(`tenantId`, `affiliateId`, `state`),
    INDEX `Commission_tenantId_state_approveAt_idx`(`tenantId`, `state`, `approveAt`),
    INDEX `Commission_tenantId_paymentId_idx`(`tenantId`, `paymentId`),
    UNIQUE INDEX `Commission_tenantId_sourceKey_key`(`tenantId`, `sourceKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE IF NOT EXISTS `Payout` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(191) NOT NULL,
    `affiliateId` VARCHAR(40) NOT NULL,
    `batchKey` VARCHAR(40) NULL,
    `status` VARCHAR(12) NOT NULL DEFAULT 'queued',
    `method` VARCHAR(20) NOT NULL,
    `destinationSealed` TEXT NOT NULL,
    `destinationMask` VARCHAR(80) NOT NULL,
    `amountCents` INTEGER NOT NULL,
    `feeCents` INTEGER NOT NULL DEFAULT 0,
    `currency` VARCHAR(3) NOT NULL DEFAULT 'USD',
    `urgent` BOOLEAN NOT NULL DEFAULT false,
    `requestedAt` DATETIME(3) NULL,
    `paidAt` DATETIME(3) NULL,
    `reference` VARCHAR(200) NULL,
    `approvedBy` VARCHAR(160) NULL,
    `note` TEXT NULL,
    `createdBy` VARCHAR(160) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `Payout_tenantId_affiliateId_idx`(`tenantId`, `affiliateId`),
    INDEX `Payout_tenantId_status_idx`(`tenantId`, `status`),
    INDEX `Payout_tenantId_batchKey_idx`(`tenantId`, `batchKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE IF NOT EXISTS `PayoutItem` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(191) NOT NULL,
    `payoutId` VARCHAR(40) NOT NULL,
    `commissionId` VARCHAR(40) NOT NULL,
    `amountCents` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `PayoutItem_tenantId_payoutId_idx`(`tenantId`, `payoutId`),
    UNIQUE INDEX `PayoutItem_commissionId_key`(`commissionId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE IF NOT EXISTS `AffiliateFlag` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(191) NOT NULL,
    `affiliateId` VARCHAR(40) NULL,
    `referralId` VARCHAR(40) NULL,
    `customerId` VARCHAR(40) NULL,
    `type` VARCHAR(30) NOT NULL,
    `severity` VARCHAR(10) NOT NULL DEFAULT 'medium',
    `status` VARCHAR(12) NOT NULL DEFAULT 'open',
    `detail` JSON NULL,
    `note` VARCHAR(500) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `resolvedAt` DATETIME(3) NULL,
    `resolvedBy` VARCHAR(160) NULL,

    INDEX `AffiliateFlag_tenantId_status_idx`(`tenantId`, `status`),
    INDEX `AffiliateFlag_tenantId_affiliateId_status_idx`(`tenantId`, `affiliateId`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `AffiliateAccount` ADD CONSTRAINT `AffiliateAccount_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AffiliateClick` ADD CONSTRAINT `AffiliateClick_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AffiliateDownload` ADD CONSTRAINT `AffiliateDownload_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Referral` ADD CONSTRAINT `Referral_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Commission` ADD CONSTRAINT `Commission_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Payout` ADD CONSTRAINT `Payout_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PayoutItem` ADD CONSTRAINT `PayoutItem_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AffiliateFlag` ADD CONSTRAINT `AffiliateFlag_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

