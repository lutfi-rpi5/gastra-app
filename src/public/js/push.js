/* push.js — aktifkan/test Web Push + pengaturan notifikasi di halaman Pengaturan. */
(function () {
  const $ = (id) => document.getElementById(id);
  let cfg = { configured: false, publicKey: '', subscribedCount: 0 };
  let swReg = null;
  let sub = null;

  function setMsg(id, text, color) {
    const el = $(id);
    if (!el) return;
    el.textContent = text || '';
    el.style.color = color || '';
  }

  function setBadge(text, cls) {
    const el = $('push-status-badge');
    if (!el) return;
    el.textContent = text;
    el.className = 'status-badge ' + (cls || 'net-offline');
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(base64);
    const output = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
    return output;
  }

  async function fetchJson(url, options) {
    const res = await fetch(url, Object.assign({ headers: { Accept: 'application/json' } }, options || {}));
    let j = null;
    try {
      j = await res.json();
    } catch (_e) {
      throw new Error('Respons server tidak valid.');
    }
    if (!j || !j.ok) throw new Error((j && j.message) || 'Permintaan gagal.');
    return j;
  }

  function pushSupported() {
    return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  }

  function setButtons(state) {
    const en = $('push-enable');
    const dis = $('push-disable');
    const test = $('push-test');
    if (en) en.classList.toggle('hidden', !state.canEnable);
    if (dis) dis.classList.toggle('hidden', !state.canDisable);
    if (en) en.disabled = !!state.disableEnable;
    if (dis) dis.disabled = !!state.disableDisable;
    if (test) test.disabled = !!state.disableTest;
  }

  async function refreshPushState() {
    const supportMsg = $('push-support-msg');
    if (!pushSupported()) {
      setBadge('TIDAK DIDUKUNG', 'net-offline');
      if (supportMsg) supportMsg.textContent = 'Browser ini tidak mendukung Web Push / Service Worker.';
      setButtons({ canEnable: false, canDisable: false, disableTest: true });
      window.GastraWebPushActive = false;
      return;
    }
    try {
      const j = await fetchJson('/api/push/config');
      cfg = j.data || {};
    } catch (e) {
      setBadge('GAGAL', 'net-offline');
      if (supportMsg) supportMsg.textContent = 'Gagal memeriksa konfigurasi Web Push: ' + e.message;
      setButtons({ canEnable: false, canDisable: false, disableTest: true });
      return;
    }
    if (!cfg.configured) {
      setBadge('BELUM DIKONFIGURASI', 'net-offline');
      if (supportMsg) supportMsg.textContent = 'Server belum memiliki VAPID key. Isi VAPID_PUBLIC_KEY dan VAPID_PRIVATE_KEY di .env server.';
      setButtons({ canEnable: false, canDisable: false, disableTest: true });
      window.GastraWebPushActive = false;
      return;
    }
    try {
      swReg = await navigator.serviceWorker.register('/sw.js');
      const readyReg = await navigator.serviceWorker.ready;
      sub = await readyReg.pushManager.getSubscription();
    } catch (e) {
      setBadge('GAGAL', 'net-offline');
      if (supportMsg) supportMsg.textContent = 'Service Worker gagal didaftarkan: ' + e.message;
      setButtons({ canEnable: false, canDisable: false, disableTest: true });
      return;
    }
    const granted = Notification.permission === 'granted';
    if (sub && granted) {
      setBadge('AKTIF', 'status-aman');
      if (supportMsg) {
        supportMsg.textContent = `Browser ini sudah berlangganan Web Push. Total ${cfg.subscribedCount || 1} browser terdaftar di server.`;
      }
      setButtons({ canEnable: false, canDisable: true, disableTest: false });
      window.GastraWebPushActive = true;
    } else {
      const denied = Notification.permission === 'denied';
      setBadge(denied ? 'IZIN DITOLAK' : 'BELUM AKTIF', 'net-offline');
      if (supportMsg) {
        supportMsg.textContent = denied
          ? 'Izin notifikasi diblokir browser. Ubah izin situs ini di pengaturan browser.'
          : 'Klik "Aktifkan di Browser Ini" untuk mendaftarkan Web Push.';
      }
      setButtons({ canEnable: !denied, canDisable: false, disableTest: false });
      window.GastraWebPushActive = false;
    }
  }

  async function enablePush() {
    const btn = $('push-enable');
    if (btn) btn.disabled = true;
    setMsg('push-msg', '');
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setMsg('push-msg', 'Izin notifikasi tidak diberikan.', '#DC2626');
        await refreshPushState();
        return;
      }
      await navigator.serviceWorker.register('/sw.js');
      const reg = await navigator.serviceWorker.ready;
      let subscription = await reg.pushManager.getSubscription();
      if (!subscription) {
        subscription = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(cfg.publicKey),
        });
      }
      await fetchJson('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(subscription.toJSON ? subscription.toJSON() : subscription),
      });
      setMsg('push-msg', 'Web Push aktif di browser ini. Notifikasi masuk meskipun tab ditutup.', '#059669');
      await refreshPushState();
    } catch (e) {
      setMsg('push-msg', 'Gagal mengaktifkan Web Push: ' + (e.message || 'kesalahan tidak diketahui'), '#DC2626');
    } finally {
      const b = $('push-enable');
      if (b) b.disabled = false;
    }
  }

  async function disablePush() {
    const btn = $('push-disable');
    if (btn) btn.disabled = true;
    try {
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      if (existing) {
        await fetchJson('/api/push/unsubscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ endpoint: existing.endpoint }),
        });
        await existing.unsubscribe();
      }
      setMsg('push-msg', 'Langganan Web Push di browser ini dihapus.', '#059669');
      await refreshPushState();
    } catch (e) {
      setMsg('push-msg', 'Gagal menonaktifkan: ' + (e.message || 'kesalahan tidak diketahui'), '#DC2626');
    } finally {
      const b = $('push-disable');
      if (b) b.disabled = false;
    }
  }

  async function sendTest() {
    const btn = $('push-test');
    if (btn) btn.disabled = true;
    setMsg('push-msg', 'Mengirim test notifikasi…', '#64748B');
    try {
      const j = await fetchJson('/api/push/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: '{}',
      });
      setMsg('push-msg', j.message || 'Test notifikasi dikirim.', '#059669');
    } catch (e) {
      setMsg('push-msg', e.message || 'Gagal mengirim test notifikasi.', '#DC2626');
    } finally {
      const b = $('push-test');
      if (b) b.disabled = false;
    }
  }

  function syncIntervalField() {
    const repeat = $('push-mode-repeat') && $('push-mode-repeat').checked;
    const interval = $('push-interval');
    if (interval) interval.disabled = !repeat;
  }

  async function loadNotificationSettings() {
    try {
      const j = await fetchJson('/api/settings/notifications');
      const d = j.data || {};
      const alerts = $('push-alerts-enabled');
      if (alerts) alerts.checked = d.alertsEnabled !== false;
      const repeat = d.repeatEnabled !== false;
      if ($('push-mode-repeat')) $('push-mode-repeat').checked = repeat;
      if ($('push-mode-once')) $('push-mode-once').checked = !repeat;
      if ($('push-interval')) $('push-interval').value = d.repeatIntervalSec || 300;
      syncIntervalField();
    } catch (e) {
      setMsg('push-settings-msg', 'Gagal memuat pengaturan notifikasi: ' + e.message, '#DC2626');
    }
  }

  async function saveNotificationSettings() {
    const btn = $('push-settings-save');
    const alertsEnabled = !!( $('push-alerts-enabled') && $('push-alerts-enabled').checked );
    const repeatEnabled = !!( $('push-mode-repeat') && $('push-mode-repeat').checked );
    const repeatIntervalSec = parseInt($('push-interval') ? $('push-interval').value : '300', 10);
    if (!Number.isFinite(repeatIntervalSec) || repeatIntervalSec < 1 || repeatIntervalSec > 86400) {
      setMsg('push-settings-msg', 'Interval harus angka 1–86400 detik.', '#DC2626');
      return;
    }
    if (btn) btn.disabled = true;
    try {
      const j = await fetchJson('/api/settings/notifications', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ alertsEnabled, repeatEnabled, repeatIntervalSec }),
      });
      setMsg('push-settings-msg', j.message || 'Pengaturan disimpan.', '#059669');
      if (window.GastraToast) window.GastraToast(j.message || 'Pengaturan notifikasi disimpan.');
    } catch (e) {
      setMsg('push-settings-msg', e.message || 'Gagal menyimpan pengaturan.', '#DC2626');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    const en = $('push-enable');
    const dis = $('push-disable');
    const test = $('push-test');
    if (!en && !dis && !test) return;
    if (en) en.addEventListener('click', enablePush);
    if (dis) dis.addEventListener('click', disablePush);
    if (test) test.addEventListener('click', sendTest);
    ['push-mode-once', 'push-mode-repeat'].forEach((id) => {
      const el = $(id);
      if (el) el.addEventListener('change', syncIntervalField);
    });
    const save = $('push-settings-save');
    if (save) save.addEventListener('click', saveNotificationSettings);
    refreshPushState();
    loadNotificationSettings();
  });
})();
