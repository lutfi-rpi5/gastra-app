/* Logger persisten.
 * - Berjalan sebagai timer global di proses server, TIDAK terikat sesi login.
 * - Sumber kebenaran: tabel AppSetting (id=1). Dibaca ulang tiap tick agar
 *   perubahan via Settings langsung berlaku dan survive restart server.
 * - Menyimpan snapshot deviceState tiap `logIntervalSec` detik hanya jika
 *   loggerEnabled=true: kadar gas ke sensor_readings dan suhu/kelembapan/
 *   berat/estimasi gas ke environment_readings.
 * - Data hanya ditulis bila masih segar (isDataFresh/isEnvFresh). Tanpa cek
 *   ini nilai terakhir di memori akan ditulis berulang saat perangkat mati
 *   sehingga chart menampilkan garis datar palsu, bukan gap.
 */
const env = require('../config/env');
const { getPrisma } = require('../config/db');
const deviceState = require('./deviceState');

let timer = null;
let cached = {
  loggerEnabled: env.loggerDefaultEnabled,
  logIntervalSec: env.loggerDefaultIntervalSec,
  // Ambang default pabrik — sama dengan default kolom DB dan config.h firmware.
  warnPpm: 1000,
  dangerPpm: 2000,
  pushAlertsEnabled: true,
  pushRepeatEnabled: true,
  pushRepeatIntervalSec: 300,
};
let lastIntervalSec = null;

function withTimeout(promise, ms, label) {
  let t = null;
  const timeout = new Promise((_, reject) => {
    t = setTimeout(() => reject(new Error(label + ' timeout')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
}

function finiteOrNull(value) {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

async function loadSetting() {
  try {
    const prisma = getPrisma();
    let row = await withTimeout(
      prisma.appSetting.findUnique({ where: { id: 1 } }),
      5000,
      'baca AppSetting'
    );
    if (!row) {
      row = await withTimeout(
        prisma.appSetting.create({
          data: {
            id: 1,
            loggerEnabled: env.loggerDefaultEnabled,
            logIntervalSec: env.loggerDefaultIntervalSec,
          },
        }),
        5000,
        'buat AppSetting'
      );
    }
    const warnPpm = Number(row.warnPpm);
    const dangerPpm = Number(row.dangerPpm);
    const repeatSec = parseInt(row.pushRepeatIntervalSec, 10);
    cached = {
      loggerEnabled: !!row.loggerEnabled,
      logIntervalSec: row.logIntervalSec,
      warnPpm: Number.isFinite(warnPpm) && warnPpm > 0 ? warnPpm : 1000,
      dangerPpm: Number.isFinite(dangerPpm) && dangerPpm > 0 ? dangerPpm : 2000,
      pushAlertsEnabled: row.pushAlertsEnabled !== false,
      pushRepeatEnabled: row.pushRepeatEnabled !== false,
      pushRepeatIntervalSec: Number.isFinite(repeatSec) ? Math.min(86400, Math.max(1, repeatSec)) : 300,
    };
  } catch (e) {
    const short = String(e.message || e).split('\n').slice(-1)[0];
    console.error('[logger] DB tidak terjangkau, pakai cache:', short);
  }
  return cached;
}

async function getCachedSetting() {
  return cached;
}

async function tick(io) {
  await loadSetting();

  // Sesuaikan ulang timer jika interval diubah user tanpa restart.
  if (cached.logIntervalSec !== lastIntervalSec && timer) {
    clearInterval(timer);
    timer = setInterval(() => tick(io), cached.logIntervalSec * 1000);
    lastIntervalSec = cached.logIntervalSec;
    console.log(`[logger] interval diubah ke ${cached.logIntervalSec}s`);
  }

  // Kabarkan status logger tiap tick — termasuk saat nonaktif — supaya sidebar
  // semua klien selalu menampilkan keadaan logger terkini (bukan basi).
  if (io) {
    try {
      io.emit('logger:tick', {
        loggerEnabled: cached.loggerEnabled,
        logIntervalSec: cached.logIntervalSec,
      });
    } catch (_e) { /* abaikan */ }
  }

  if (!cached.loggerEnabled) return;

  const prisma = getPrisma();
  const now = new Date();
  const writes = [];

  // Kadar gas: hanya saat topik data masih segar.
  if (deviceState.isDataFresh() && deviceState.state.ppm !== null) {
    writes.push(
      prisma.sensorReading.create({
        data: {
          ppm: deviceState.state.ppm,
          status: deviceState.state.status,
          recordedAt: now,
        },
      })
    );
  }

  // Lingkungan & timbangan: hanya saat topik env masih segar dan ada minimal
  // satu nilai numerik valid (suhu/kelembapan/berat/estimasi gas).
  if (deviceState.isEnvFresh()) {
    const s = deviceState.state;
    const data = {
      temperatureC: finiteOrNull(s.temperatureC),
      humidity: finiteOrNull(s.humidityPercent),
      weightKg: finiteOrNull(s.weightKg),
      gasPct: finiteOrNull(s.gasPercent),
      gasKg: finiteOrNull(s.gasKg),
      stable: typeof s.scaleStable === 'boolean' ? s.scaleStable : null,
      recordedAt: now,
    };
    const hasNumericValue = ['temperatureC', 'humidity', 'weightKg', 'gasPct', 'gasKg'].some(
      (key) => data[key] !== null
    );
    if (hasNumericValue) {
      writes.push(prisma.environmentReading.create({ data }));
    }
  }

  if (writes.length === 0) return;
  try {
    await withTimeout(Promise.all(writes), 5000, 'simpan reading');
  } catch (e) {
    console.error('[logger] gagal simpan:', e.message);
  }
}

async function startLogger(io) {
  await loadSetting();
  lastIntervalSec = cached.logIntervalSec;
  console.log(
    `[logger] ${cached.loggerEnabled ? 'AKTIF' : 'NONAKTIF'} — interval ${cached.logIntervalSec}s (dari DB)`
  );
  timer = setInterval(() => tick(io), cached.logIntervalSec * 1000);
  return { getCachedSetting, loadSetting };
}

/* Skala maksimum gauge dashboard mengikuti ambang BAHAYA: 1,5x ambang (agar
 * jarum tidak menempel di ujung tepat saat BAHAYA), dibulatkan ke ratusan,
 * dan tidak pernah lebih kecil dari skala bawaan (env.gaugeMax). */
function gaugeMaxFor(dangerPpm) {
  const danger = Number(dangerPpm);
  const base = Number.isFinite(danger) && danger > 0 ? danger : 2000;
  return Math.max(env.gaugeMax, Math.ceil((base * 1.5) / 100) * 100);
}

module.exports = { startLogger, loadSetting, getCachedSetting, gaugeMaxFor };
