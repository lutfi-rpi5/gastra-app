require('dotenv').config();
const path = require('path');
const http = require('http');
const express = require('express');
const cookieParser = require('cookie-parser');
const { Server } = require('socket.io');

const env = require('./src/config/env');
const { attachUser, attachMustChangeFlag } = require('./src/middleware/auth');
const pagesRouter = require('./src/routes/pages');
const apiRouter = require('./src/routes/api');
const mqttService = require('./src/services/mqtt.service');
const loggerService = require('./src/services/logger.service');
const pushService = require('./src/services/push.service');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: false } });

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'src', 'views'));

app.use(express.json());
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'src', 'public')));

app.use(attachUser);
app.use(attachMustChangeFlag);

app.use('/api', apiRouter);
app.use('/', pagesRouter);

// 404 halaman
app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ ok: false, message: 'Tidak ditemukan.' });
  return res.status(404).render('404', {
    active: '',
    user: req.user || null,
    mustChangePassword: !!req.mustChangePassword,
  });
});

mqttService.attachSocket(io);

io.on('connection', (socket) => {
  const deviceState = require('./src/services/deviceState');
  socket.emit('sensor:live', deviceState.snapshot());
  socket.emit('device:status', {
    online: deviceState.isOnline(),
    ...deviceState.snapshot(),
  });
  // Status terakhir perubahan ambang (halaman Pengaturan menampilkannya).
  socket.emit('config:ack', mqttService.getConfigAck());
});

async function boot() {
  server.on('error', (e) => console.error('[boot] listen error:', e.message));
  server.listen(env.port, () => {
    console.log(`[gastra] berjalan di http://localhost:${env.port}`);
    console.log(`[gastra] MQTT ${env.mqtt.host}:${env.mqtt.port} topic ${env.mqtt.topicData}`);
  });
  // Service jalan background; web tetap hidup walau DB/MQTT sempat mati.
  // Muat ambang dari DB SEBELUM MQTT mulai: setiap kali MQTT tersambung, web
  // mempublikasikan setelan terakhir (retained) sehingga perangkat yang baru
  // menyala — atau broker yang kehilangan pesan retained — tetap menerima
  // setelan yang benar.
  try {
    const s = await loggerService.loadSetting();
    mqttService.setConfigCache({ warn_ppm: s.warnPpm, danger_ppm: s.dangerPpm });
  } catch (e) {
    console.error('[gastra] gagal memuat ambang:', e.message);
  }
  pushService.init();
  console.log(`[gastra] Web Push ${pushService.isConfigured() ? 'aktif' : 'belum dikonfigurasi (VAPID kosong)'}`);
  try {
    mqttService.startMqtt();
  } catch (e) {
    console.error('[gastra] mqtt gagal start:', e.message);
  }
  try {
    await loggerService.startLogger(io);
  } catch (e) {
    console.error('[gastra] logger gagal start:', e.message);
  }
}

boot().catch((e) => {
  console.error('[gastra] gagal boot:', e.message);
  process.exit(1);
});
