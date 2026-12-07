-- Checkout recovery and exit survey (8 Dec 2026): three new tables (CheckoutRecovery, RecoverySuppression,
-- CheckoutFeedback). Additive only: nothing is dropped, renamed, changed or backfilled, no existing table is altered.
-- Plain SQL for MySQL 8 and MariaDB 12 (production): no CAST(.. AS JSON), no JSON functions. The CREATE TABLE
-- statements can run twice; the ADD CONSTRAINT lines cannot (Prisma records the migration as applied). The previous
-- build keeps running on this schema (it never reads the new tables). Rollback = redeploy the previous build.
-- Generated with: prisma migrate diff --from-schema-datamodel <previous schema> --to-schema-datamodel prisma/schema.prisma --script

-- CreateTable
CREATE TABLE IF NOT EXISTS `CheckoutRecovery` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(191) NOT NULL,
    `sessionRef` VARCHAR(120) NOT NULL,
    `customerId` VARCHAR(40) NULL,
    `emailHash` VARCHAR(40) NOT NULL,
    `email` VARCHAR(254) NULL,
    `basis` VARCHAR(12) NOT NULL,
    `plan` VARCHAR(60) NULL,
    `lang` VARCHAR(10) NULL,
    `recoveryUrl` VARCHAR(600) NULL,
    `status` VARCHAR(12) NOT NULL DEFAULT 'pending',
    `reason` VARCHAR(40) NULL,
    `sendAfter` DATETIME(3) NOT NULL,
    `sentAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `CheckoutRecovery_tenantId_status_sendAfter_idx`(`tenantId`, `status`, `sendAfter`),
    INDEX `CheckoutRecovery_tenantId_emailHash_sentAt_idx`(`tenantId`, `emailHash`, `sentAt`),
    INDEX `CheckoutRecovery_tenantId_customerId_sentAt_idx`(`tenantId`, `customerId`, `sentAt`),
    UNIQUE INDEX `CheckoutRecovery_tenantId_sessionRef_key`(`tenantId`, `sessionRef`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE IF NOT EXISTS `RecoverySuppression` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(191) NOT NULL,
    `emailHash` VARCHAR(40) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `RecoverySuppression_tenantId_emailHash_key`(`tenantId`, `emailHash`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE IF NOT EXISTS `CheckoutFeedback` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(191) NOT NULL,
    `reason` VARCHAR(24) NOT NULL,
    `text` VARCHAR(600) NULL,
    `email` VARCHAR(254) NULL,
    `plan` VARCHAR(60) NULL,
    `sessionRef` VARCHAR(120) NULL,
    `lang` VARCHAR(10) NULL,
    `ipHash` VARCHAR(64) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `CheckoutFeedback_tenantId_createdAt_idx`(`tenantId`, `createdAt`),
    INDEX `CheckoutFeedback_tenantId_reason_idx`(`tenantId`, `reason`),
    INDEX `CheckoutFeedback_ipHash_createdAt_idx`(`ipHash`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `CheckoutRecovery` ADD CONSTRAINT `CheckoutRecovery_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `RecoverySuppression` ADD CONSTRAINT `RecoverySuppression_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CheckoutFeedback` ADD CONSTRAINT `CheckoutFeedback_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

