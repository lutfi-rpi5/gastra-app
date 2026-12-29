require("dotenv").config();

function toInt(v, fallback) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
}

function toBool(v, fallback) {
  if (v === undefined || v === null || v === "") return fallback;
  return String(v).toLowerCase() === "true" || v === "1";
}

const sessionSecret = process.env.SESSION_SECRET || process.env.JWT_SECRET;
if (!sessionSecret) {
  throw new Error("SESSION_SECRET wajib diisi di .env");
}

const env = {
  port: toInt(process.env.PORT, 3006),
  databaseUrl: process.env.DATABASE_URL || "",
  jwtSecret: sessionSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "12h",
  cookieName: "gastra_token",

  mqtt: {
    host: process.env.MQTT_HOST || "localhost",
    port: toInt(process.env.MQTT_PORT_TCP, 1883),
    username: process.env.MQTT_USERNAME || "",
    password: process.env.MQTT_PASSWORD || "",
    topicData: process.env.MQTT_TOPIC_DATA || "gastra/lpg/data",
    topicStatus: process.env.MQTT_TOPIC_STATUS || "gastra/lpg/status",
    // Topik lingkungan: suhu DHT11 + berat/estimasi gas. Non-retained karena
    // hanya berisi pembacaan sesaat (firmware publish tiap 5 detik).
    topicEnv: process.env.MQTT_TOPIC_ENV || "gastra/lpg/env",
    // Topik ambang ppm: web -> perangkat (retained) dan ACK perangkat -> web.
    topicConfig: process.env.MQTT_TOPIC_CONFIG || "gastra/lpg/config",
    topicConfigAck: process.env.MQTT_TOPIC_CONFIG_ACK || "gastra/lpg/config/ack",
  },

  // Data sensor boleh lebih cepat kedaluwarsa daripada heartbeat status:
  // saat sensor fault, firmware tetap mengirim status tiap 60 detik.
  deviceTimeoutSec: Math.max(5, toInt(process.env.DEVICE_TIMEOUT_SEC, 10)),
  deviceStatusTimeoutSec: Math.max(
    Math.max(5, toInt(process.env.DEVICE_TIMEOUT_SEC, 10)),
    toInt(process.env.DEVICE_STATUS_TIMEOUT_SEC, 90),
  ),
  timezoneOffsetMinutes: 420,
  loggerDefaultEnabled: toBool(process.env.LOGGER_DEFAULT_ENABLED, true),
  loggerDefaultIntervalSec: Math.min(
    60,
    Math.max(1, toInt(process.env.LOGGER_DEFAULT_INTERVAL_SEC, 5)),
  ),

  seedUser: process.env.SEED_ADMIN_USER || "admin",
  vapid: {
    publicKey: process.env.VAPID_PUBLIC_KEY || "",
    privateKey: process.env.VAPID_PRIVATE_KEY || "",
    subject: process.env.VAPID_SUBJECT || "mailto:admin@example.com",
  },
  gaugeMax: 1000,
  // Skala gauge suhu (DHT11) dan asumsi nominal gas untuk label estimasi.
  tempGaugeMaxC: Math.max(10, toInt(process.env.TEMP_GAUGE_MAX_C, 50)),
  gasNominalKg: Number(process.env.GAS_NOMINAL_KG) > 0 ? Number(process.env.GAS_NOMINAL_KG) : 3,
  validStatuses: ["AMAN", "WASPADA", "BAHAYA"],
};

module.exports = env;
