/* Cek cepat koneksi MQTT tanpa menjalankan web.
 * Jalankan: npm run mqtt-check
 */
require('dotenv').config();
const mqtt = require('mqtt');
const env = require('../config/env');

const url = `mqtt://${env.mqtt.host}:${env.mqtt.port}`;
console.log(`[mqtt-check] menghubungkan ke ${url} ...`);

const client = mqtt.connect(url, {
  username: env.mqtt.username || undefined,
  password: env.mqtt.password || undefined,
  connectTimeout: 8000,
  reconnectPeriod: 0,
});

const timer = setTimeout(() => {
  console.error('[mqtt-check] GAGAL: timeout 8 detik (cek kredensial / firewall).');
  process.exit(1);
}, 8000);

client.on('connect', () => {
  clearTimeout(timer); // sudah tersambung: batalkan timer kegagalan 8 detik
  console.log('[mqtt-check] BERHASIL terhubung. Subscribe topik:');
  console.log('  data  :', env.mqtt.topicData);
  console.log('  status:', env.mqtt.topicStatus);
  client.subscribe([env.mqtt.topicData, env.mqtt.topicStatus], (err) => {
    if (err) {
      console.error('[mqtt-check] subscribe gagal:', err.message);
      process.exit(1);
    }
    console.log('[mqtt-check] menunggu pesan 15 detik (nyalakan ESP32)...');
  });
  setTimeout(() => {
    console.log('[mqtt-check] selesai, menutup koneksi.');
    clearTimeout(timer);
    client.end();
    process.exit(0);
  }, 15000);
});

client.on('message', (topic, payload) => {
  console.log(`[mqtt-check] <${topic}> ${payload.toString().slice(0, 300)}`);
});

client.on('error', (e) => {
  console.error('[mqtt-check] error:', e.message);
  process.exit(1);
});
