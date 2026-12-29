/* Web Push notification service.
 * - Menyimpan subscription browser di tabel push_subscriptions.
 * - Mengirim notifikasi WASPADA/BAHAYA, pengulangan sesuai interval setting,
 *   dan notifikasi pemulihan saat status kembali AMAN.
 */
const crypto = require('crypto');
const webpush = require('web-push');
const env = require('../config/env');
const { getPrisma } = require('../config/db');
const loggerService = require('./logger.service');

let vapidReady = false;
let lastStatus = null;
let lastNotifiedStatus = null;
let lastAlertAt = 0;

function isConfigured() {
  return !!(env.vapid && env.vapid.publicKey && env.vapid.privateKey);
}

function getPublicKey() {
  return isConfigured() ? env.vapid.publicKey : '';
}

function init() {
  if (!isConfigured()) return false;
  if (!vapidReady) {
    webpush.setVapidDetails(env.vapid.subject, env.vapid.publicKey, env.vapid.privateKey);
    vapidReady = true;
  }
  return true;
}

function endpointHash(endpoint) {
  return crypto.createHash('sha256').update(String(endpoint)).digest('hex');
}

async function subscribe(subscription, userAgent) {
  if (!subscription || !subscription.endpoint || !subscription.keys) {
    throw new Error('Data subscription tidak lengkap.');
  }
  const endpoint = String(subscription.endpoint).trim();
  const p256dh = String(subscription.keys.p256dh || '').trim();
  const auth = String(subscription.keys.auth || '').trim();
  if (!endpoint || !p256dh || !auth) {
    throw new Error('Data subscription tidak lengkap.');
  }
  if (endpoint.length > 2048) throw new Error('Endpoint subscription terlalu panjang.');
  const prisma = getPrisma();
  const hash = endpointHash(endpoint);
  const ua = userAgent ? String(userAgent).slice(0, 255) : null;
  await prisma.pushSubscription.upsert({
    where: { endpointHash: hash },
    update: { endpoint, p256dh, auth, userAgent: ua },
    create: { endpointHash: hash, endpoint, p256dh, auth, userAgent: ua },
  });
  return { id: hash };
}

async function unsubscribe(endpoint) {
  if (!endpoint) return false;
  const res = await getPrisma().pushSubscription.deleteMany({ where: { endpointHash: endpointHash(endpoint) } });
  return res.count > 0;
}

async function countSubscriptions() {
  return getPrisma().pushSubscription.count();
}

async function sendToSubscription(row, payload) {
  const subscription = {
    endpoint: row.endpoint,
    keys: { p256dh: row.p256dh, auth: row.auth },
  };
  try {
    await webpush.sendNotification(subscription, JSON.stringify(payload), {
      TTL: 3600,
      urgency: payload.urgency || 'high',
    });
    return { ok: true };
  } catch (e) {
    const code = e && (e.statusCode || e.status || (e.body && e.body.statusCode));
    if (code === 404 || code === 410) {
      await getPrisma()
        .pushSubscription.deleteMany({ where: { endpointHash: row.endpointHash } })
        .catch(() => {});
    }
    return { ok: false, statusCode: code, message: e && e.message ? e.message : String(e) };
  }
}

async function sendToAll(payload) {
  if (!isConfigured()) {
    return { configured: false, total: 0, sent: 0, failed: 0 };
  }
  init();
  const prisma = getPrisma();
  const subs = await prisma.pushSubscription.findMany();
  let sent = 0;
  let failed = 0;
  await Promise.all(
    subs.map(async (row) => {
      const res = await sendToSubscription(row, payload);
      if (res.ok) sent += 1;
      else failed += 1;
    })
  );
  return { configured: true, total: subs.length, sent, failed };
}

async function sendTest() {
  return sendToAll({
    title: 'GASTRA — Test Notifikasi',
    body: 'Web Push berhasil. Notifikasi akan tetap masuk meskipun tab browser ditutup.',
    url: '/',
    tag: 'gastra-test',
    status: 'INFO',
    urgency: 'normal',
  });
}

function parseInterval(value) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? Math.min(1440, Math.max(1, n)) : 5;
}

/* Dipanggil setiap ada pembacaan gas masuk. Status disimpan sinkron agar
 * pesan beruntun tidak memicu notifikasi ganda. */
async function observeReading(status, ppm) {
  if (!isConfigured()) return;
  const current = String(status || '').toUpperCase();
  if (!['AMAN', 'WASPADA', 'BAHAYA'].includes(current)) return;

  let setting;
  try {
    setting = await loggerService.getCachedSetting();
  } catch (_e) {
    return;
  }
  if (!setting) return;

  if (!setting.pushAlertsEnabled) {
    lastStatus = current;
    lastNotifiedStatus = null;
    lastAlertAt = 0;
    return;
  }

  const prev = lastStatus;
  const now = Date.now();
  const p = Number(ppm);
  const ppmText = Number.isFinite(p) ? `Kadar gas ${p.toFixed(1)} ppm` : 'Kadar gas terdeteksi';

  if (current === 'AMAN') {
    lastStatus = 'AMAN';
    lastAlertAt = 0;
    lastNotifiedStatus = null;
    if (prev === 'WASPADA' || prev === 'BAHAYA') {
      sendToAll({
        title: 'GASTRA — Kondisi Normal Kembali',
        body: `${ppmText}. Kondisi dapur kembali AMAN.`,
        url: '/',
        tag: 'gastra-gas-normal',
        status: 'AMAN',
        urgency: 'normal',
      }).catch(() => {});
    }
    return;
  }

  const changed = prev !== current || lastNotifiedStatus !== current;
  const intervalMs = parseInterval(setting.pushRepeatIntervalMin) * 60 * 1000;
  const dueRepeat =
    lastNotifiedStatus === current &&
    setting.pushRepeatEnabled &&
    lastAlertAt > 0 &&
    now - lastAlertAt >= intervalMs;

  if (changed || dueRepeat) {
    lastStatus = current;
    lastNotifiedStatus = current;
    lastAlertAt = now;
    const payload =
      current === 'BAHAYA'
        ? {
            title: 'GASTRA — BAHAYA Gas LPG',
            body: `${ppmText} (BAHAYA). Segera matikan sumber gas, buka ventilasi, jangan nyalakan api/listrik.`,
            url: '/',
            tag: 'gastra-gas-bahaya',
            status: 'BAHAYA',
            urgency: 'high',
          }
        : {
            title: 'GASTRA — WASPADA Gas LPG',
            body: `${ppmText} (WASPADA). Periksa kompor, selang, regulator, dan buka ventilasi.`,
            url: '/',
            tag: 'gastra-gas-waspada',
            status: 'WASPADA',
            urgency: 'high',
          };
    sendToAll(payload).catch(() => {});
  } else {
    lastStatus = current;
  }
}

module.exports = {
  init,
  isConfigured,
  getPublicKey,
  subscribe,
  unsubscribe,
  countSubscriptions,
  sendTest,
  sendToAll,
  observeReading,
};
