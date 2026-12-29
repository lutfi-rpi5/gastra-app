/* notify.js — bunyi + notifikasi sistem saat status BAHAYA.
 * Aturan: hanya bunyi saat TRANSISI ke BAHAYA (bukan tiap detik),
 * dan hanya setelah user menekan "Aktifkan suara & notifikasi" sekali
 * (syarat autoplay browser + izin Notification).
 */
(function () {
  let armed = false;
  let lastStatus = null;
  let audio = null;

  function getAudio() {
    if (!audio) audio = document.getElementById('alarm-audio');
    return audio;
  }

  async function arm() {
    armed = true;
    const btn = document.getElementById('btn-notify');
    if (btn) btn.classList.add('notify-on');
    const label = document.getElementById('btn-notify-label');
    if (label) label.textContent = 'Notifikasi Aktif';
    try {
      if ('Notification' in window && Notification.permission === 'default') {
        await Notification.requestPermission();
      }
    } catch (_e) { /* abaikan */ }
    const a = getAudio();
    if (a) {
      try {
        a.muted = true;
        await a.play();
        a.pause();
        a.currentTime = 0;
        a.muted = false;
      } catch (_e) { /* abaikan */ }
    }
    if (window.GastraToast) window.GastraToast('Suara & notifikasi bahaya diaktifkan.');
  }

  function handleStatus(status, ppm) {
    const prev = lastStatus;
    lastStatus = status;
    const banner = document.getElementById('danger-banner');
    if (banner) banner.classList.toggle('hidden', status !== 'BAHAYA');

    if (status === 'BAHAYA' && prev !== 'BAHAYA') {
      if (armed) {
        const a = getAudio();
        if (a) {
          try {
            a.currentTime = 0;
            a.play().catch(() => {});
          } catch (_e) { /* abaikan */ }
        }
      }
      try {
        if (!window.GastraWebPushActive) {
          if (armed && 'Notification' in window && Notification.permission === 'granted') {
            new Notification('GASTRA — Bahaya Gas LPG', {
              body: `Kadar ${Math.round(ppm || 0)} ppm. Segera matikan sumber gas dan buka ventilasi.`,
              tag: 'gastra-bahaya',
            });
          } else if (window.GastraToast) {
            window.GastraToast(`BAHAYA — kadar gas ${Math.round(ppm || 0)} ppm.`);
          }
        }
      } catch (_e) { /* abaikan */ }
      // Kedip kartu gauge agar awam teknologi langsung paham.
      document.querySelectorAll('.card').forEach((c) => {
        if (c.querySelector('#gauge')) c.classList.add('card-danger');
      });
    } else if (status !== 'BAHAYA') {
      document.querySelectorAll('.card-danger').forEach((c) => c.classList.remove('card-danger'));
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    const btn = document.getElementById('btn-notify');
    if (btn) btn.addEventListener('click', arm);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .getRegistration()
        .then((reg) => (reg ? reg.pushManager.getSubscription() : null))
        .then((sub) => {
          window.GastraWebPushActive = !!sub;
        })
        .catch(() => {});
    }
  });

  window.GastraNotify = { arm, handleStatus };
})();
