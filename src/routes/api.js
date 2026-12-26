const express = require('express');
const { requireAuth, attachUser } = require('../middleware/auth');
const auth = require('../controllers/auth.controller');
const api = require('../controllers/api.controller');

const router = express.Router();

router.post('/auth/change-password', attachUser, requireAuth, auth.changePassword);

router.get('/live', attachUser, requireAuth, api.getLive);
router.get('/device/status', attachUser, requireAuth, api.getDeviceStatus);
router.get('/lte/usage', attachUser, requireAuth, api.getLteUsage);
router.get('/network/timeline', attachUser, requireAuth, api.getNetworkTimeline);
router.get('/history', attachUser, requireAuth, api.getHistory);
router.get('/env-history', attachUser, requireAuth, api.getEnvHistory);
router.get('/env-history/table', attachUser, requireAuth, api.getEnvHistoryTable);
router.get('/history/table', attachUser, requireAuth, api.getHistoryTable);
router.get('/stats', attachUser, requireAuth, api.getStats);

router.get('/settings/logger', attachUser, requireAuth, api.getLoggerSetting);
router.put('/settings/logger', attachUser, requireAuth, api.putLoggerSetting);

// Ambang ppm: sinkron web <-> firmware (dikirim via MQTT retained oleh controller).
router.get('/settings/thresholds', attachUser, requireAuth, api.getThresholdSetting);
router.put('/settings/thresholds', attachUser, requireAuth, api.putThresholdSetting);

module.exports = router;
