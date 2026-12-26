-- Log suhu lemari, kelembapan, berat, dan estimasi sisa gas (topik env).
-- Dibuat manual agar selaras dengan schema.prisma; jalankan `npx prisma migrate deploy`.

CREATE TABLE `environment_readings` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `temperatureC` DOUBLE NULL,
    `humidity` DOUBLE NULL,
    `weightKg` DOUBLE NULL,
    `gasPct` DOUBLE NULL,
    `gasKg` DOUBLE NULL,
    `stable` BOOLEAN NULL,
    `recordedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `environment_readings_recordedAt_idx`(`recordedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
