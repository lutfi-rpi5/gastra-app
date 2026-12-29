const mqtt = require('mqtt');
const env = require('../config/env');
const deviceState = require('./deviceState');
const lteUsageService = require('./lteUsage.service');
const networkEventService = require('./networkEvent.service');
const pushService = require('./push.service');

let client = null;
let ioRef = null;
let lastEmitStatus = null;
let lastEmitAt = 0;
// Setelan ambang terakhir dari DB; dipublikasikan (ulang) setiap MQTT
// tersambung dengan retain=true supaya broker & perangkat selalu sinkron.
let configCache = null;
// ACK terakhir dari perangkat untuk perubahan ambang (topik config/ack).
let lastConfigAck = null;

function attachSocket(io) {
  ioRef = io;
}

function emitLive(force = false) {
  if (!ioRef) return;
  // Throttle emit live max 1x/detik agar browser HP tidak kewalahan. Status
  // heartbeat memakai force agar perubahan jalur langsung terlihat.
  const now = Date.now();
  if (!force && now - lastEmitAt < 1000) return;
  lastEmitAt = now;
  ioRef.emit('sensor:live', deviceState.snapshot());
}

function emitPresence(force) {
  if (!ioRef) return;
  const online = deviceState.isOnline();
  if (force || online !== lastEmitStatus) {
    lastEmitStatus = online;
    ioRef.emit('device:status', { online, ...deviceState.snapshot() });
  }
}

function handleDataMessage(payload) {
  let msg = null;
  try {
    const raw = payload.toString();
    msg = JSON.parse(raw);
    deviceState.ingestReading({
      ppm: msg.ppm,
      status: msg.status,
      deviceId: msg.device_id || msg.deviceId || null,
      net: msg.net,
    });
  } catch (_e) {
    // Payload non-JSON diabaikan agar satu paket rusak tidak mematikan service.
    return;
  }
  // Riwayat jaringan dicatat di sini, terpisah dari logger SensorReading.
  const deviceId = msg.device_id || msg.deviceId || deviceState.state.deviceId;
  networkEventService.observe(deviceId, msg.net).catch(() => {});
  pushService.observeReading(deviceState.state.status, deviceState.state.ppm).catch(() => {});
  emitLive();
  emitPresence(false);
}

function handleEnvMessage(payload) {
  let msg = null;
  try {
    msg = JSON.parse(payload.toString());
  } catch (_e) {
    return; // payload rusak diabaikan agar service tidak mati
  }

  deviceState.ingestEnv(msg);
  const deviceId = msg.device_id || msg.deviceId || deviceState.state.deviceId;
  if (msg.net) networkEventService.observe(deviceId, msg.net).catch(() => {});
  emitLive();
  emitPresence(false);
}

function handleStatusMessage(payload) {
  let msg = null;
  try {
    const raw = payload.toString();
    deviceState.setLwt(raw);
    if (raw.trim().startsWith('{')) msg = JSON.parse(raw);
  } catch (_e) {
    return;
  }

  if (msg) {
    const deviceId = msg.device_id || msg.deviceId || deviceState.state.deviceId;
    const net = String(msg.status || '').toUpperCase() === 'OFFLINE' ? 'OFFLINE' : msg.net;
    networkEventService.observe(deviceId, net).catch(() => {});
    // Pemakaian LTE disimpan tanpa menunggu logger. Kesalahan DB tidak boleh
    // mematikan aliran MQTT.
    lteUsageService.ingestFromPayload(msg).catch((e) => {
      console.error('[mqtt] gagal menyimpan usage LTE:', e.message);
    });
  }

  emitLive(true);
  emitPresence(false);
}

function handleConfigAckMessage(payload) {
  try {
    const msg = JSON.parse(payload.toString());
    lastConfigAck = {
      applied: !!msg.applied,
      warnPpm: Number(msg.warn_ppm),
      dangerPpm: Number(msg.danger_ppm),
      reason: msg.reason || null,
      deviceId: msg.device_id || null,
      uptimeSec: Number(msg.uptime_s),
      receivedAt: new Date().toISOString(),
    };
    console.log(
      `[mqtt] ACK config dari perangkat: applied=${lastConfigAck.applied} warn=${lastConfigAck.warnPpm} danger=${lastConfigAck.dangerPpm}` +
        (lastConfigAck.reason ? ` reason=${lastConfigAck.reason}` : '')
    );
  } catch (_e) {
    return; // payload rusak diabaikan agar service tidak mati
  }
  if (ioRef) ioRef.emit('config:ack', getConfigAck());
}

function getConfigAck() {
  return lastConfigAck;
}

// Simpan setelan agar bisa dipublikasikan (ulang) saat MQTT tersambung.
function setConfigCache(cfg) {
  if (!cfg) return;
  const warn = Number(cfg.warn_ppm);
  const danger = Number(cfg.danger_ppm);
  if (!Number.isFinite(warn) || !Number.isFinite(danger)) return;
  configCache = { warn_ppm: warn, danger_ppm: danger };
}

/* Publikasikan ambang ke topik config (retained) untuk diterapkan firmware.
 * Mengembalikan false bila MQTT belum tersambung — setelan tetap tersimpan di
 * cache dan otomatis terkirim saat koneksi pulih (web juga menyimpannya di DB,
 * dan broker menyimpan pesan karena retain=true). */
function publishConfig(cfg) {
  setConfigCache(cfg);
  if (!configCache || !client || !client.connected) return false;
  client.publish(env.mqtt.topicConfig, JSON.stringify(configCache), { qos: 0, retain: true });
  return true;
}

function startMqtt() {
  const url = `mqtt://${env.mqtt.host}:${env.mqtt.port}`;
  client = mqtt.connect(url, {
    username: env.mqtt.username || undefined,
    password: env.mqtt.password || undefined,
    reconnectPeriod: 5000,
    connectTimeout: 10000,
    clientId: `gastra-web-${Math.random().toString(16).slice(2, 8)}`,
  });

  client.on('connect', () => {
    deviceState.state.mqttConnected = true;
    console.log(`[mqtt] terhubung ke ${env.mqtt.host}:${env.mqtt.port}`);
    // Subscribe per topik agar satu topik yang ditolak ACL tidak menggagalkan yang lain,
    // dan hasil tiap topik tercatat jelas di log.
    for (const t of [env.mqtt.topicData, env.mqtt.topicStatus, env.mqtt.topicEnv, env.mqtt.topicConfigAck]) {
      client.subscribe(t, { qos: 0 }, (err, granted) => {
        if (err) {
          console.error(`[mqtt] subscribe DITOLAK untuk "${t}": ${err.message} (cek ACL broker untuk user MQTT)`);
        } else {
          console.log(`[mqtt] subscribe OK: ${JSON.stringify(granted)}`);
        }
      });
    }
    // Pastikan broker selalu menyimpan setelan ambang terbaru (retained) — ini
    // juga menutup kasus web menyimpan pengaturan saat MQTT sempat terputus.
    if (configCache) {
      client.publish(env.mqtt.topicConfig, JSON.stringify(configCache), { qos: 0, retain: true });
      console.log(`[mqtt] publish config retained: ${JSON.stringify(configCache)}`);
    }
  });

  client.on('reconnect', () => console.log('[mqtt] mencoba sambung ulang...'));
  client.on('error', (e) => console.error('[mqtt] error:', e.message));
  client.on('offline', () => {
    deviceState.state.mqttConnected = false;
  });

  client.on('message', (topic, payload) => {
    if (topic === env.mqtt.topicData) handleDataMessage(payload);
    else if (topic === env.mqtt.topicStatus) {
      handleStatusMessage(payload);
    } else if (topic === env.mqtt.topicEnv) {
      handleEnvMessage(payload);
    } else if (topic === env.mqtt.topicConfigAck) {
      handleConfigAckMessage(payload);
    }
  });

  // Evaluator presence tiap 2 detik: grace period DEVICE_TIMEOUT_SEC.
  // Sekaligus mencatat transisi OFFLINE ke timeline jaringan.
  setInterval(() => {
    emitPresence(false);
    networkEventService.syncPresence().catch(() => {});
  }, 2000);

  return client;
}

module.exports = { startMqtt, attachSocket, emitLive, publishConfig, setConfigCache, getConfigAck };
