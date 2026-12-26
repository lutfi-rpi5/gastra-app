/* settings.js — toggle logger + interval + ganti password. */
(function () {
  document.addEventListener('DOMContentLoaded', () => {
    const toggle = document.getElementById('logger-toggle');
    const intervalEl = document.getElementById('logger-interval');
    const saveBtn = document.getElementById('logger-save');
    const msg = document.getElementById('logger-msg');
    const warn = document.getElementById('logger-warn');
    const desc = document.getElementById('logger-desc');
    let enabled = toggle ? toggle.getAttribute('aria-checked') === 'true' : true;

    function paint() {
      if (!toggle) return;
      toggle.classList.toggle('switch-on', enabled);
      toggle.setAttribute('aria-checked', String(enabled));
      if (desc) desc.textContent = enabled ? 'Aktif — data sensor disimpan rutin.' : 'Nonaktif — data tidak disimpan.';
      const v = parseInt(intervalEl.value, 10);
      if (warn) warn.classList.toggle('hidden', !(v === 1));
    }

    if (toggle) toggle.addEventListener('click', () => { enabled = !enabled; paint(); });
    if (intervalEl) intervalEl.addEventListener('input', paint);

    if (saveBtn) saveBtn.addEventListener('click', async () => {
      const intervalSec = parseInt(intervalEl.value, 10);
      if (!Number.isFinite(intervalSec) || intervalSec < 1 || intervalSec > 60) {
        msg.textContent = 'Interval harus angka 1–60 detik.';
        msg.style.color = '#DC2626';
        return;
      }
      saveBtn.disabled = true;
      try {
        const r = await fetch('/api/settings/logger', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled, intervalSec }),
        });
        const j = await r.json();
        if (j.ok) {
          msg.textContent = 'Tersimpan. Berlaku langsung dan tetap aktif setelah server restart.';
          msg.style.color = '#059669';
          if (j.warning && window.GastraToast) window.GastraToast(j.warning);
        } else {
          msg.textContent = j.message || 'Gagal menyimpan.';
          msg.style.color = '#DC2626';
        }
      } catch (_e) {
        msg.textContent = 'Jaringan bermasalah. Coba lagi.';
        msg.style.color = '#DC2626';
      }
      saveBtn.disabled = false;
    });

    const pwBtn = document.getElementById('pw-save');
    const pwMsg = document.getElementById('pw-msg');
    if (pwBtn) pwBtn.addEventListener('click', async () => {
      const oldPassword = document.getElementById('pw-old').value;
      const newPassword = document.getElementById('pw-new').value;
      const confirmPassword = document.getElementById('pw-confirm').value;
      pwBtn.disabled = true;
      try {
        const r = await fetch('/api/auth/change-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ oldPassword, newPassword, confirmPassword }),
        });
        const j = await r.json();
        pwMsg.textContent = j.message || (j.ok ? 'Berhasil.' : 'Gagal.');
        pwMsg.style.color = j.ok ? '#059669' : '#DC2626';
        if (j.ok) {
          document.getElementById('pw-old').value = '';
          document.getElementById('pw-new').value = '';
          document.getElementById('pw-confirm').value = '';
        }
      } catch (_e) {
        pwMsg.textContent = 'Jaringan bermasalah. Coba lagi.';
        pwMsg.style.color = '#DC2626';
      }
      pwBtn.disabled = false;
    });

    // --- Ambang status gas (sinkron web + perangkat via MQTT) ---
    const thr = {
      warn: document.getElementById('thr-warn'),
      danger: document.getElementById('thr-danger'),
      save: document.getElementById('thr-save'),
      msg: document.getElementById('thr-msg'),
      device: document.getElementById('thr-device'),
    };
    let deviceOnline = false;
    let deviceAck = null;
    let pendingThr = null; // setelan yang sedang menunggu ACK dari perangkat

    function ackTime(ack) {
      return ack && ack.receivedAt ? new Date(ack.receivedAt).toLocaleTimeString('id-ID') : '—';
    }

    function paintThresholdDevice() {
      if (!thr.device) return;
      let text;
      if (deviceOnline) {
        text = 'ESP32 terhubung';
        if (deviceAck) {
          text += ' — ambang di perangkat: WASPADA ≥' + deviceAck.warnPpm + ' · BAHAYA ≥' + deviceAck.dangerPpm +
            ' (dikonfirmasi ' + ackTime(deviceAck) + ')';
        } else {
          text += ' — perangkat belum pernah mengonfirmasi ambang.';
        }
      } else {
        text = 'ESP32 offline — setelan akan dikirim otomatis saat perangkat tersambung.';
      }
      thr.device.textContent = text;
      thr.device.style.color = deviceOnline ? '#059669' : '#D97706';
    }

    function checkPendingAck() {
      if (!pendingThr || !deviceAck) return;
      const ackAt = deviceAck.receivedAt ? new Date(deviceAck.receivedAt).getTime() : 0;
      if (
        deviceAck.applied &&
        Number(deviceAck.warnPpm) === pendingThr.warn &&
        Number(deviceAck.dangerPpm) === pendingThr.danger &&
        ackAt >= pendingThr.at
      ) {
        pendingThr = null;
        if (thr.msg) {
          thr.msg.textContent = 'Perangkat sudah menerapkan ambang baru (dikonfirmasi ' + ackTime(deviceAck) + ').';
          thr.msg.style.color = '#059669';
        }
      }
    }

    async function loadThresholds(fillInputs) {
      try {
        const r = await fetch('/api/settings/thresholds');
        const j = await r.json();
        if (!j.ok) return;
        if (fillInputs) {
          if (thr.warn) thr.warn.value = j.data.warnPpm;
          if (thr.danger) thr.danger.value = j.data.dangerPpm;
        }
        deviceOnline = !!j.data.deviceOnline;
        if (j.data.deviceAck) deviceAck = j.data.deviceAck;
        paintThresholdDevice();
        checkPendingAck();
      } catch (_e) { /* abaikan */ }
    }

    if (thr.save) thr.save.addEventListener('click', async () => {
      const warnPpm = Number(thr.warn.value);
      const dangerPpm = Number(thr.danger.value);
      if (!Number.isFinite(warnPpm) || !Number.isFinite(dangerPpm) || warnPpm < 200 || warnPpm > 10000 || dangerPpm < 200 || dangerPpm > 10000) {
        thr.msg.textContent = 'Isi kedua ambang dengan angka 200–10.000 ppm.';
        thr.msg.style.color = '#DC2626';
        return;
      }
      if (dangerPpm <= warnPpm) {
        thr.msg.textContent = 'Ambang BAHAYA harus lebih besar daripada WASPADA.';
        thr.msg.style.color = '#DC2626';
        return;
      }
      thr.save.disabled = true;
      try {
        const r = await fetch('/api/settings/thresholds', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ warnPpm, dangerPpm }),
        });
        const j = await r.json();
        if (j.ok) {
          thr.msg.textContent = j.message || 'Tersimpan.';
          thr.msg.style.color = '#059669';
          deviceOnline = !!(j.data && j.data.deviceOnline);
          pendingThr = deviceOnline ? { warn: warnPpm, danger: dangerPpm, at: Date.now() } : null;
          paintThresholdDevice();
        } else {
          thr.msg.textContent = j.message || 'Gagal menyimpan.';
          thr.msg.style.color = '#DC2626';
        }
      } catch (_e) {
        thr.msg.textContent = 'Jaringan bermasalah. Coba lagi.';
        thr.msg.style.color = '#DC2626';
      }
      thr.save.disabled = false;
    });

    if (window.GastraSocket) {
      window.GastraSocket.on('config:ack', (ack) => {
        if (!ack) return;
        deviceAck = ack;
        paintThresholdDevice();
        checkPendingAck();
      });
      window.GastraSocket.on('device:status', (s) => {
        if (!s) return;
        deviceOnline = !!s.online;
        paintThresholdDevice();
      });
    }

    loadThresholds(true);
    setInterval(() => loadThresholds(false), 15000);

    (async () => {
      try {
        const r = await fetch('/api/live');
        const j = await r.json();
        const info = document.getElementById('mqtt-info');
        if (info && j.ok) {
          info.innerHTML =
            'Contoh payload ESP32 (JSON):<br/>' +
            '{"device_id":"esp32-dapur-01","ppm":' + (j.data.ppm === null ? '42.5' : j.data.ppm) + ',"status":"' + (j.data.status || 'AMAN') + '"}<br/>' +
            'Status terakhir: ' + (j.data.status || '—') + ' · ESP32: ' + (j.data.online ? 'terhubung' : 'terputus');
        }
      } catch (_e) { /* abaikan */ }
    })();

    paint();
  });
})();
