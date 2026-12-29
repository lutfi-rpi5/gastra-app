/* Pemakaian data LTE.
 *
 * Perangkat mengirim bucket harian absolut (`lte_day` + `lte_day_bytes`) pada
 * topik status. Service ini menyimpannya terpisah dari logger/SensorReading,
 * sehingga riwayat pemakaian tetap tercatat saat logger dimatikan.
 *
 * Data disimpan per hari WIB. Grafik mingguan/bulanan dihitung dengan
 * menjumlahkan baris harian; tidak ada estimasi sisa kuota.
 */
const { getPrisma } = require('../config/db');
const deviceState = require('./deviceState');
const time = require('../utils/time');

function safeNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function maxSafeBigInt(v) {
  try {
    return BigInt(Math.trunc(v));
  } catch (_e) {
    return 0n;
  }
}

async function ingestFromPayload(msg, receivedAt = new Date()) {
  if (!msg || typeof msg !== 'object') return;
  const dayBytes = safeNumber(msg.lte_day_bytes);
  if (dayBytes === null) return;

  const deviceId = String(msg.device_id || msg.deviceId || deviceState.state.deviceId || 'unknown');
  const day = time.isValidDayKey(msg.lte_day) ? String(msg.lte_day) : time.dayKey(receivedAt);
  const bytes = maxSafeBigInt(dayBytes);

  const prisma = getPrisma();
  const existing = await prisma.lteUsageDaily.findUnique({
    where: { deviceId_day: { deviceId, day } },
    select: { id: true, bytes: true },
  });
  if (!existing) {
    await prisma.lteUsageDaily.create({ data: { deviceId, day, bytes } });
    return;
  }
  // Untuk hari berjalan, firmware bisa mengirim nilai lebih kecil setelah
  // sinkronisasi waktu/reboot memperbaiki bucket (dulu sempat terkunci di nilai
  // NVS lama). Ikuti nilai terbaru agar baris hari ini tidak tersangkut selamanya.
  // Untuk hari lampau, pertahankan nilai terbesar untuk melindungi dari pesan
  // MQTT/retained yang datang terlambat.
  const isToday = day === time.dayKey(receivedAt);
  if (isToday ? bytes !== existing.bytes : bytes > existing.bytes) {
    await prisma.lteUsageDaily.update({ where: { id: existing.id }, data: { bytes } });
  }
}

function keysBetween(startKey, endKey) {
  const keys = [];
  let key = startKey;
  let guard = 0;
  while (key <= endKey && guard < 400) {
    keys.push(key);
    key = time.addDaysKey(key, 1);
    guard += 1;
  }
  return keys;
}

async function loadRows(startDay, endDay) {
  const prisma = getPrisma();
  const rows = await prisma.lteUsageDaily.findMany({
    where: { day: { gte: startDay, lte: endDay } },
    orderBy: { day: 'asc' },
  });
  const map = new Map();
  for (const row of rows) {
    map.set(row.day, (map.get(row.day) || 0) + Number(row.bytes || 0));
  }
  return map;
}

async function getUsage(period = 'daily') {
  const now = new Date();
  const today = time.dayKey(now);

  if (period === 'weekly') {
    const currentStart = time.startOfWeekKey(now);
    const starts = [];
    for (let i = 7; i >= 0; i -= 1) starts.push(time.addDaysKey(currentStart, -7 * i));
    const loadStart = [starts[0], time.startOfMonthKey(now), currentStart].sort()[0];
    const map = await loadRows(loadStart, today);
    const points = starts.map((start) => {
      const end = time.addDaysKey(start, 6);
      let bytes = 0;
      for (const key of keysBetween(start, end)) bytes += map.get(key) || 0;
      return { label: time.formatWeekLabel(start), start, end, bytes };
    });
    const monthStart = time.startOfMonthKey(now);
    const weekStart = currentStart;
    return {
      period,
      points,
      summary: {
        todayBytes: map.get(today) || 0,
        weekBytes: points[points.length - 1].bytes,
        monthBytes: keysBetween(monthStart, today).reduce((a, k) => a + (map.get(k) || 0), 0),
      },
      meta: { weekStart, monthStart },
    };
  }

  if (period === 'monthly') {
    const currentMonth = time.startOfMonthKey(now);
    const starts = [];
    for (let i = 5; i >= 0; i -= 1) starts.push(time.addMonthsKey(currentMonth, -i));
    const map = await loadRows(starts[0], today);
    const points = starts.map((start) => {
      const [y, m] = start.split('-').map(Number);
      const next = new Date(Date.UTC(y, m, 1));
      const end = time.addDaysKey(`${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-01`, -1);
      let bytes = 0;
      for (const key of keysBetween(start, end > today ? today : end)) bytes += map.get(key) || 0;
      return { label: time.formatMonthLabel(start), start, end, bytes };
    });
    const weekStart = time.startOfWeekKey(now);
    return {
      period,
      points,
      summary: {
        todayBytes: map.get(today) || 0,
        weekBytes: keysBetween(weekStart, today).reduce((a, k) => a + (map.get(k) || 0), 0),
        monthBytes: points[points.length - 1].bytes,
      },
      meta: { weekStart, monthStart: currentMonth },
    };
  }

  // Harian: 14 hari terakhir, termasuk hari ini. Untuk ringkasan bulanan,
  // muat juga sejak awal bulan agar total bulan tidak terpotong 14 hari.
  const starts = [];
  for (let i = 13; i >= 0; i -= 1) starts.push(time.addDaysKey(today, -i));
  const loadStart = [starts[0], time.startOfMonthKey(now)].sort()[0];
  const map = await loadRows(loadStart, today);
  const points = starts.map((day) => ({ label: time.formatDayLabel(day), day, bytes: map.get(day) || 0 }));
  const weekStart = time.startOfWeekKey(now);
  const monthStart = time.startOfMonthKey(now);
  return {
    period: 'daily',
    points,
    summary: {
      todayBytes: map.get(today) || 0,
      weekBytes: keysBetween(weekStart, today).reduce((a, k) => a + (map.get(k) || 0), 0),
      monthBytes: keysBetween(monthStart, today).reduce((a, k) => a + (map.get(k) || 0), 0),
    },
    meta: { weekStart, monthStart },
  };
}

async function getTotalBytes() {
  const prisma = getPrisma();
  const agg = await prisma.lteUsageDaily.aggregate({ _sum: { bytes: true } });
  return Number(agg._sum.bytes || 0);
}

module.exports = { ingestFromPayload, getUsage, getTotalBytes };
