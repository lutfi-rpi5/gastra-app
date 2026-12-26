/* app.js — socket global: pill perangkat, sidebar logger, menu mobile, toast. */
(function () {
  const socket = window.io ? window.io() : null;
  window.GastraSocket = socket;

  const pill = document.getElementById('device-pill');
  const dot = document.getElementById('device-dot');
  const txt = document.getElementById('device-text');
  const cardDot = document.getElementById('card-dot');
  const cardOnline = document.getElementById('card-online');
  const cardLast = document.getElementById('card-last');
  const sideLogger = document.getElementById('side-logger');

  function fmtTime(iso) {
    if (!iso) return '—';
    try {
      const d = new Date(iso);
      return d.toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'medium' });
    } catch (_e) {
      return '—';
    }
  }

  function setDevice(online, lastSeen) {
    if (pill && txt) {
      pill.classList.remove('device-online', 'device-offline', 'device-unknown');
      pill.classList.add(online ? 'device-online' : 'device-offline');
      txt.textContent = online ? 'ESP32 Terhubung' : 'ESP32 Terputus';
    }
    if (cardDot && cardOnline) {
      cardDot.style.background = online ? '#059669' : '#DC2626';
      cardOnline.textContent = online ? 'Terhubung' : 'Terputus';
      cardOnline.style.color = online ? '#059669' : '#DC2626';
    }
    if (cardLast) cardLast.textContent = 'Data terakhir: ' + fmtTime(lastSeen);
  }

  function toast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.add('hidden'), 3500);
  }
  window.GastraToast = toast;

  async function refreshLoggerLabel() {
    try {
      const r = await fetch('/api/settings/logger');
      const j = await r.json();
      if (j.ok && sideLogger) {
        sideLogger.textContent = (j.data.enabled ? 'Aktif' : 'Nonaktif') + ' · ' + j.data.intervalSec + ' dtk';
      }
    } catch (_e) { /* abaikan */ }
  }

  // Waktu event live terakhir; dipakai fallback untuk tahu apakah socket
  // benar-benar masih mengalirkan data (bukan hanya "connected").
  let lastLiveAt = 0;

  if (socket) {
    socket.on('device:status', (s) => {
      setDevice(!!s.online, s.lastSeen);
      if (window.GastraNetworkUpdate) window.GastraNetworkUpdate(s);
    });
    socket.on('sensor:live', (s) => {
      lastLiveAt = Date.now();
      setDevice(!!s.online, s.lastSeen);
    });
    socket.on('logger:tick', () => refreshLoggerLabel());
  }

  // Fallback polling bila socket terputus ATAU aliran datanya macet (5 detik).
  // Polling ini juga menyegarkan angka live di dashboard lewat
  // window.GastraLiveUpdate (didaftarkan oleh dashboard.js) supaya gauge tetap
  // terisi walau event sensor:live tidak pernah sampai ke browser.
  setInterval(async () => {
    if (socket && socket.connected && Date.now() - lastLiveAt < 15000) return;
    try {
      const r = await fetch('/api/live');
      const j = await r.json();
      if (j.ok) {
        setDevice(!!j.data.online, j.data.lastSeen);
        if (window.GastraLiveUpdate) window.GastraLiveUpdate(j.data);
      }
    } catch (_e) { /* abaikan */ }
  }, 5000);

  refreshLoggerLabel();

  // Menu mobile
  const btn = document.getElementById('btn-menu');
  const side = document.getElementById('sidebar');
  const backdrop = document.getElementById('side-backdrop');
  function closeMenu() {
    if (!side) return;
    side.classList.add('-translate-x-full');
    if (backdrop) backdrop.classList.add('hidden');
  }
  if (btn && side) {
    btn.addEventListener('click', () => {
      side.classList.toggle('-translate-x-full');
      if (backdrop) backdrop.classList.toggle('hidden');
    });
    if (backdrop) backdrop.addEventListener('click', closeMenu);
  }

  window.GastraSetDevice = setDevice;
})();
