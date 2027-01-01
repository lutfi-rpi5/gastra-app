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
      txt.textContent = online ? 'Terhubung' : 'Terputus';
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
      if (window.GastraLiveUpdate) window.GastraLiveUpdate(s);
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

  // Menu mobile / tablet (drawer)
  const btn = document.getElementById('btn-menu');
  const side = document.getElementById('sidebar');
  const backdrop = document.getElementById('side-backdrop');
  const sideClose = document.getElementById('btn-side-close');
  function isMenuOpen() {
    return !!side && !side.classList.contains('-translate-x-full');
  }
  function openMenu() {
    if (!side) return;
    side.classList.remove('-translate-x-full');
    if (backdrop) backdrop.classList.remove('hidden');
    if (btn) btn.setAttribute('aria-expanded', 'true');
    document.body.style.overflow = 'hidden';
  }
  function closeMenu() {
    if (!side) return;
    side.classList.add('-translate-x-full');
    if (backdrop) backdrop.classList.add('hidden');
    if (btn) btn.setAttribute('aria-expanded', 'false');
    document.body.style.overflow = '';
  }
  if (btn && side) {
    btn.addEventListener('click', () => {
      if (isMenuOpen()) closeMenu();
      else openMenu();
    });
    if (backdrop) backdrop.addEventListener('click', closeMenu);
    if (sideClose) sideClose.addEventListener('click', closeMenu);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && isMenuOpen()) closeMenu();
    });
    window.addEventListener('resize', () => {
      if (window.innerWidth >= 1024 && isMenuOpen()) closeMenu();
    });
  }

  window.GastraSetDevice = setDevice;

  // --- Pemilih tanggal + jam (select 00-23 / 00-59, scroll mentok) ---
  function pad2(v) {
    return String(v).padStart(2, '0');
  }
  function dateInputValue(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }
  function fillTimeSelect(sel, max) {
    if (!sel || sel.options.length) return;
    for (let i = 0; i <= max; i += 1) {
      const opt = document.createElement('option');
      opt.value = pad2(i);
      opt.textContent = pad2(i);
      sel.appendChild(opt);
    }
    sel.value = '00';
  }
  function bindClampedWheel(sel) {
    sel.addEventListener('wheel', (e) => {
      e.preventDefault();
      const dir = e.deltaY > 0 ? 1 : e.deltaY < 0 ? -1 : 0;
      if (!dir) return;
      const max = sel.options.length - 1;
      const next = Math.min(max, Math.max(0, sel.selectedIndex + dir));
      if (next !== sel.selectedIndex) {
        sel.selectedIndex = next;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }, { passive: false });
  }
  document.querySelectorAll('select.time-select[data-time-max]').forEach((sel) => {
    fillTimeSelect(sel, Number(sel.dataset.timeMax));
    bindClampedWheel(sel);
  });

  window.GastraDateTime = {
    dateInputValue,
    hasPickerValue(prefix) {
      const d = document.getElementById(prefix + '-date');
      return !!(d && d.value);
    },
    setPicker(prefix, date) {
      const d = document.getElementById(prefix + '-date');
      const h = document.getElementById(prefix + '-hour');
      const m = document.getElementById(prefix + '-min');
      if (d) d.value = dateInputValue(date);
      if (h) h.value = '00';
      if (m) m.value = '00';
    },
    readPickerMs(prefix) {
      const d = document.getElementById(prefix + '-date');
      if (!d || !d.value) return NaN;
      const parts = d.value.split('-').map(Number);
      const h = document.getElementById(prefix + '-hour');
      const m = document.getElementById(prefix + '-min');
      const hh = h ? parseInt(h.value, 10) : 0;
      const mm = m ? parseInt(m.value, 10) : 0;
      if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return NaN;
      return new Date(
        parts[0], parts[1] - 1, parts[2],
        Number.isFinite(hh) ? hh : 0,
        Number.isFinite(mm) ? mm : 0,
        0, 0
      ).getTime();
    },
  };
})();
