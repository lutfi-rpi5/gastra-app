const { getPrisma } = require('../config/db');
const deviceState = require('../services/deviceState');
const loggerService = require('../services/logger.service');
const historyService = require('../services/history.service');
const envHistoryService = require('../services/envHistory.service');
const combinedHistoryService = require('../services/combinedHistory.service');
const pushService = require('../services/push.service');
const mqttService = require('../services/mqtt.service');
const lteUsageService = require('../services/lteUsage.service');
const networkEventService = require('../services/networkEvent.service');

async function getLive(_req, res) {
  const setting = await loggerService.loadSetting();
  return res.json({ ok: true, data: { ...deviceState.snapshot(), logger: setting } });
}

async function getDeviceStatus(_req, res) {
  const s = deviceState.snapshot();
  return res.json({
    ok: true,
    data: { online: s.online, lastSeen: s.lastSeen, net: s.net, sensorFault: s.sensorFault, lteState: s.lteState },
  });
}

async function getLteUsage(req, res) {
  const requested = String(req.query.period || 'daily').toLowerCase();
  const period = ['daily', 'weekly', 'monthly'].includes(requested) ? requested : 'daily';
  try {
    const [data, totalBytes] = await Promise.all([
      lteUsageService.getUsage(period),
      lteUsageService.getTotalBytes(),
    ]);
    return res.json({ ok: true, data: { ...data, totalBytes } });
  } catch (e) {
    console.error('[api] usage LTE gagal:', e.message);
    return res.status(500).json({ ok: false, message: 'Gagal memuat pemakaian data LTE.' });
  }
}

async function getNetworkTimeline(req, res) {
  const range = ['24h', '7d', '30d'].includes(String(req.query.range)) ? String(req.query.range) : '24h';
  const parse = (v) => (v ? new Date(v) : null);
  const from = parse(req.query.from);
  const to = parse(req.query.to);
  if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) {
    return res.status(400).json({ ok: false, message: 'Format waktu tidak valid.' });
  }
  try {
    const data = await networkEventService.getTimeline({ range, from, to });
    return res.json({ ok: true, data });
  } catch (e) {
    console.error('[api] timeline jaringan gagal:', e.message);
    return res.status(500).json({ ok: false, message: 'Gagal memuat timeline jaringan.' });
  }
}

function parseRange(q) {
  const now = new Date();
  let to = q.to ? new Date(q.to) : now;
  let from = q.from ? new Date(q.from) : new Date(now.getTime() - 24 * 3600 * 1000);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return { error: 'Format waktu tidak valid.' };
  if (from > to) [from, to] = [to, from];
  // Batas maksimal 366 hari agar query tetap ringan (data disimpan selamanya).
  const maxSpan = 366 * 24 * 3600 * 1000;
  if (to - from > maxSpan) from = new Date(to.getTime() - maxSpan);
  return { from, to };
}

async function getHistory(req, res) {
  const { from, to, error } = parseRange(req.query);
  if (error) return res.status(400).json({ ok: false, message: error });
  const bucket = req.query.bucket || 'auto';
  try {
    const result = await historyService.queryHistory({ from, to, bucket });
    return res.json({ ok: true, data: result });
  } catch (e) {
    console.error('[api] history gagal:', e.message);
    return res.status(500).json({ ok: false, message: 'Gagal memuat riwayat.' });
  }
}

async function getEnvHistory(req, res) {
  const { from, to, error } = parseRange(req.query);
  if (error) return res.status(400).json({ ok: false, message: error });
  const bucket = req.query.bucket || 'auto';
  try {
    const result = await envHistoryService.queryEnvHistory({ from, to, bucket });
    return res.json({ ok: true, data: result });
  } catch (e) {
    console.error('[api] env history gagal:', e.message);
    return res.status(500).json({ ok: false, message: 'Gagal memuat riwayat lingkungan.' });
  }
}

async function getEnvHistoryTable(req, res) {
  const { from, to, error } = parseRange(req.query);
  if (error) return res.status(400).json({ ok: false, message: error });
  const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
  const perPage = Math.min(100, Math.max(10, parseInt(req.query.perPage || '20', 10) || 20));
  try {
    const prisma = getPrisma();
    const where = { recordedAt: { gte: from, lte: to } };
    const [total, rows] = await Promise.all([
      prisma.environmentReading.count({ where }),
      prisma.environmentReading.findMany({
        where,
        orderBy: { recordedAt: 'desc' },
        skip: (page - 1) * perPage,
        take: perPage,
      }),
    ]);
    return res.json({
      ok: true,
      data: {
        rows: rows.map((r) => ({
          id: r.id.toString(),
          temperatureC: r.temperatureC,
          humidity: r.humidity,
          weightKg: r.weightKg,
          gasPct: r.gasPct,
          gasKg: r.gasKg,
          stable: r.stable,
          recordedAt: r.recordedAt.toISOString(),
        })),
        page,
        perPage,
        total,
        totalPages: Math.max(1, Math.ceil(total / perPage)),
      },
    });
  } catch (e) {
    console.error('[api] tabel env gagal:', e.message);
    return res.status(500).json({ ok: false, message: 'Gagal memuat log lingkungan.' });
  }
}

async function getTrendHistory(req, res) {
  const { from, to, error } = parseRange(req.query);
  if (error) return res.status(400).json({ ok: false, message: error });
  const bucket = req.query.bucket || 'auto';
  try {
    const result = await combinedHistoryService.queryTrend({ from, to, bucket });
    return res.json({ ok: true, data: result });
  } catch (e) {
    console.error('[api] trend history gagal:', e.message);
    return res.status(500).json({ ok: false, message: 'Gagal memuat tren historis.' });
  }
}

async function getDatalog(req, res) {
  const { from, to, error } = parseRange(req.query);
  if (error) return res.status(400).json({ ok: false, message: error });
  const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
  const perPage = Math.min(100, Math.max(1, parseInt(req.query.perPage || '20', 10) || 20));
  try {
    const data = await combinedHistoryService.queryDatalog({
      from,
      to,
      page,
      perPage,
      status: req.query.status || '',
      date: req.query.date || '',
      search: req.query.search || '',
    });
    return res.json({ ok: true, data });
  } catch (e) {
    console.error('[api] datalog gagal:', e.message);
    return res.status(500).json({ ok: false, message: 'Gagal memuat datalog.' });
  }
}

async function getHistoryTable(req, res) {
  const { from, to, error } = parseRange(req.query);
  if (error) return res.status(400).json({ ok: false, message: error });
  const page = Math.max(1, parseInt(req.query.page || '1', 10));
  const perPage = Math.min(100, Math.max(10, parseInt(req.query.perPage || '20', 10)));
  try {
    const prisma = getPrisma();
    const where = { recordedAt: { gte: from, lte: to } };
    if (req.query.status && ['AMAN', 'WASPADA', 'BAHAYA'].includes(req.query.status)) {
      where.status = req.query.status;
    }
    const [total, rows] = await Promise.all([
      prisma.sensorReading.count({ where }),
      prisma.sensorReading.findMany({
        where,
        orderBy: { recordedAt: 'desc' },
        skip: (page - 1) * perPage,
        take: perPage,
      }),
    ]);
    return res.json({
      ok: true,
      data: {
        rows: rows.map((r) => ({
          id: r.id.toString(),
          ppm: r.ppm,
          status: r.status,
          recordedAt: r.recordedAt.toISOString(),
        })),
        page,
        perPage,
        total,
        totalPages: Math.max(1, Math.ceil(total / perPage)),
      },
    });
  } catch (e) {
    console.error('[api] tabel history gagal:', e.message);
    return res.status(500).json({ ok: false, message: 'Gagal memuat tabel.' });
  }
}

async function getStats(req, res) {
  const { from, to, error } = parseRange(req.query);
  if (error) return res.status(400).json({ ok: false, message: error });
  try {
    // Agregasi bertahap di service: menjangkau SELURUH rentang, bukan hanya
    // 20.000 baris pertama (dulu statistik rentang besar ikut terpotong).
    const data = await historyService.aggregateStats({ from, to });
    return res.json({ ok: true, data });
  } catch (e) {
    console.error('[api] stats gagal:', e.message);
    return res.status(500).json({ ok: false, message: 'Gagal memuat statistik.' });
  }
}

async function getLoggerSetting(_req, res) {
  const s = await loggerService.loadSetting();
  return res.json({ ok: true, data: { enabled: s.loggerEnabled, intervalSec: s.logIntervalSec } });
}

async function putLoggerSetting(req, res) {
  let { enabled, intervalSec } = req.body || {};
  intervalSec = parseInt(intervalSec, 10);
  if (!Number.isFinite(intervalSec) || intervalSec < 1 || intervalSec > 60) {
    return res.status(400).json({ ok: false, message: 'Interval harus 1–60 detik.' });
  }
  try {
    const prisma = getPrisma();
    const row = await prisma.appSetting.upsert({
      where: { id: 1 },
      update: { loggerEnabled: !!enabled, logIntervalSec: intervalSec },
      create: { id: 1, loggerEnabled: !!enabled, logIntervalSec: intervalSec },
    });
    console.log(`[setting] logger -> enabled=${row.loggerEnabled} interval=${row.logIntervalSec}s oleh ${req.user.username}`);
    return res.json({
      ok: true,
      message: 'Pengaturan logger disimpan.',
      data: { enabled: row.loggerEnabled, intervalSec: row.logIntervalSec },
      warning:
        intervalSec === 1
          ? 'Interval 1 detik berisiko data hilang saat jaringan sibuk. Disarankan 5 detik.'
          : null,
    });
  } catch (e) {
    console.error('[api] simpan logger gagal:', e.message);
    return res.status(500).json({ ok: false, message: 'Gagal menyimpan pengaturan.' });
  }
}

// Batas validasi ambang SAMA dengan firmware (config.h): 200–10.000 ppm dan
// BAHAYA harus lebih besar dari WASPADA — supaya web dan perangkat tidak
// pernah berbeda pendapat soal setelan yang sah.
const THRESHOLD_MIN_PPM = 200;
const THRESHOLD_MAX_PPM = 10000;

function parseThresholdInput(body) {
  const warnPpm = Number(body && body.warnPpm);
  const dangerPpm = Number(body && body.dangerPpm);
  if (!Number.isFinite(warnPpm) || !Number.isFinite(dangerPpm)) {
    return { error: 'Ambang WASPADA dan BAHAYA harus berupa angka.' };
  }
  if (
    warnPpm < THRESHOLD_MIN_PPM ||
    warnPpm > THRESHOLD_MAX_PPM ||
    dangerPpm < THRESHOLD_MIN_PPM ||
    dangerPpm > THRESHOLD_MAX_PPM
  ) {
    return { error: `Ambang harus di antara ${THRESHOLD_MIN_PPM}–${THRESHOLD_MAX_PPM} ppm (batas firmware).` };
  }
  if (dangerPpm <= warnPpm) {
    return { error: 'Ambang BAHAYA harus lebih besar daripada ambang WASPADA.' };
  }
  return { warnPpm, dangerPpm };
}

async function getThresholdSetting(_req, res) {
  const s = await loggerService.loadSetting();
  return res.json({
    ok: true,
    data: {
      warnPpm: s.warnPpm,
      dangerPpm: s.dangerPpm,
      gaugeMaxPpm: loggerService.gaugeMaxFor(s.dangerPpm),
      deviceOnline: deviceState.isOnline(),
      deviceAck: mqttService.getConfigAck(),
    },
  });
}

async function getNotificationSettings(_req, res) {
  const s = await loggerService.loadSetting();
  return res.json({
    ok: true,
    data: {
      alertsEnabled: s.pushAlertsEnabled,
      repeatEnabled: s.pushRepeatEnabled,
      repeatIntervalSec: s.pushRepeatIntervalSec,
    },
  });
}

async function putNotificationSettings(req, res) {
  const body = req.body || {};
  const alertsEnabled = !!body.alertsEnabled;
  const repeatEnabled = !!body.repeatEnabled;
  const repeatIntervalSec = parseInt(body.repeatIntervalSec, 10);
  if (!Number.isFinite(repeatIntervalSec) || repeatIntervalSec < 1 || repeatIntervalSec > 86400) {
    return res.status(400).json({ ok: false, message: 'Interval notifikasi harus 1–86400 detik.' });
  }
  try {
    const prisma = getPrisma();
    const row = await prisma.appSetting.upsert({
      where: { id: 1 },
      update: {
        pushAlertsEnabled: alertsEnabled,
        pushRepeatEnabled: repeatEnabled,
        pushRepeatIntervalSec: repeatIntervalSec,
      },
      create: {
        id: 1,
        pushAlertsEnabled: alertsEnabled,
        pushRepeatEnabled: repeatEnabled,
        pushRepeatIntervalSec: repeatIntervalSec,
      },
    });
    await loggerService.loadSetting();
    return res.json({
      ok: true,
      message: 'Pengaturan notifikasi disimpan.',
      data: {
        alertsEnabled: row.pushAlertsEnabled,
        repeatEnabled: row.pushRepeatEnabled,
        repeatIntervalSec: row.pushRepeatIntervalSec,
      },
    });
  } catch (e) {
    console.error('[api] simpan notifikasi gagal:', e.message);
    return res.status(500).json({ ok: false, message: 'Gagal menyimpan pengaturan notifikasi.' });
  }
}

async function getPushConfig(_req, res) {
  try {
    const subscribedCount = await pushService.countSubscriptions();
    return res.json({
      ok: true,
      data: {
        configured: pushService.isConfigured(),
        publicKey: pushService.getPublicKey(),
        subscribedCount,
      },
    });
  } catch (e) {
    console.error('[api] push config gagal:', e.message);
    return res.status(500).json({ ok: false, message: 'Gagal memuat konfigurasi Web Push.' });
  }
}

async function subscribePush(req, res) {
  try {
    await pushService.subscribe(req.body || {}, req.headers['user-agent']);
    const subscribedCount = await pushService.countSubscriptions();
    return res.json({ ok: true, message: 'Browser ini berhasil berlangganan notifikasi.', data: { subscribedCount } });
  } catch (e) {
    console.error('[api] push subscribe gagal:', e.message);
    return res.status(400).json({ ok: false, message: e.message || 'Subscription tidak valid.' });
  }
}

async function unsubscribePush(req, res) {
  try {
    const removed = await pushService.unsubscribe(req.body && req.body.endpoint);
    return res.json({ ok: true, message: removed ? 'Langganan browser ini dihapus.' : 'Langganan tidak ditemukan.' });
  } catch (e) {
    console.error('[api] push unsubscribe gagal:', e.message);
    return res.status(500).json({ ok: false, message: 'Gagal menghapus langganan.' });
  }
}

async function testPush(_req, res) {
  try {
    if (!pushService.isConfigured()) {
      return res.status(503).json({ ok: false, message: 'Web Push belum dikonfigurasi di server (VAPID key kosong).' });
    }
    const result = await pushService.sendTest();
    if (!result.total) {
      return res.status(400).json({
        ok: false,
        message: 'Belum ada browser yang berlangganan Web Push. Aktifkan notifikasi di browser ini terlebih dahulu.',
        data: result,
      });
    }
    return res.json({
      ok: true,
      message: `Test notifikasi dikirim (${result.sent}/${result.total} berhasil).`,
      data: result,
    });
  } catch (e) {
    console.error('[api] test push gagal:', e.message);
    return res.status(500).json({ ok: false, message: 'Gagal mengirim test notifikasi.' });
  }
}

async function putThresholdSetting(req, res) {
  const parsed = parseThresholdInput(req.body);
  if (parsed.error) return res.status(400).json({ ok: false, message: parsed.error });
  try {
    const prisma = getPrisma();
    const row = await prisma.appSetting.upsert({
      where: { id: 1 },
      update: { warnPpm: parsed.warnPpm, dangerPpm: parsed.dangerPpm },
      create: { id: 1, warnPpm: parsed.warnPpm, dangerPpm: parsed.dangerPpm },
    });
    // Segarkan cache supaya dashboard & bagian lain langsung memakai nilai baru.
    await loggerService.loadSetting();

    // Kirim ke perangkat. retain=true: bila ESP32 sedang offline, broker tetap
    // menyimpan setelan dan mengirimkannya begitu perangkat tersambung kembali.
    const published = mqttService.publishConfig({ warn_ppm: parsed.warnPpm, danger_ppm: parsed.dangerPpm });
    const online = deviceState.isOnline();
    console.log(
      `[setting] ambang -> warn=${row.warnPpm} danger=${row.dangerPpm} (publish=${published}, deviceOnline=${online}) oleh ${req.user.username}`
    );
    return res.json({
      ok: true,
      message: online
        ? 'Tersimpan. Menunggu konfirmasi penerapan (ACK) dari perangkat…'
        : 'Tersimpan di server. ESP32 sedang offline — setelan dikirim otomatis begitu perangkat tersambung kembali (retained).',
      data: {
        warnPpm: row.warnPpm,
        dangerPpm: row.dangerPpm,
        gaugeMaxPpm: loggerService.gaugeMaxFor(row.dangerPpm),
        published,
        deviceOnline: online,
      },
    });
  } catch (e) {
    console.error('[api] simpan ambang gagal:', e.message);
    return res.status(500).json({ ok: false, message: 'Gagal menyimpan ambang.' });
  }
}

module.exports = {
  getLive,
  getDeviceStatus,
  getLteUsage,
  getNetworkTimeline,
  getHistory,
  getEnvHistory,
  getEnvHistoryTable,
  getTrendHistory,
  getDatalog,
  getHistoryTable,
  getStats,
  getLoggerSetting,
  putLoggerSetting,
  getThresholdSetting,
  putThresholdSetting,
  getNotificationSettings,
  putNotificationSettings,
  getPushConfig,
  subscribePush,
  unsubscribePush,
  testPush,
};
