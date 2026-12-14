-- Social Publisher connect relay (15 Dec 2026): one new table, SocialConnect. Additive only: nothing is dropped,
-- renamed or changed, no existing table is altered except the foreign key that points at Tenant. Plain SQL for
-- MySQL 8 and MariaDB 12. CREATE TABLE can run twice; the ADD CONSTRAINT line cannot (Prisma records the migration as
-- applied). Rows live at most 5 minutes (the server deletes them on use and on the next connect after expiry).
-- Rollback = redeploy the previous build; the table can stay.

-- CreateTable
CREATE TABLE IF NOT EXISTS `SocialConnect` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(191) NOT NULL,
    `installId` VARCHAR(191) NOT NULL,
    `platform` VARCHAR(20) NOT NULL,
    `variant` VARCHAR(20) NULL,
    `stateHash` VARCHAR(64) NOT NULL,
    `appChallenge` VARCHAR(64) NOT NULL,
    `appState` VARCHAR(128) NOT NULL,
    `appRedirect` VARCHAR(100) NOT NULL,
    `handoffHash` VARCHAR(64) NULL,
    `resultSealed` TEXT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `claimedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `SocialConnect_stateHash_key`(`stateHash`),
    UNIQUE INDEX `SocialConnect_handoffHash_key`(`handoffHash`),
    INDEX `SocialConnect_tenantId_installId_idx`(`tenantId`, `installId`),
    INDEX `SocialConnect_expiresAt_idx`(`expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `SocialConnect` ADD CONSTRAINT `SocialConnect_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
