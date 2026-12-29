-- Interval pengulangan notifikasi Web Push disimpan dalam detik.
-- Nilai lama dalam menit dikonversi ke detik agar perilaku berjalan tetap sama.
ALTER TABLE `app_settings`
  CHANGE COLUMN `pushRepeatIntervalMin` `pushRepeatIntervalSec` INTEGER NOT NULL DEFAULT 300;

UPDATE `app_settings`
  SET `pushRepeatIntervalSec` = LEAST(86400, GREATEST(1, `pushRepeatIntervalSec` * 60));
