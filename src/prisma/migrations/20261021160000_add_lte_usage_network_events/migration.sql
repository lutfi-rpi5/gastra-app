-- Pemakaian LTE harian dan riwayat jaringan.
-- Dibuat manual agar selaras dengan schema.prisma; jalankan `npx prisma migrate deploy`.

CREATE TABLE `lte_usage_daily` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `deviceId` VARCHAR(64) NOT NULL,
    `day` VARCHAR(10) NOT NULL,
    `bytes` BIGINT NOT NULL DEFAULT 0,
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `lte_usage_daily_deviceId_day_key`(`deviceId`, `day`),
    INDEX `lte_usage_daily_day_idx`(`day`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `network_events` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `deviceId` VARCHAR(64) NOT NULL,
    `net` VARCHAR(8) NOT NULL,
    `reason` VARCHAR(64) NULL,
    `changedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `network_events_deviceId_changedAt_idx`(`deviceId`, `changedAt`),
    INDEX `network_events_changedAt_idx`(`changedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
