/* Agregasi tren gabungan (kadar gas + lingkungan/timbangan) dan datalog
 * gabungan untuk halaman Dashboard/Riwayat.
 *
 * Sumber data tetap dua tabel lama:
 *  - sensor_readings      : ppm, status
 *  - environment_readings : temperatureC, humidity, weightKg, gasPct, gasKg
 * Penggabungan dilakukan saat query sehingga tidak perlu tabel baru dan data
 * historis yang sudah ada tetap terbaca.
 */
const { getPrisma } = require('../config/db');
const env = require('../config/env');

const AGG_BATCH = 20000;
const MAX_BATCHES = 200;
const RAW_MAX_POINTS = 20000;
const MAX_AUTO_POINTS = 6000;
const OFFSET_MS = (Number(env.timezoneOffsetMinutes) || 420) * 60 * 1000;

const BUCKET_MS = {
  '10s': 10 * 1000,
  '15s': 15 * 1000,
  '30s': 30 * 1000,
  minute: 60 * 1000,
  '2m': 2 * 60 * 1000,
  '5m': 5 * 60 * 1000,
  '10m': 10 * 60 * 1000,
  '15m': 15 * 60 * 1000,
  '30m': 30 * 60 * 1000,
  hour: 60 * 60 * 1000,
  '2h': 2 * 60 * 60 * 1000,
  '6h': 6 * 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
};
const FIXED_BUCKETS = Object.keys(BUCKET_MS);
const VALID_BUCKETS = ['auto', 'raw', ...FIXED_BUCKETS];

const ENV_FIELDS = ['temperatureC', 'humidity', 'weightKg', 'gasPct', 'gasKg'];
const WORST = { AMAN: 0, WASPADA: 1, BAHAYA: 2 };

function stepMs(bucket) {
  return bucket === 'raw' ? 0 : BUCKET_MS[bucket] || 0;
}

function floorMs(ms, bucket) {
  const step = stepMs(bucket);
  if (!step) return ms;
  return Math.floor((ms + OFFSET_MS) / step) * step - OFFSET_MS;
}

/*
 * Pilih resolusi otomatis dengan target maksimal ~6000 titik chart.
 * Rentang pendek (<= 8 jam) memakai data mentah 5 detik; rentang lebih lebar
 * memakai bucket terdekat yang masih di bawah batas agar tren tetap rapat.
 */
function autoBucket(from, to) {
  const span = Math.max(1, to - from);
  const rawCount = Math.floor(span / 5000) + 1;
  if (rawCount <= MAX_AUTO_POINTS) return 'raw';
  for (const name of FIXED_BUCKETS) {
    const ms = BUCKET_MS[name];
    if (Math.ceil(span / ms) + 1 <= MAX_AUTO_POINTS) return name;
  }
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

async function forEachSensor(prisma, from, to, onBatch) {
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

async function forEachEnv(prisma, from, to, onBatch) {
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

async function queryTrend({ from, to, bucket }) {
  const prisma = getPrisma();
  const b = resolveBucket(bucket, from, to);

  if (b === 'raw') {
    const [sensorRows, envRows] = await Promise.all([
      prisma.sensorReading.findMany({
        where: { recordedAt: { gte: from, lte: to } },
        select: { ppm: true, status: true, recordedAt: true },
        orderBy: { recordedAt: 'asc' },
        take: RAW_MAX_POINTS,
      }),
      prisma.environmentReading.findMany({
        where: { recordedAt: { gte: from, lte: to } },
        select: {
          temperatureC: true,
          humidity: true,
          weightKg: true,
          gasPct: true,
          gasKg: true,
          recordedAt: true,
        },
        orderBy: { recordedAt: 'asc' },
        take: RAW_MAX_POINTS,
      }),
    ]);
    const byTime = new Map();
    const pointFor = (date) => {
      const ms = date.getTime();
      let p = byTime.get(ms);
      if (!p) {
        p = {
          t: new Date(ms).toISOString(),
          ppm: null,
          status: null,
          temperatureC: null,
          humidity: null,
          weightKg: null,
          gasPct: null,
          gasKg: null,
        };
        byTime.set(ms, p);
      }
      return p;
    };
    for (const r of sensorRows) {
      const p = pointFor(r.recordedAt);
      p.ppm = finiteOrNull(r.ppm);
      p.status = r.status || null;
    }
    for (const r of envRows) {
      const p = pointFor(r.recordedAt);
      p.temperatureC = finiteOrNull(r.temperatureC);
      p.humidity = finiteOrNull(r.humidity);
      p.weightKg = finiteOrNull(r.weightKg);
      p.gasPct = finiteOrNull(r.gasPct);
      p.gasKg = finiteOrNull(r.gasKg);
    }
    const points = [...byTime.entries()].sort((a, b2) => a[0] - b2[0]).map(([, p]) => p);
    return { bucket: b, points };
  }

  const step = stepMs(b);
  const slots = new Map();
  const start = floorMs(from.getTime(), b);
  for (let t = start; t <= to.getTime(); t += step) {
    slots.set(t, {
      ppmSum: 0,
      ppmMax: null,
      ppmN: 0,
      worst: 'AMAN',
      worstRank: -1,
      env: Object.fromEntries(ENV_FIELDS.map((f) => [f, { sum: 0, n: 0 }])),
    });
  }

  await forEachSensor(prisma, from, to, (rows) => {
    for (const r of rows) {
      const s = slots.get(floorMs(r.recordedAt.getTime(), b));
      if (!s) continue;
      const v = finiteOrNull(r.ppm);
      if (v === null) continue;
      s.ppmSum += v;
      if (s.ppmMax === null || v > s.ppmMax) s.ppmMax = v;
      s.ppmN += 1;
      const rank = WORST[r.status] !== undefined ? WORST[r.status] : 0;
      if (rank > s.worstRank) {
        s.worstRank = rank;
        s.worst = r.status;
      }
    }
  });

  await forEachEnv(prisma, from, to, (rows) => {
    for (const r of rows) {
      const s = slots.get(floorMs(r.recordedAt.getTime(), b));
      if (!s) continue;
      for (const f of ENV_FIELDS) {
        const v = finiteOrNull(r[f]);
        if (v === null) continue;
        s.env[f].sum += v;
        s.env[f].n += 1;
      }
    }
  });

  const points = [...slots.entries()].map(([ms, s]) => {
    const p = {
      t: new Date(ms).toISOString(),
      // Untuk bucket, simpan puncak ppm agar lonjakan singkat tidak hilang
      // karena dirata-rata dengan pembacaan latar yang rendah.
      ppm: s.ppmN > 0 ? round2(s.ppmMax) : null,
      ppmAvg: s.ppmN > 0 ? round2(s.ppmSum / s.ppmN) : null,
      status: s.ppmN > 0 ? s.worst : null,
    };
    for (const f of ENV_FIELDS) {
      p[f] = s.env[f].n > 0 ? round2(s.env[f].sum / s.env[f].n) : null;
    }
    return p;
  });

  return { bucket: b, points };
}

function buildDatalogParts({ from, to, status, date, search }) {
  const baseParams = [from, to, from, to];
  const inner = `
    SELECT x.recordedAt,
           MAX(x.ppm) AS ppm,
           MAX(x.status) AS status,
           MAX(x.temperatureC) AS temperatureC,
           MAX(x.humidity) AS humidity,
           MAX(x.weightKg) AS weightKg,
           MAX(x.gasPct) AS gasPct,
           MAX(x.gasKg) AS gasKg
    FROM (
      SELECT recordedAt, ppm, status,
             NULL AS temperatureC, NULL AS humidity, NULL AS weightKg,
             NULL AS gasPct, NULL AS gasKg
      FROM sensor_readings
      WHERE recordedAt >= ? AND recordedAt <= ?
      UNION ALL
      SELECT recordedAt, NULL, NULL,
             temperatureC, humidity, weightKg, gasPct, gasKg
      FROM environment_readings
      WHERE recordedAt >= ? AND recordedAt <= ?
    ) x
    GROUP BY x.recordedAt
  `;
  const where = ['1=1'];
  const filterParams = [];
  if (status) {
    where.push('y.status = ?');
    filterParams.push(status);
  }
  if (date) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    if (m) {
      const dayStart = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - OFFSET_MS;
      const dayEnd = dayStart + 86400000;
      where.push('y.recordedAt >= ? AND y.recordedAt < ?');
      filterParams.push(new Date(dayStart), new Date(dayEnd));
    }
  }
  if (search) {
    const like = `%${search}%`;
    const parts = ['y.status LIKE ?'];
    filterParams.push(like);
    for (const col of ['ppm', 'temperatureC', 'humidity', 'weightKg', 'gasPct', 'gasKg']) {
      parts.push(`CAST(y.${col} AS CHAR) LIKE ?`);
      filterParams.push(like);
    }
    where.push(`(${parts.join(' OR ')})`);
  }
  return { inner, whereSql: where.join(' AND '), params: [...baseParams, ...filterParams] };
}

async function queryDatalog({ from, to, page = 1, perPage = 20, status = '', date = '', search = '' }) {
  const prisma = getPrisma();
  const pageSafe = Math.max(1, Number(page) || 1);
  const perPageSafe = Math.min(100, Math.max(1, Number(perPage) || 20));
  const cleanStatus = ['AMAN', 'WASPADA', 'BAHAYA'].includes(String(status || '').toUpperCase())
    ? String(status).toUpperCase()
    : '';
  const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? String(date) : '';
  const cleanSearch = String(search || '').trim().slice(0, 64);
  const { inner, whereSql, params } = buildDatalogParts({
    from,
    to,
    status: cleanStatus,
    date: cleanDate,
    search: cleanSearch,
  });

  const countSql = `SELECT COUNT(*) AS total FROM (${inner}) y WHERE ${whereSql}`;
  const offset = (pageSafe - 1) * perPageSafe;
  const dataSql = `
    SELECT y.recordedAt, y.ppm, y.status, y.temperatureC, y.humidity,
           y.weightKg, y.gasPct, y.gasKg
    FROM (${inner}) y
    WHERE ${whereSql}
    ORDER BY y.recordedAt DESC
    LIMIT ${perPageSafe} OFFSET ${offset}
  `;

  const [countRows, rows] = await Promise.all([
    prisma.$queryRawUnsafe(countSql, ...params),
    prisma.$queryRawUnsafe(dataSql, ...params),
  ]);
  const total = countRows && countRows.length ? Number(countRows[0].total) : 0;
  const outRows = rows.map((r) => {
    const dt = r.recordedAt instanceof Date ? r.recordedAt : new Date(r.recordedAt);
    return {
      recordedAt: dt.toISOString(),
      ppm: finiteOrNull(r.ppm),
      status: r.status || null,
      temperatureC: finiteOrNull(r.temperatureC),
      humidity: finiteOrNull(r.humidity),
      weightKg: finiteOrNull(r.weightKg),
      gasPct: finiteOrNull(r.gasPct),
      gasKg: finiteOrNull(r.gasKg),
    };
  });

  return {
    rows: outRows,
    page: pageSafe,
    perPage: perPageSafe,
    total,
    totalPages: Math.max(1, Math.ceil(total / perPageSafe)),
  };
}

module.exports = { queryTrend, queryDatalog, resolveBucket, autoBucket };
