/* Agregasi history lingkungan (suhu/kelembapan lemari, berat, estimasi gas).
 * Sumber: tabel environment_readings yang diisi logger.service dari topik env.
 * Bentuk respons sama dengan history.service (slot waktu + rata-rata bucket)
 * agar chart waktu di dashboard memakai kontrak yang sama.
 */
const { getPrisma } = require('../config/db');
const env = require('../config/env');

const AGG_BATCH = 20000;
const RAW_MAX_POINTS = 5000;
const MAX_BATCHES = 200;
const VALID_BUCKETS = ['auto', 'raw', 'minute', 'hour', 'day'];
const OFFSET_MS = (Number(env.timezoneOffsetMinutes) || 420) * 60 * 1000;
const FIELDS = ['temperatureC', 'humidity', 'weightKg', 'gasPct', 'gasKg'];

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

function finiteOrNull(value) {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function newStats() {
  const stats = {};
  for (const f of FIELDS) stats[f] = { min: null, max: null, sum: 0, n: 0 };
  return stats;
}

function accumulateStats(stats, row) {
  for (const f of FIELDS) {
    const v = finiteOrNull(row[f]);
    if (v === null) continue;
    const s = stats[f];
    if (s.min === null || v < s.min) s.min = v;
    if (s.max === null || v > s.max) s.max = v;
    s.sum += v;
    s.n += 1;
  }
}

function finalizeStats(stats) {
  const out = {};
  for (const f of FIELDS) {
    const s = stats[f];
    out[f] = {
      min: s.min === null ? null : round2(s.min),
      max: s.max === null ? null : round2(s.max),
      avg: s.n > 0 ? round2(s.sum / s.n) : null,
      n: s.n,
    };
  }
  return out;
}

function rowToPoint(row) {
  return {
    t: row.recordedAt.toISOString(),
    temperatureC: finiteOrNull(row.temperatureC),
    humidity: finiteOrNull(row.humidity),
    weightKg: finiteOrNull(row.weightKg),
    gasPct: finiteOrNull(row.gasPct),
    gasKg: finiteOrNull(row.gasKg),
  };
}

async function forEachEnvRow(prisma, from, to, onBatch) {
  let cursorId = null;
  for (let i = 0; i < MAX_BATCHES; i += 1) {
    const rows = await prisma.environmentReading.findMany({
      where: { recordedAt: { gte: from, lte: to } },
      select: {
        id: true,
        temperatureC: true,
        humidity: true,
        weightKg: true,
        gasPct: true,
        gasKg: true,
        recordedAt: true,
      },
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

async function queryEnvHistory({ from, to, bucket }) {
  const prisma = getPrisma();
  const b = resolveBucket(bucket, from, to);

  if (b === 'raw') {
    const rowsDesc = await prisma.environmentReading.findMany({
      where: { recordedAt: { gte: from, lte: to } },
      select: {
        temperatureC: true,
        humidity: true,
        weightKg: true,
        gasPct: true,
        gasKg: true,
        recordedAt: true,
      },
      orderBy: { recordedAt: 'desc' },
      take: RAW_MAX_POINTS,
    });
    const rows = rowsDesc.reverse();
    const stats = newStats();
    for (const r of rows) accumulateStats(stats, r);
    return {
      bucket: b,
      points: rows.map(rowToPoint),
      stats: finalizeStats(stats),
    };
  }

  const step = stepMs(b);
  const slots = new Map();
  const start = floorMs(from.getTime(), b);
  for (let t = start; t <= to.getTime(); t += step) {
    const slot = {};
    for (const f of FIELDS) slot[f] = { sum: 0, n: 0 };
    slots.set(t, slot);
  }
  const stats = newStats();
  await forEachEnvRow(prisma, from, to, (rows) => {
    for (const r of rows) {
      accumulateStats(stats, r);
      const key = floorMs(r.recordedAt.getTime(), b);
      const s = slots.get(key);
      if (!s) continue;
      for (const f of FIELDS) {
        const v = finiteOrNull(r[f]);
        if (v === null) continue;
        s[f].sum += v;
        s[f].n += 1;
      }
    }
  });

  const points = [...slots.entries()].map(([t, s]) => {
    const point = { t: new Date(t).toISOString() };
    for (const f of FIELDS) {
      point[f] = s[f].n > 0 ? round2(s[f].sum / s[f].n) : null;
    }
    return point;
  });

  return { bucket: b, points, stats: finalizeStats(stats) };
}

module.exports = { queryEnvHistory, resolveBucket, autoBucket };
