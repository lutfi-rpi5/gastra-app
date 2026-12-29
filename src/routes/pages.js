const express = require('express');
const { requireAuth } = require('../middleware/auth');
const auth = require('../controllers/auth.controller');
const loggerService = require('../services/logger.service');
const env = require('../config/env');
const { getPrisma } = require('../config/db');

const router = express.Router();

function pageData(req, active) {
  return {
    active,
    user: req.user || null,
    mustChangePassword: !!req.mustChangePassword,
  };
}

router.get('/login', auth.showLogin);
router.post('/login', express.urlencoded({ extended: true }), auth.doLogin);
router.post('/logout', auth.doLogout);
router.get('/logout', auth.doLogout);

function thresholdsData(s) {
  // Ambang ppm ikut dikirim ke halaman: teks kartu Batas Aman/Waspada/Bahaya dan
  // skala gauge (dashboard.js) memakai nilai dari DB yang sama dengan yang
  // dikirim ke firmware — bukan angka tetap di EJS.
  return {
    warnPpm: s.warnPpm,
    dangerPpm: s.dangerPpm,
    gaugeMaxPpm: loggerService.gaugeMaxFor(s.dangerPpm),
    // Skala gauge suhu dan asumsi nominal gas (label EST) — jangan hardcode
    // di dashboard.js supaya web dan firmware memakai asumsi yang sama.
    tempGaugeMaxC: env.tempGaugeMaxC,
    gasNominalKg: env.gasNominalKg,
  };
}

router.get('/', requireAuth, async (req, res) => {
  const s = await loggerService.loadSetting();
  res.render('dashboard', { ...pageData(req, 'dashboard'), logger: s, thresholds: thresholdsData(s) });
});

router.get('/history', requireAuth, async (req, res) => {
  const s = await loggerService.loadSetting();
  res.render('history', { ...pageData(req, 'history'), thresholds: thresholdsData(s) });
});

router.get('/settings', requireAuth, async (req, res) => {
  const prisma = getPrisma();
  const s = await loggerService.loadSetting();
  let username = req.user.username;
  try {
    const u = await prisma.user.findUnique({ where: { id: req.user.id }, select: { username: true } });
    if (u) username = u.username;
  } catch (_e) { /* abaikan */ }
  res.render('settings', { ...pageData(req, 'settings'), logger: s, username });
});

module.exports = router;
