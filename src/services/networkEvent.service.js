/* Riwayat perubahan jalur jaringan (WIFI / LTE / OFFLINE).
 *
 * Event dicatat saat data/status MQTT berubah jalur. Pencatatan ini tidak
 * bergantung pada logger: mematikan logger hanya menghentikan SensorReading,
 * bukan riwayat jaringan atau pemakaian LTE.
 */
const { getPrisma } = require('../config/db');
const deviceState = require('./deviceState');
const time = require('../utils/time');

const lastNetByDevice = new Map();
const lastAtByDevice = new Map();

function normalizeNet(net) {
  const v = String(net || '').toUpperCase().trim();
  if (v === 'WIFI' || v === 'LTE' || v === 'OFFLINE') return v;
  return null;
}

async function observe(deviceId, net, at = new Date(), reason = null) {
  const normalized = normalizeNet(net);
  if (!normalized) return;
  const id = String(deviceId || deviceState.state.deviceId || 'unknown');
  const previous = lastNetByDevice.get(id);
  if (previous === normalized) return;

  // Simpan state di memori lebih dulu agar pesan beruntun tidak membuat event
  // ganda saat insert DB masih berjalan.
  lastNetByDevice.set(id, normalized);
  lastAtByDevice.set(id, at);

  try {
    const prisma = getPrisma();
    await prisma.networkEvent.create({
      data: { deviceId: id, net: normalized, reason: reason || null, changedAt: at },
    });
  } catch (e) {
    console.error('[network] gagal menyimpan event:', e.message);
  }
}

async function syncPresence() {
  const s = deviceState.snapshot();
  if (!s.deviceId) return;
  await observe(s.deviceId, s.online ? s.net : 'OFFLINE', new Date(), s.online ? null : 'presence_timeout');
}

function rangeFromQuery(range) {
  const now = new Date();
  const span = time.rangeToMs(range);
  return { from: new Date(now.getTime() - span), to: now };
}

function mergeSegments(segments) {
  const merged = [];
  for (const seg of segments) {
    if (seg.end <= seg.start) continue;
    const last = merged[merged.length - 1];
    if (last && last.net === seg.net && Math.abs(last.end.getTime() - seg.start.getTime()) < 1000) {
      last.end = seg.end;
      continue;
    }
    merged.push(seg);
  }
  return merged;
}

async function getTimeline({ range = '24h', from, to } = {}) {
  const fallback = rangeFromQuery(range);
  let start = from instanceof Date ? from : fallback.from;
  let end = to instanceof Date ? to : fallback.to;
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    start = fallback.from;
    end = fallback.to;
  }
  if (start > end) [start, end] = [end, start];
  const maxSpan = 31 * 86400000;
  if (end - start > maxSpan) start = new Date(end.getTime() - maxSpan);

  const prisma = getPrisma();
  const [before, events] = await Promise.all([
    prisma.networkEvent.findFirst({
      where: { changedAt: { lt: start } },
      orderBy: { changedAt: 'desc' },
    }),
    prisma.networkEvent.findMany({
      where: { changedAt: { gte: start, lte: end } },
      orderBy: { changedAt: 'asc' },
      take: 2000,
    }),
  ]);

  let currentNet = before ? before.net : 'OFFLINE';
  let cursor = start;
  const raw = [];
  for (const ev of events) {
    const at = ev.changedAt > start ? ev.changedAt : start;
    if (at > cursor) raw.push({ net: currentNet, start: cursor, end: at });
    currentNet = normalizeNet(ev.net) || 'OFFLINE';
    cursor = at;
  }
  if (cursor < end) raw.push({ net: currentNet, start: cursor, end });

  const segments = mergeSegments(raw).map((seg) => ({
    net: seg.net,
    start: seg.start.toISOString(),
    end: seg.end.toISOString(),
    seconds: Math.max(0, Math.round((seg.end - seg.start) / 1000)),
  }));

  return {
    from: start.toISOString(),
    to: end.toISOString(),
    range,
    segments: segments.length ? segments : [{ net: 'OFFLINE', start: start.toISOString(), end: end.toISOString(), seconds: Math.round((end - start) / 1000) }],
  };
}

module.exports = { observe, syncPresence, getTimeline, normalizeNet };
