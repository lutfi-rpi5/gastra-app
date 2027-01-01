/* dashboard.js — gauge, jaringan perangkat, pemakaian LTE, dan timeline.
 * Kartu Tren Historis ditangani oleh trend-panel.js (canvas custom).
 * Ambang & skala gauge berasal dari window.GASTRASET yang disuntikkan server. */
(function () {
  const SET = window.GASTRASET || { warnPpm: 1000, dangerPpm: 2000, gaugeMaxPpm: 1000 };
  const GAUGE_MAX = Number(SET.gaugeMaxPpm) > 0 ? Number(SET.gaugeMaxPpm) : 1000;
  const TEMP_MAX = Number(SET.tempGaugeMaxC) > 0 ? Number(SET.tempGaugeMaxC) : 50;
  const GAS_NOMINAL_KG = Number(SET.gasNominalKg) > 0 ? Number(SET.gasNominalKg) : 3;
  let gauge = null;
  let tempGauge = null;
  let gasGauge = null;
  let lteChart = null;
  let lastPpm = null;
  let ltePeriod = 'daily';
  let timelineRange = '24h';
  let lastNet = null;

  const STATUS_TEXT = {
    AMAN: 'Kondisi dapur aman. Tidak ada indikasi kebocoran gas.',
    WASPADA: 'Ada peningkatan kadar gas. Periksa kompor, selang, dan regulator. Buka ventilasi.',
    BAHAYA: 'Konsentrasi gas berbahaya. Matikan sumber gas, buka ventilasi, jangan nyalakan api atau listrik.',
    OFFLINE: 'Perangkat sedang tidak terhubung. Data sensor tidak tersedia.',
  };

  function statusClass(s) {
    if (s === 'OFFLINE') return 'net-offline';
    return s === 'BAHAYA' ? 'status-bahaya' : s === 'WASPADA' ? 'status-waspada' : 'status-aman';
  }
  function statusColor(s) {
    if (s === 'OFFLINE') return '#94A3B8';
    return s === 'BAHAYA' ? '#DC2626' : s === 'WASPADA' ? '#D97706' : '#059669';
  }

  function chartMissingNote(target, label) {
    console.error('[gastra] Chart.js tidak termuat — ' + label + ' tidak dapat digambar.');
    if (!target) return;
    const note = document.createElement('p');
    note.className = 'chart-fallback';
    note.textContent = label + ' tidak dapat dimuat (library Chart.js tidak tersedia). Muat ulang halaman atau hubungi admin.';
    target.replaceWith(note);
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return Math.round(n) + ' B';
  }

  function formatDuration(seconds) {
    const s = Math.max(0, Number(seconds) || 0);
    if (s >= 86400) return (s / 86400).toFixed(1) + ' hari';
    if (s >= 3600) return (s / 3600).toFixed(1) + ' jam';
    if (s >= 60) return Math.round(s / 60) + ' menit';
    return Math.round(s) + ' detik';
  }

  function setNetwork(s) {
    s = s || {};
    const net = ['WIFI', 'LTE', 'OFFLINE'].includes(String(s.net).toUpperCase())
      ? String(s.net).toUpperCase()
      : 'OFFLINE';
    const badge = document.getElementById('net-badge');
    if (badge) {
      badge.textContent = net === 'WIFI' ? 'Wi-Fi' : net;
      badge.className = 'status-badge ' + (net === 'WIFI' ? 'net-wifi' : net === 'LTE' ? 'net-lte' : 'net-offline');
    }
    const desc = document.getElementById('net-desc');
    if (desc) {
      desc.textContent =
        net === 'WIFI'
          ? 'Terhubung melalui Wi-Fi. LTE tetap siaga sebagai cadangan.'
          : net === 'LTE'
            ? 'Wi-Fi tidak tersedia. Data dikirim melalui jaringan seluler.'
            : 'Perangkat sedang tidak terhubung ke broker. Data lokal tetap berjalan.';
      if (s.sensorFault) desc.textContent += ' Sensor/ADS dalam fault — cek wiring.';
    }
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v || '—'; };
    set('net-ip', s.ip);
    if (net === 'LTE') set('net-signal', s.lteCsq !== null && s.lteCsq !== undefined ? 'CSQ ' + s.lteCsq : null);
    else set('net-signal', s.rssiDbm !== null && s.rssiDbm !== undefined ? s.rssiDbm + ' dBm' : null);
    set('net-lte-state', s.lteState);
    set('net-operator', s.lteOperator);
    const upd = document.getElementById('net-updated');
    if (upd) upd.textContent = 'Status terakhir: ' + (s.lastStatusSeen || s.lastSeen ? new Date(s.lastStatusSeen || s.lastSeen).toLocaleString('id-ID') : '—');

    if (lastNet !== null && lastNet !== net) loadTimeline();
    lastNet = net;
  }

  window.GastraNetworkUpdate = setNetwork;

  function initLteChart() {
    const ctx = document.getElementById('lte-chart');
    if (!ctx) return;
    if (typeof Chart === 'undefined') return chartMissingNote(ctx, 'Grafik pemakaian LTE');
    lteChart = new Chart(ctx, {
      type: 'bar',
      data: { labels: [], datasets: [{ label: 'Pemakaian LTE', data: [], backgroundColor: '#0F766E', borderRadius: 6, maxBarThickness: 38 }] },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: { label: (ctx2) => formatBytes(ctx2.raw) } },
        },
        scales: {
          x: { grid: { display: false }, ticks: { font: { size: 11 }, maxRotation: 0, autoSkip: true } },
          y: { beginAtZero: true, ticks: { font: { size: 11 }, callback: (v) => formatBytes(v) }, grid: { color: '#EDF2F7' } },
        },
      },
    });
  }

  async function loadLteUsage() {
    if (!lteChart) return;
    try {
      const res = await fetch('/api/lte/usage?period=' + encodeURIComponent(ltePeriod));
      const j = await res.json();
      if (!j.ok) return;
      const d = j.data;
      lteChart.data.labels = d.points.map((p) => p.label);
      lteChart.data.datasets[0].data = d.points.map((p) => Number(p.bytes) || 0);
      lteChart.data.datasets[0].backgroundColor = ltePeriod === 'daily' ? '#0F766E' : ltePeriod === 'weekly' ? '#2563EB' : '#7C3AED';
      lteChart.update('none');
      const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = formatBytes(v); };
      set('lte-today', d.summary.todayBytes);
      set('lte-week', d.summary.weekBytes);
      set('lte-month', d.summary.monthBytes);
      set('lte-total', d.totalBytes);
    } catch (_e) { /* biarkan data lama tampil */ }
  }

  async function loadTimeline() {
    const box = document.getElementById('network-timeline');
    if (!box) return;
    try {
      const res = await fetch('/api/network/timeline?range=' + encodeURIComponent(timelineRange));
      const j = await res.json();
      if (!j.ok) return;
      const segs = (j.data.segments || []).filter((s) => s.seconds > 0);
      const total = segs.reduce((a, s) => a + s.seconds, 0);
      box.innerHTML = '';
      if (!segs.length || total <= 0) {
        const empty = document.createElement('div');
        empty.className = 'timeline-empty';
        empty.textContent = 'Belum ada riwayat jaringan.';
        box.appendChild(empty);
      } else {
        for (const s of segs) {
          const net = String(s.net || 'OFFLINE').toUpperCase();
          const cls = net === 'WIFI' ? 'net-wifi-bg' : net === 'LTE' ? 'net-lte-bg' : 'net-offline-bg';
          const el = document.createElement('div');
          el.className = 'timeline-segment ' + cls;
          el.style.width = ((s.seconds / total) * 100).toFixed(4) + '%';
          el.title = net + ' · ' + formatDuration(s.seconds) + ' · ' + new Date(s.start).toLocaleString('id-ID');
          box.appendChild(el);
        }
      }
      const label = document.getElementById('timeline-range-label');
      if (label) label.textContent = timelineRange === '24h' ? '24 jam terakhir' : timelineRange === '7d' ? '7 hari terakhir' : '30 hari terakhir';
    } catch (_e) { /* biarkan timeline lama */ }
  }

  function initGauge() {
    const ctx = document.getElementById('gauge');
    if (!ctx) return;
    if (typeof Chart === 'undefined') return chartMissingNote(ctx, 'Gauge');
    gauge = new Chart(ctx, {
      type: 'doughnut',
      data: {
        datasets: [{
          data: [0, GAUGE_MAX],
          backgroundColor: ['#059669', '#EDF2F7'],
          borderWidth: 0,
          circumference: 180,
          rotation: 270,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '72%',
        animation: false,
        plugins: { legend: { display: false }, tooltip: { enabled: false } },
      },
    });
  }

  function setGauge(ppm, status, lastSeen) {
    const el = document.getElementById('ppm-now');
    if (el) el.textContent = ppm === null || ppm === undefined ? '—' : (ppm > GAUGE_MAX ? '>' + GAUGE_MAX : Number(ppm).toFixed(1));
    const badge = document.getElementById('gauge-status');
    if (badge) {
      badge.textContent = status;
      badge.className = 'status-badge ' + statusClass(status);
    }
    const note = document.getElementById('status-note');
    if (note) {
      note.textContent = STATUS_TEXT[status] || STATUS_TEXT.AMAN;
      note.style.borderColor = statusColor(status);
    }
    if (gauge) {
      const v = Math.min(Math.max(ppm || 0, 0), GAUGE_MAX);
      gauge.data.datasets[0].data = [v, GAUGE_MAX - v];
      gauge.data.datasets[0].backgroundColor = [statusColor(status), '#EDF2F7'];
      gauge.update('none');
    }
    const upd = document.getElementById('ppm-updated');
    if (upd) {
      upd.textContent =
        status === 'OFFLINE'
          ? 'Data terakhir: ' + (lastSeen ? new Date(lastSeen).toLocaleString('id-ID') : '—')
          : 'Diperbarui ' + new Date().toLocaleTimeString('id-ID');
    }
  }

  function initEnvGauges() {
    const tempCtx = document.getElementById('temp-gauge');
    if (tempCtx) {
      if (typeof Chart === 'undefined') {
        chartMissingNote(tempCtx, 'Gauge suhu');
      } else {
        tempGauge = new Chart(tempCtx, {
          type: 'doughnut',
          data: {
            datasets: [{
              data: [0, TEMP_MAX],
              backgroundColor: ['#CBD5E1', '#EDF2F7'],
              borderWidth: 0,
              circumference: 180,
              rotation: 270,
            }],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '72%',
            animation: false,
            plugins: { legend: { display: false }, tooltip: { enabled: false } },
          },
        });
      }
    }

    const gasCtx = document.getElementById('gas-gauge');
    if (gasCtx) {
      if (typeof Chart === 'undefined') {
        chartMissingNote(gasCtx, 'Gauge estimasi gas');
      } else {
        gasGauge = new Chart(gasCtx, {
          type: 'doughnut',
          data: {
            datasets: [{
              data: [0, 100],
              backgroundColor: ['#CBD5E1', '#EDF2F7'],
              borderWidth: 0,
              circumference: 180,
              rotation: 270,
            }],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '72%',
            animation: false,
            plugins: { legend: { display: false }, tooltip: { enabled: false } },
          },
        });
      }
    }

    const nominal = document.getElementById('gas-nominal');
    if (nominal) nominal.textContent = String(GAS_NOMINAL_KG);
  }

  function gasLowColor(label) {
    if (label === 'BAHAYA') return '#DC2626';
    if (label === 'WASPADA') return '#D97706';
    if (label === 'OK') return '#059669';
    return '#CBD5E1';
  }

  function setEnvGauges(s) {
    s = s || {};
    const offline = s.online === false;
    const updated = s.lastEnvSeen || s.lastSeen;
    const updatedText = offline
      ? 'Data terakhir: ' + (updated ? new Date(updated).toLocaleString('id-ID') : '—')
      : updated
        ? 'Diperbarui ' + new Date(updated).toLocaleTimeString('id-ID')
        : 'Menunggu data…';

    // --- Suhu DHT11 -------------------------------------------------------
    const tempEnabled = s.tempEnabled !== false;
    const tempRaw = s.temperatureC;
    const tempValid = tempEnabled && tempRaw !== null && tempRaw !== undefined && Number.isFinite(Number(tempRaw));
    const temp = tempValid ? Number(tempRaw) : null;

    const tempNow = document.getElementById('temp-now');
    if (tempNow) tempNow.textContent = tempValid ? temp.toFixed(1) : '—';
    const tempBadge = document.getElementById('temp-badge');
    if (tempBadge) {
      tempBadge.textContent = offline ? 'OFFLINE' : !tempEnabled ? 'OFF' : (tempValid ? 'OK' : 'N/A');
      tempBadge.className = 'status-badge ' + (tempValid && !offline ? 'status-aman' : 'net-offline');
    }
    const tempNote = document.getElementById('temp-note');
    if (tempNote) {
      const humidity = Number(s.humidityPercent);
      if (offline) {
        tempNote.textContent = 'Perangkat sedang offline — pembacaan suhu tidak tersedia.';
      } else if (!tempEnabled) {
        tempNote.textContent = 'Sensor DHT11 dinonaktifkan di config.h.';
      } else if (!tempValid) {
        tempNote.textContent = 'Sensor DHT11 tidak terbaca. Cek wiring dan suplai 3,3 V.';
      } else if (s.humidityPercent !== null && s.humidityPercent !== undefined && Number.isFinite(humidity)) {
        tempNote.textContent = 'Kelembapan ' + humidity.toFixed(0) + '% · monitoring suhu lemari.';
      } else {
        tempNote.textContent = 'Monitoring suhu lemari (tanpa alarm).';
      }
    }
    const tempUpdated = document.getElementById('temp-updated');
    if (tempUpdated) tempUpdated.textContent = updatedText;
    if (tempGauge) {
      const v = tempValid ? Math.min(Math.max(temp, 0), TEMP_MAX) : 0;
      tempGauge.data.datasets[0].data = [v, TEMP_MAX - v];
      tempGauge.data.datasets[0].backgroundColor = [tempValid ? '#0F766E' : '#CBD5E1', '#EDF2F7'];
      tempGauge.update('none');
    }

    // --- Estimasi sisa gas ------------------------------------------------
    const scaleHardwareEnabled = s.scaleEnabled !== false;
    const scaleMeasurementEnabled = s.scaleMeasurementEnabled !== false;
    const scaleEnabled = scaleHardwareEnabled && scaleMeasurementEnabled;
    const gasKnown =
      scaleEnabled &&
      s.gasKnown === true &&
      s.gasPercent !== null &&
      s.gasPercent !== undefined &&
      Number.isFinite(Number(s.gasPercent));
    const pct = gasKnown ? Math.min(Math.max(Number(s.gasPercent), 0), 100) : 0;
    const gasLabel = gasKnown ? String(s.gasLow || 'OK').toUpperCase() : 'UNKNOWN';

    const gasNow = document.getElementById('gas-now');
    if (gasNow) gasNow.textContent = offline ? '—' : gasKnown ? pct.toFixed(1) : (!scaleEnabled ? 'OFF' : '—');
    const gasUnit = document.getElementById('gas-unit');
    if (gasUnit) gasUnit.style.visibility = !scaleEnabled && !offline ? 'hidden' : '';
    const gasBadge = document.getElementById('gas-badge');
    if (gasBadge) {
      gasBadge.textContent = offline
        ? 'OFFLINE'
        : gasKnown
          ? gasLabel
          : (!scaleHardwareEnabled ? 'OFF' : (!scaleMeasurementEnabled ? 'NONAKTIF' : 'BELUM ADA'));
      gasBadge.className =
        'status-badge ' +
        (!offline && gasKnown
          ? gasLabel === 'BAHAYA'
            ? 'status-bahaya'
            : gasLabel === 'WASPADA'
              ? 'status-waspada'
              : 'status-aman'
          : 'net-offline');
    }

    const gasKgEl = document.getElementById('gas-kg');
    if (gasKgEl) {
      const kg = Number(s.gasKg);
      gasKgEl.textContent = offline
        ? '—'
        : gasKnown
          ? (Number.isFinite(kg) ? kg.toFixed(2) : ((pct / 100) * GAS_NOMINAL_KG).toFixed(2)) +
            ' kg dari ' + GAS_NOMINAL_KG + ' kg'
          : (!scaleEnabled ? 'Timbangan gas dinonaktifkan' : '—');
    }

    const gasNote = document.getElementById('gas-note');
    if (gasNote) {
      if (offline) {
        gasNote.textContent = 'Perangkat sedang offline — estimasi gas tidak tersedia.';
      } else if (!gasKnown) {
        if (!scaleHardwareEnabled) {
          gasNote.textContent = 'Timbangan dinonaktifkan di config.h. Estimasi gas tidak tersedia.';
        } else if (!scaleMeasurementEnabled) {
          gasNote.textContent =
            'Timbangan gas dinonaktifkan lewat web config perangkat. Kalibrasi dan baseline tabung tetap tersimpan.';
        } else {
          gasNote.textContent =
            'Baseline tabung belum diisi. Gunakan menu LCD “Pasang Tabung” atau web config perangkat.';
        }
      } else if (gasLabel === 'BAHAYA') {
        gasNote.textContent = 'Gas hampir habis. Siapkan tabung pengganti sekarang.';
      } else if (gasLabel === 'WASPADA') {
        gasNote.textContent = 'Sisa gas rendah. Siapkan tabung pengganti.';
      } else {
        gasNote.textContent = 'Estimasi dari selisih berat tabung; akurasi tergantung kalibrasi timbangan.';
      }
    }
    if (gasGauge) {
      const showGas = gasKnown && !offline;
      gasGauge.data.datasets[0].data = showGas ? [pct, 100 - pct] : [0, 100];
      gasGauge.data.datasets[0].backgroundColor = [showGas ? gasLowColor(gasLabel) : '#CBD5E1', '#EDF2F7'];
      gasGauge.update('none');
    }
  }

  function onLive(s) {
    s = s || {};
    const offline = s.online === false;
    lastPpm = offline ? null : s.ppm;
    setGauge(offline ? null : s.ppm, offline ? 'OFFLINE' : (s.status || 'AMAN'), s.lastDataSeen || s.lastSeen);
    setNetwork(s);
    try { setEnvGauges(s); } catch (e) { console.error('[gastra] gauge lingkungan gagal diperbarui:', e); }
    if (window.GastraNotify) window.GastraNotify.handleStatus(offline ? 'OFFLINE' : (s.status || 'AMAN'), offline ? null : s.ppm);
  }

  window.GastraLiveUpdate = onLive;

  document.addEventListener('DOMContentLoaded', () => {
    try { initGauge(); } catch (e) { console.error('[gastra] gauge gagal dibuat:', e); }
    try { initEnvGauges(); } catch (e) { console.error('[gastra] gauge lingkungan gagal dibuat:', e); }
    try { initLteChart(); } catch (e) { console.error('[gastra] grafik LTE gagal dibuat:', e); }
    try {
      if (window.GastraTrendPanel) {
        window.GastraTrendPanel.create({
          showCustom: false,
          initialRange: '24H',
          initialMetric: 'ppm',
          refreshMs: 30000,
        });
      }
    } catch (e) { console.error('[gastra] tren historis gagal dibuat:', e); }

    setGauge(null, 'AMAN');
    setEnvGauges({});
    setNetwork({ net: 'OFFLINE' });
    loadLteUsage();
    loadTimeline();
    setInterval(loadLteUsage, 60000);
    setInterval(loadTimeline, 60000);

    document.querySelectorAll('#timeline-range-btns .chip').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#timeline-range-btns .chip').forEach((x) => x.classList.remove('chip-active'));
        b.classList.add('chip-active');
        timelineRange = b.dataset.range;
        loadTimeline();
      });
    });

    document.querySelectorAll('#lte-range-btns .chip').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#lte-range-btns .chip').forEach((x) => x.classList.remove('chip-active'));
        b.classList.add('chip-active');
        ltePeriod = b.dataset.period;
        loadLteUsage();
      });
    });

    if (window.GastraSocket) {
      window.GastraSocket.on('sensor:live', onLive);
    }
    fetch('/api/live').then((r) => r.json()).then((j) => { if (j.ok) onLive(j.data); }).catch(() => {});
  });
})();
