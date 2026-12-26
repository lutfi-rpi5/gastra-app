/* Agregasi history kadar gas untuk chart hemat memori.
 * bucket: 'auto' | 'raw' | 'minute' | 'hour' | 'day'
 * Mengembalikan array { t: ISO, ppm: number|null, status: string|null, n: count }.
 * Slot kosong => ppm null agar Chart.js merender GAP (spanGaps:false).
 *
 * Catatan desain:
 *  - SELURUH rentang harus teragregasi, bukan hanya N baris pertama. Baris
 *    dibaca bertahap (keyset pagination pakai cursor id) supaya memori tetap
 *    terbatas tanpa memotong data.
 *  - Bucket waktu diselaraskan ke WIB (UTC+7) memakai aritmetika epoch, bukan
 *    timezone OS server. Di VPS yang memakai UTC, batas hari tetap tengah
 *    malam WIB sehingga timeline tidak bergeser 7 jam.
 *  - 'raw' hanya dipakai untuk rentang pendek (<= 2 jam). Rentang lebih lebar
 *    memakai rata-rata per menit/jam agar jumlah titik chart tetap wajar.
 *  - Bucket dari query divalidasi; nilai tak dikenal jatuh ke 'auto' agar
 *    loop slot tidak pernah berjalan dengan langkah 0.
 */
const { getPrisma } = require('../config/db');
const env = require('../config/env');

// Jumlah baris per putaran saat agregasi berjalan (hemat memori).
const AGG_BATCH = 20000;
// Maksimum titik untuk bucket raw; kelebihannya dipotong dari sisi paling lama.
const RAW_MAX_POINTS = 20000;
// Batas putaran pengaman agar query raksasa tidak berjalan tanpa henti.
// 200 putaran x 20000 baris ≈ 231 hari data pada interval logger 5 detik.
const MAX_BATCHES = 200;

const VALID_BUCKETS = ['auto', 'raw', 'minute', 'hour', 'day'];
const OFFSET_MS = (Number(env.timezoneOffsetMinutes) || 420) * 60 * 1000;

function floorMs(ms, bucket) {
  if (bucket === 'minute') return Math.floor((ms + OFFSET_MS) / 60000) * 60000 - OFFSET_MS;
  if (bucket === 'hour') return Math.floor((ms + OFFSET_MS) / 3600000) * 3600000 - OFFSET_MS;
  if (bucket === 'day') return Math.floor((ms + OFFSET_MS) / 86400000) * 86400000 - OFFSET_MS;
  return ms;
}

function stepMs(bucket) {
  if (bucket === 'minute') return 60 * 1000;
  if (bucket === 'hour') return 3600 * 1000;
  if (bucket === 'day') return 24 * 3600 * 1000;
  return 0;
}

// Pilih bucket otomatis berdasar lebar rentang agar titik tidak berlebihan.
function autoBucket(from, to) {
  const span = to - from;
  const H = 3600 * 1000;
  if (span <= 2 * H) return 'raw';
  if (span <= 48 * H) return 'minute';
  if (span <= 90 * 24 * H) return 'hour';
  return 'day';
}

function resolveBucket(bucket, from, to) {
  const requested = VALID_BUCKETS.includes(String(bucket || '')) ? String(bucket || 'auto') : 'auto';
  return requested === 'auto' ? autoBucket(from, to) : requested;
}

const WORST = { AMAN: 0, WASPADA: 1, BAHAYA: 2 };

/**
 * Iterasi seluruh baris pada rentang [from..to] secara bertahap.
 * Memakai keyset pagination (cursor id) sehingga berapa pun besar rentangnya,
 * hanya satu batch yang berada di memori pada satu waktu.
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {Date} from
 * @param {Date} to
 * @param {(rows: Array) => void} onBatch dipanggil untuk tiap batch terurut naik
 */
async function forEachReading(prisma, from, to, onBatch) {
  let cursorId = null;
  for (let i = 0; i < MAX_BATCHES; i += 1) {
    const rows = await prisma.sensorReading.findMany({
      where: { recordedAt: { gte: from, lte: to } },
      select: { id: true, ppm: true, status: true, recordedAt: true },
      orderBy: { id: 'asc' },
      take: AGG_BATCH,
      ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
    });
    if (rows.length === 0) break;
    onBatch(rows);
    if (rows.length < AGG_BATCH) break;
    cursorId = rows[rows.length - 1].id;
  }
}

async function queryHistory({ from, to, bucket }) {
  const prisma = getPrisma();
  const b = resolveBucket(bucket, from, to);

  if (b === 'raw') {
    // Ambil yang TERBARU lebih dulu, lalu balikkan agar urutan waktu menaik.
    const rowsDesc = await prisma.sensorReading.findMany({
      where: { recordedAt: { gte: from, lte: to } },
      select: { recordedAt: true, ppm: true, status: true },
      orderBy: { recordedAt: 'desc' },
      take: RAW_MAX_POINTS,
    });
    const rows = rowsDesc.reverse();
    return {
      bucket: b,
      points: rows.map((r) => ({
        t: r.recordedAt.toISOString(),
        ppm: r.ppm,
        status: r.status,
        n: 1,
      })),
    };
  }

  const step = stepMs(b);
  const slots = new Map();
  const start = floorMs(from.getTime(), b);
  for (let t = start; t <= to.getTime(); t += step) {
    slots.set(t, { sum: 0, n: 0, worst: 'AMAN', worstRank: -1 });
  }
  await forEachReading(prisma, from, to, (rows) => {
    for (const r of rows) {
      const key = floorMs(r.recordedAt.getTime(), b);
      const s = slots.get(key);
      if (!s) continue;
      s.sum += r.ppm;
      s.n += 1;
      const rank = WORST[r.status] !== undefined ? WORST[r.status] : 0;
      if (rank > s.worstRank) {
        s.worstRank = rank;
        s.worst = r.status;
      }
    }
  });
  const points = [...slots.entries()].map(([t, s]) => ({
    t: new Date(t).toISOString(),
    ppm: s.n > 0 ? Math.round((s.sum / s.n) * 10) / 10 : null,
    status: s.n > 0 ? s.worst : null,
    n: s.n,
  }));

  return { bucket: b, points };
}

/**
 * Statistik ringkas (max / rata-rata / jumlah per status) untuk SELURUH rentang.
 * Memakai iterasi bertahap yang sama agar rentang besar tidak terpotong.
 * @returns {Promise<{sampled: number, max: number|null, avg: number|null,
 *   counts: {AMAN: number, WASPADA: number, BAHAYA: number}}>}
 */
async function aggregateStats({ from, to }) {
  const prisma = getPrisma();
  let max = null;
  let sum = 0;
  let n = 0;
  const counts = { AMAN: 0, WASPADA: 0, BAHAYA: 0 };
  await forEachReading(prisma, from, to, (rows) => {
    for (const r of rows) {
      if (max === null || r.ppm > max) max = r.ppm;
      sum += r.ppm;
      n += 1;
      if (counts[r.status] !== undefined) counts[r.status] += 1;
    }
  });
  return {
    sampled: n,
    max,
    avg: n ? Math.round((sum / n) * 10) / 10 : null,
    counts,
  };
}

module.exports = {
  queryHistory,
  aggregateStats,
  autoBucket,
  resolveBucket,
  floorMs,
  OFFSET_MS,
  RAW_MAX_POINTS,
};
