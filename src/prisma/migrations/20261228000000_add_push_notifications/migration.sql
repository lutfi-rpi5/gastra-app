-- Notifikasi Web Push: pengaturan pengiriman + langganan browser.
ALTER TABLE `app_settings`
    ADD COLUMN `pushAlertsEnabled` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `pushRepeatEnabled` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `pushRepeatIntervalMin` INTEGER NOT NULL DEFAULT 5;

CREATE TABLE `push_subscriptions` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `endpointHash` VARCHAR(64) NOT NULL,
    `endpoint` TEXT NOT NULL,
    `p256dh` VARCHAR(255) NOT NULL,
    `auth` VARCHAR(255) NOT NULL,
    `userAgent` VARCHAR(255) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `push_subscriptions_endpointHash_key`(`endpointHash`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
