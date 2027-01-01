/* In-memory cerminan kondisi alat terakhir.
 * Satu-satunya sumber kebenaran persisten untuk logger adalah tabel AppSetting.
 * Modul ini hanya menyimpan bacaan live + presence + status jaringan.
 */
const env = require('../config/env');

const state = {
  ppm: null,
  status: 'AMAN',
  deviceId: null,
  lastSeen: null, // epoch ms — data atau heartbeat terakhir
  lastDataSeen: null,
  lastStatusSeen: null,
  lwtOnline: null, // true | false | null (belum ada info LWT)
  mqttConnected: false,
  // Jaringan: WIFI | LTE | OFFLINE. Nilai ini datang dari firmware.
  net: 'OFFLINE',
  ip: null,
  rssiDbm: null,
  lteState: null,
  lteCsq: null,
  lteOperator: null,
  lteTotalBytes: 0,
  lteDayBytes: 0,
  lteWeekBytes: 0,
  lteMonthBytes: 0,
  lteDay: null,
  sensorFault: false,
  lastNetChangeAt: null,
  // --- Lingkungan & timbangan (topik env + status) ---
  temperatureC: null,
  humidityPercent: null,
  weightKg: null,
  scaleStable: null,
  scaleCalibrated: null,
  scaleFault: null,
  scaleOk: null,
  scaleEnabled: null,
  scaleMeasurementEnabled: null,
  tempEnabled: null,
  gasKnown: null,
  gasPercent: null,
  gasKg: null,
  gasLow: null,
  webConfigEnabled: null,
  netMode: null,
  lastEnvSeen: null,
};

function normalizeStatus(s) {
  const v = String(s || '').toUpperCase().trim();
  if (env.validStatuses.includes(v)) return v;
  return 'AMAN';
}

function normalizeNet(s) {
  const v = String(s || '').toUpperCase().trim();
  if (v === 'WIFI' || v === 'LTE' || v === 'OFFLINE') return v;
  return null;
}

function toFiniteNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function applyNetworkFields(msg, receivedAt) {
  if (!msg || typeof msg !== 'object') return;
  const net = normalizeNet(msg.net);
  if (net && net !== state.net) {
    state.net = net;
    state.lastNetChangeAt = new Date(receivedAt).toISOString();
  }
  if (msg.ip !== undefined) state.ip = msg.ip === null ? null : String(msg.ip);
  const rssi = toFiniteNumber(msg.rssi_dbm);
  if (rssi !== null) state.rssiDbm = rssi;
  if (msg.lte_state !== undefined) state.lteState = msg.lte_state ? String(msg.lte_state) : null;
  const csq = toFiniteNumber(msg.lte_csq);
  if (csq !== null) state.lteCsq = csq;
  if (msg.lte_operator !== undefined) state.lteOperator = msg.lte_operator ? String(msg.lte_operator) : null;
  const total = toFiniteNumber(msg.lte_total_bytes);
  if (total !== null) state.lteTotalBytes = total;
  const day = toFiniteNumber(msg.lte_day_bytes);
  if (day !== null) state.lteDayBytes = day;
  const week = toFiniteNumber(msg.lte_week_bytes);
  if (week !== null) state.lteWeekBytes = week;
  const month = toFiniteNumber(msg.lte_month_bytes);
  if (month !== null) state.lteMonthBytes = month;
  if (msg.lte_day !== undefined) state.lteDay = msg.lte_day ? String(msg.lte_day) : null;
  if (msg.sensor_fault !== undefined) state.sensorFault = !!msg.sensor_fault;
}

function applyEnvironmentFields(msg, { clearMissing = true } = {}) {
  if (!msg || typeof msg !== 'object') return;

  // Field yang hilang berarti "tidak valid" (sensor fault / baseline belum
  // ada), jadi nilai lama harus dikosongkan — bukan dipertahankan.
  if (msg.temp_c !== undefined || clearMissing) state.temperatureC = toFiniteNumber(msg.temp_c);
  if (msg.weight_kg !== undefined || clearMissing) state.weightKg = toFiniteNumber(msg.weight_kg);
  if (msg.gas_pct !== undefined || clearMissing) state.gasPercent = toFiniteNumber(msg.gas_pct);
  if (msg.gas_kg !== undefined || clearMissing) state.gasKg = toFiniteNumber(msg.gas_kg);

  if (msg.stable !== undefined) state.scaleStable = !!msg.stable;
  if (msg.scale_ok !== undefined) state.scaleOk = !!msg.scale_ok;
  if (msg.scale_fault !== undefined) state.scaleFault = !!msg.scale_fault;
  if (msg.scale_enabled !== undefined) state.scaleEnabled = !!msg.scale_enabled;
  if (msg.scale_measurement_enabled !== undefined) {
    state.scaleMeasurementEnabled = !!msg.scale_measurement_enabled;
  }
  if (msg.temp_enabled !== undefined) state.tempEnabled = !!msg.temp_enabled;
  if (msg.calibrated !== undefined) state.scaleCalibrated = !!msg.calibrated;
  if (msg.gas_known !== undefined) state.gasKnown = !!msg.gas_known;
  if (msg.gas_low !== undefined) state.gasLow = msg.gas_low ? String(msg.gas_low).toUpperCase() : null;
  if (msg.web_cfg !== undefined) state.webConfigEnabled = !!msg.web_cfg;
  if (msg.net_mode !== undefined) state.netMode = msg.net_mode ? String(msg.net_mode) : null;

  // Kalibrasi bisa dibatalkan dari web; jangan tampilkan sisa gas yang basi.
  if (msg.gas_known === false) {
    state.gasPercent = null;
    state.gasKg = null;
  }
}

function ingestReading({ ppm, status, deviceId, net } = {}) {
  const num = Number(ppm);
  if (Number.isFinite(num) && num >= 0) state.ppm = num;
  state.status = normalizeStatus(status);
  if (deviceId) state.deviceId = String(deviceId);
  const now = Date.now();
  state.lastSeen = now;
  state.lastDataSeen = now;
  if (normalizeNet(net)) applyNetworkFields({ net }, now);
}

function ingestEnv(msg, receivedAt = new Date()) {
  if (!msg || typeof msg !== 'object') return;
  const now = receivedAt.getTime();
  if (msg.device_id || msg.deviceId) state.deviceId = String(msg.device_id || msg.deviceId);
  if (msg.net) applyNetworkFields({ net: msg.net }, now);
  applyEnvironmentFields(msg);
  state.humidityPercent = toFiniteNumber(msg.humidity);
  state.lastEnvSeen = now;
  state.lastSeen = now;
}

function ingestStatus(msg, receivedAt = new Date()) {
  if (!msg || typeof msg !== 'object') return;
  const now = receivedAt.getTime();
  const status = String(msg.status || '').toUpperCase().trim();
  if (status === 'ONLINE') state.lwtOnline = true;
  else if (status === 'OFFLINE') state.lwtOnline = false;

  if (msg.device_id || msg.deviceId) state.deviceId = String(msg.device_id || msg.deviceId);
  applyNetworkFields(msg, now);
  // Heartbeat status juga membawa suhu/berat/gas; field yang hilang berarti
  // nilainya tidak valid saat ini.
  applyEnvironmentFields(msg);
  state.lastStatusSeen = now;
  state.lastSeen = now;
}

function setLwt(payload) {
  const raw = String(payload || '').trim();
  // Firmware mengirim JSON {"device_id":"...","status":"ONLINE"|"OFFLINE"} ke
  // topik status; teks polos "online"/"offline" tetap didukung untuk kompatibilitas.
  let v = raw.toLowerCase();
  let msg = null;
  if (raw.startsWith('{')) {
    try {
      msg = JSON.parse(raw);
      if (msg && msg.status) v = String(msg.status).toLowerCase().trim();
    } catch (_e) { /* bukan JSON — biarkan sebagai teks biasa */ }
  }
  if (v === 'online') {
    state.lwtOnline = true;
    if (msg) ingestStatus(msg);
    else state.lastStatusSeen = Date.now();
  } else if (v === 'offline') {
    state.lwtOnline = false;
    // Jangan menyegarkan lastSeen saat OFFLINE: perangkat memang sudah tidak ada.
    if (msg && msg.device_id) state.deviceId = String(msg.device_id);
    applyNetworkFields({ ...(msg || {}), net: 'OFFLINE' }, Date.now());
  }
}

function isDataFresh(now = Date.now()) {
  return !!state.lastDataSeen && (now - state.lastDataSeen) / 1000 <= env.deviceTimeoutSec;
}

function isStatusFresh(now = Date.now()) {
  return !!state.lastStatusSeen && (now - state.lastStatusSeen) / 1000 <= env.deviceStatusTimeoutSec;
}

function isEnvFresh(now = Date.now()) {
  return !!state.lastEnvSeen && (now - state.lastEnvSeen) / 1000 <= env.deviceTimeoutSec;
}

function isOnline() {
  if (!state.lastDataSeen && !state.lastStatusSeen && !state.lastEnvSeen) return false;
  // Data gas atau env yang segar adalah bukti perangkat hidup. Env tetap
  // mengalir saat sensor gas fault (topik data berhenti), jadi env juga
  // dihitung. Heartbeat status (timeout 90 s) tidak dipakai untuk online agar
  // dashboard tidak terlihat "tersambung" lama setelah perangkat mati.
  return isDataFresh() || isEnvFresh();
}

function snapshot() {
  const online = isOnline();
  // Saat perangkat offline, jangan terus menampilkan pembacaan terakhir
  // seolah masih live. Nilai terakhir tetap tersimpan di state internal untuk
  // logger/history, tetapi snapshot untuk dashboard dikosongkan.
  return {
    ppm: online ? state.ppm : null,
    status: online ? state.status : null,
    deviceId: state.deviceId,
    online,
    net: online ? state.net : 'OFFLINE',
    ip: online ? state.ip : null,
    rssiDbm: online ? state.rssiDbm : null,
    lteState: online ? state.lteState : null,
    lteCsq: online ? state.lteCsq : null,
    lteOperator: online ? state.lteOperator : null,
    lteTotalBytes: state.lteTotalBytes,
    lteDayBytes: state.lteDayBytes,
    lteWeekBytes: state.lteWeekBytes,
    lteMonthBytes: state.lteMonthBytes,
    lteDay: state.lteDay,
    sensorFault: online ? state.sensorFault : false,
    // Lingkungan & timbangan (topik env / status heartbeat).
    temperatureC: online ? state.temperatureC : null,
    humidityPercent: online ? state.humidityPercent : null,
    weightKg: online ? state.weightKg : null,
    scaleStable: online ? state.scaleStable : null,
    scaleCalibrated: online ? state.scaleCalibrated : null,
    scaleFault: online ? state.scaleFault : null,
    scaleOk: online ? state.scaleOk : null,
    scaleEnabled: state.scaleEnabled,
    scaleMeasurementEnabled: state.scaleMeasurementEnabled,
    tempEnabled: state.tempEnabled,
    gasKnown: online ? state.gasKnown : false,
    gasPercent: online ? state.gasPercent : null,
    gasKg: online ? state.gasKg : null,
    gasLow: online ? state.gasLow : null,
    webConfigEnabled: online ? state.webConfigEnabled : null,
    netMode: online ? state.netMode : null,
    lastSeen: state.lastSeen ? new Date(state.lastSeen).toISOString() : null,
    lastDataSeen: state.lastDataSeen ? new Date(state.lastDataSeen).toISOString() : null,
    lastStatusSeen: state.lastStatusSeen ? new Date(state.lastStatusSeen).toISOString() : null,
    lastEnvSeen: state.lastEnvSeen ? new Date(state.lastEnvSeen).toISOString() : null,
    lastNetChangeAt: state.lastNetChangeAt,
    mqttConnected: state.mqttConnected,
  };
}

module.exports = {
  state,
  ingestReading,
  ingestEnv,
  ingestStatus,
  setLwt,
  isOnline,
  isDataFresh,
  isStatusFresh,
  isEnvFresh,
  snapshot,
  normalizeNet,
};
