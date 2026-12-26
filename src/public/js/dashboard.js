/* dashboard.js — gauge + grafik Blynk-style + statistik.
 * Ambang & skala gauge TIDAK di-hardcode di sini: dashboard.ejs menyuntikkan
 * window.GASTRASET dari server (satu sumber dengan halaman Pengaturan dan
 * firmware ESP32 — lihat alur topik config di mqtt.service.js). */
(function () {
  const SET = window.GASTRASET || { warnPpm: 1000, dangerPpm: 2000, gaugeMaxPpm: 1000 };
  const GAUGE_MAX = Number(SET.gaugeMaxPpm) > 0 ? Number(SET.gaugeMaxPpm) : 1000;
  const TEMP_MAX = Number(SET.tempGaugeMaxC) > 0 ? Number(SET.tempGaugeMaxC) : 50;
  const GAS_NOMINAL_KG = Number(SET.gasNominalKg) > 0 ? Number(SET.gasNominalKg) : 3;
  let gauge = null;
  let tempGauge = null;
  let gasGauge = null;
  let chart = null;
  let tempChart = null;
  let gasTrendChart = null;
  let lteChart = null;
  // Harus SAMA dengan tombol chip-active di dashboard.ejs.
  // Dulu default '24H' padahal chip menandai "1 Jam", sehingga rentang yang
  // tampil bisa tampak "salah" dibanding tombol yang menyala.
  let currentRange = '1H';
  let envRange = '24H';
  let lastPpm = null;
  let ltePeriod = 'daily';
  let timelineRange = '24h';
  let lastNet = null;

  const STATUS_TEXT = {
    AMAN: 'Kondisi dapur aman. Tidak ada indikasi kebocoran gas.',
    WASPADA: 'Ada peningkatan kadar gas. Periksa kompor, selang, dan regulator. Buka ventilasi.',
    BAHAYA: 'Konsentrasi gas berbahaya. Matikan sumber gas, buka ventilasi, jangan nyalakan api atau listrik.',
  };

  function statusClass(s) {
    return s === 'BAHAYA' ? 'status-bahaya' : s === 'WASPADA' ? 'status-waspada' : 'status-aman';
  }
  function statusColor(s) {
    return s === 'BAHAYA' ? '#DC2626' : s === 'WASPADA' ? '#D97706' : '#059669';
  }

  function chartMissingNote(target, label) {
    // Chart.js gagal dimuat: jangan diam-diam kosong — tampilkan pesan agar
    // admin tahu penyebabnya, bukan mengira tidak ada data.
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

  // app.js memakai ini untuk status heartbeat (tanpa menambah titik grafik gas).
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
      lteChart.update();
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
        plugins: { legend: { display: false }, tooltip: { enabled: false } },
      },
    });
  }

  function setGauge(ppm, status) {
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
    if (upd) upd.textContent = 'Diperbarui ' + new Date().toLocaleTimeString('id-ID');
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
    const updated = s.lastEnvSeen || s.lastSeen;
    const updatedText = updated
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
      tempBadge.textContent = !tempEnabled ? 'OFF' : (tempValid ? 'OK' : 'N/A');
      tempBadge.className = 'status-badge ' + (tempValid ? 'status-aman' : 'net-offline');
    }
    const tempNote = document.getElementById('temp-note');
    if (tempNote) {
      const humidity = Number(s.humidityPercent);
      if (!tempEnabled) {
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
    const scaleEnabled = s.scaleEnabled !== false;
    const gasKnown =
      s.gasKnown === true &&
      s.gasPercent !== null &&
      s.gasPercent !== undefined &&
      Number.isFinite(Number(s.gasPercent));
    const pct = gasKnown ? Math.min(Math.max(Number(s.gasPercent), 0), 100) : 0;
    const gasLabel = gasKnown ? String(s.gasLow || 'OK').toUpperCase() : 'UNKNOWN';

    const gasNow = document.getElementById('gas-now');
    if (gasNow) gasNow.textContent = gasKnown ? pct.toFixed(1) : '—';
    const gasBadge = document.getElementById('gas-badge');
    if (gasBadge) {
      gasBadge.textContent = gasKnown ? gasLabel : (scaleEnabled ? 'BELUM ADA' : 'OFF');
      gasBadge.className =
        'status-badge ' +
        (gasKnown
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
      gasKgEl.textContent = gasKnown
        ? (Number.isFinite(kg) ? kg.toFixed(2) : ((pct / 100) * GAS_NOMINAL_KG).toFixed(2)) +
          ' kg dari ' + GAS_NOMINAL_KG + ' kg'
        : '—';
    }

    const gasNote = document.getElementById('gas-note');
    if (gasNote) {
      if (!gasKnown) {
        gasNote.textContent = scaleEnabled
          ? 'Baseline tabung belum diisi. Gunakan menu LCD “Pasang Tabung” atau web config perangkat.'
          : 'Timbangan dinonaktifkan di config.h. Estimasi gas tidak tersedia.';
      } else if (gasLabel === 'BAHAYA') {
        gasNote.textContent = 'Gas hampir habis. Siapkan tabung pengganti sekarang.';
      } else if (gasLabel === 'WASPADA') {
        gasNote.textContent = 'Sisa gas rendah. Siapkan tabung pengganti.';
      } else {
        gasNote.textContent = 'Estimasi dari selisih berat tabung; akurasi tergantung kalibrasi timbangan.';
      }
    }
    if (gasGauge) {
      gasGauge.data.datasets[0].data = gasKnown ? [pct, 100 - pct] : [0, 100];
      gasGauge.data.datasets[0].backgroundColor = [gasKnown ? gasLowColor(gasLabel) : '#CBD5E1', '#EDF2F7'];
      gasGauge.update('none');
    }
  }

  /* ---------------------------------------------------------------------
   * Chart deret waktu (dipakai grafik kadar gas + tren lingkungan).
   * Prinsip yang membuat timeline stabil:
   *  - Data 100% berasal dari API (database), TIDAK ada titik live yang
   *    ditempel ke ujung chart. Titik live dulu memakai `lastSeen` yang ikut
   *    berubah saat heartbeat/env, sehingga garis seolah berubah sendiri.
   *  - Tidak ada pemotongan array di klien (dulu MAX_POINTS=600 menghapus
   *    sebagian besar data 24 jam segera setelah satu event live masuk).
   *  - Rentang sumbu X = from/to yang SAMA dengan yang dikirim ke API, dan
   *    setiap permintaan punya nomor urut + AbortController agar respons
   *    lama tidak menimpa tombol rentang yang lebih baru.
   *  - Interpolasi monotone mencegah kurva membelok melewati titik data.
   * ------------------------------------------------------------------- */
  function baseLineOptions(cfg) {
    const y = {
      beginAtZero: cfg.beginAtZero !== false,
      ticks: { font: { size: 11 } },
      grid: { color: '#EDF2F7' },
    };
    if (cfg.max !== undefined) y.max = cfg.max;
    if (cfg.grace !== undefined) y.grace = cfg.grace;
    if (cfg.yTick) y.ticks.callback = cfg.yTick;
    return {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'nearest', axis: 'x', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: cfg.tooltipLabel } },
      },
      scales: {
        x: {
          type: 'time',
          time: { tooltipFormat: 'dd MMM yyyy HH:mm:ss' },
          ticks: { maxTicksLimit: 7, font: { size: 11 }, maxRotation: 0, autoSkip: true },
          grid: { display: false },
        },
        y,
      },
    };
  }

  function createLineChart(canvas, cfg) {
    return new Chart(canvas, {
      type: 'line',
      data: {
        datasets: [{
          label: cfg.label,
          data: [],
          borderColor: cfg.color,
          backgroundColor: cfg.fill || 'rgba(15,118,110,.08)',
          fill: true,
          tension: 0.2,
          cubicInterpolationMode: 'monotone',
          pointRadius: 0,
          pointHoverRadius: 4,
          borderWidth: 2,
          spanGaps: false,
        }],
      },
      options: baseLineOptions(cfg),
    });
  }

  function initChart() {
    const ctx = document.getElementById('hist-chart');
    if (!ctx) return;
    if (typeof Chart === 'undefined') return chartMissingNote(ctx, 'Grafik riwayat');
    chart = createLineChart(ctx, {
      label: 'ppm',
      color: '#0F766E',
      fill: 'rgba(15,118,110,.08)',
      beginAtZero: true,
      tooltipLabel: (c) => {
        const v = c.parsed ? c.parsed.y : null;
        return v === null || v === undefined ? 'Tidak ada data' : 'Kadar gas: ' + Number(v).toFixed(1) + ' ppm';
      },
    });
  }

  function initEnvCharts() {
    const tempCtx = document.getElementById('temp-chart');
    if (tempCtx) {
      if (typeof Chart === 'undefined') {
        chartMissingNote(tempCtx, 'Tren suhu lemari');
      } else {
        tempChart = createLineChart(tempCtx, {
          label: 'Suhu (°C)',
          color: '#0F766E',
          fill: 'rgba(15,118,110,.08)',
          beginAtZero: false,
          grace: '10%',
          tooltipLabel: (c) => {
            const v = c.parsed ? c.parsed.y : null;
            return v === null || v === undefined ? 'Tidak ada data' : 'Suhu: ' + Number(v).toFixed(1) + ' °C';
          },
        });
      }
    }

    const gasCtx = document.getElementById('gas-trend-chart');
    if (gasCtx) {
      if (typeof Chart === 'undefined') {
        chartMissingNote(gasCtx, 'Tren estimasi sisa gas');
      } else {
        gasTrendChart = createLineChart(gasCtx, {
          label: 'Estimasi gas (%)',
          color: '#2563EB',
          fill: 'rgba(37,99,235,.08)',
          beginAtZero: true,
          max: 100,
          yTick: (v) => v + '%',
          tooltipLabel: (c) => {
            const v = c.parsed ? c.parsed.y : null;
            if (v === null || v === undefined) return 'Tidak ada data';
            let text = 'Sisa gas: ' + Number(v).toFixed(1) + '%';
            const kg = c.raw && Number(c.raw.gasKg);
            if (Number.isFinite(kg)) text += ' (' + kg.toFixed(2) + ' kg)';
            return text;
          },
        });
      }
    }
  }

  function rangeToMs(r) {
    if (r === '1H') return 3600 * 1000;
    if (r === '6H') return 6 * 3600 * 1000;
    if (r === '7D') return 7 * 24 * 3600 * 1000;
    return 24 * 3600 * 1000;
  }

  function setText(id, value) {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  }

  async function fetchJson(url, signal) {
    const res = await fetch(url, { signal, headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const j = await res.json();
    if (!j.ok) throw new Error(j.message || 'Permintaan gagal');
    return j.data;
  }

  let historySeq = 0;
  let historyAbort = null;

  async function loadHistory() {
    if (!chart) return;
    const seq = ++historySeq;
    if (historyAbort) historyAbort.abort();
    historyAbort = new AbortController();
    const range = currentRange;
    const to = new Date();
    const from = new Date(to.getTime() - rangeToMs(range));
    const q = new URLSearchParams({ from: from.toISOString(), to: to.toISOString(), bucket: 'auto' });
    try {
      const [hist, stats] = await Promise.all([
        fetchJson('/api/history?' + q.toString(), historyAbort.signal),
        fetchJson('/api/stats?' + q.toString(), historyAbort.signal),
      ]);
      if (seq !== historySeq) return;
      chart.options.scales.x.min = from.getTime();
      chart.options.scales.x.max = to.getTime();
      chart.data.datasets[0].data = (hist.points || []).map((p) => ({
        x: new Date(p.t).getTime(),
        y: p.ppm === null || p.ppm === undefined ? null : Number(p.ppm),
      }));
      chart.update('none');
      setText('st-max', stats.max === null || stats.max === undefined ? '—' : Number(stats.max).toFixed(1) + ' ppm');
      setText('st-avg', stats.avg === null || stats.avg === undefined ? '—' : Number(stats.avg).toFixed(1) + ' ppm');
      setText('st-waspada', String((stats.counts && stats.counts.WASPADA) || 0) + 'x');
      setText('st-bahaya', String((stats.counts && stats.counts.BAHAYA) || 0) + 'x');
      setText('hist-updated', 'Diperbarui ' + new Date().toLocaleTimeString('id-ID'));
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      console.error('[gastra] gagal memuat riwayat kadar gas:', e);
      if (seq === historySeq) setText('hist-updated', 'Gagal memuat, mencoba lagi…');
    }
  }

  let envSeq = 0;
  let envAbort = null;

  function toggleEmpty(id, show) {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('hidden', !show);
  }

  function formatEnvStats(stats, field, unit, digits, ids) {
    const s = (stats && stats[field]) || { min: null, max: null, avg: null, n: 0 };
    const fmt = (v) => (v === null || v === undefined ? '—' : Number(v).toFixed(digits) + ' ' + unit);
    setText(ids.min, fmt(s.min));
    setText(ids.max, fmt(s.max));
    setText(ids.avg, fmt(s.avg));
  }

  async function loadEnvHistory() {
    if (!tempChart && !gasTrendChart) return;
    const seq = ++envSeq;
    if (envAbort) envAbort.abort();
    envAbort = new AbortController();
    const to = new Date();
    const from = new Date(to.getTime() - rangeToMs(envRange));
    const q = new URLSearchParams({ from: from.toISOString(), to: to.toISOString(), bucket: 'auto' });
    try {
      const data = await fetchJson('/api/env-history?' + q.toString(), envAbort.signal);
      if (seq !== envSeq) return;
      const points = data.points || [];
      const tempPoints = points.map((p) => ({
        x: new Date(p.t).getTime(),
        y: p.temperatureC === null || p.temperatureC === undefined ? null : Number(p.temperatureC),
      }));
      const gasPoints = points.map((p) => ({
        x: new Date(p.t).getTime(),
        y: p.gasPct === null || p.gasPct === undefined ? null : Number(p.gasPct),
        gasKg: p.gasKg === null || p.gasKg === undefined ? null : Number(p.gasKg),
      }));
      if (tempChart) {
        tempChart.options.scales.x.min = from.getTime();
        tempChart.options.scales.x.max = to.getTime();
        tempChart.data.datasets[0].data = tempPoints;
        tempChart.update('none');
      }
      if (gasTrendChart) {
        gasTrendChart.options.scales.x.min = from.getTime();
        gasTrendChart.options.scales.x.max = to.getTime();
        gasTrendChart.data.datasets[0].data = gasPoints;
        gasTrendChart.update('none');
      }
      const tempHasData = tempPoints.some((p) => p.y !== null && Number.isFinite(p.y));
      const gasHasData = gasPoints.some((p) => p.y !== null && Number.isFinite(p.y));
      toggleEmpty('temp-trend-empty', !tempHasData);
      toggleEmpty('gas-trend-empty', !gasHasData);
      const stats = data.stats || {};
      formatEnvStats(stats, 'temperatureC', '°C', 1, { min: 'env-temp-min', max: 'env-temp-max', avg: 'env-temp-avg' });
      formatEnvStats(stats, 'gasPct', '%', 1, { min: 'env-gas-min', max: 'env-gas-max', avg: 'env-gas-avg' });
      const stamp = 'Diperbarui ' + new Date().toLocaleTimeString('id-ID');
      setText('env-temp-updated', stamp);
      setText('env-gas-updated', stamp);
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      console.error('[gastra] gagal memuat tren lingkungan:', e);
    }
  }

  function onLive(s) {
    lastPpm = s.ppm;
    setGauge(s.ppm, s.status || 'AMAN');
    setNetwork(s);
    try { setEnvGauges(s); } catch (e) { console.error('[gastra] gauge lingkungan gagal diperbarui:', e); }
    if (window.GastraNotify) window.GastraNotify.handleStatus(s.status || 'AMAN', s.ppm);
  }

  // Dipakai fallback polling di app.js saat socket.io tidak mengalirkan data,
  // agar gauge tetap menampilkan pembacaan terbaru tanpa menunggu socket.
  window.GastraLiveUpdate = onLive;

  document.addEventListener('DOMContentLoaded', () => {
    // try/catch terpisah: satu komponen gagal tidak boleh mematikan yang lain
    // (pelajaran dari bug skala waktu yang dulu mematikan seluruh dashboard).
    try { initGauge(); } catch (e) { console.error('[gastra] gauge gagal dibuat:', e); }
    try { initEnvGauges(); } catch (e) { console.error('[gastra] gauge lingkungan gagal dibuat:', e); }
    try { initChart(); } catch (e) { console.error('[gastra] grafik gagal dibuat:', e); }
    try { initEnvCharts(); } catch (e) { console.error('[gastra] grafik lingkungan gagal dibuat:', e); }
    try { initLteChart(); } catch (e) { console.error('[gastra] grafik LTE gagal dibuat:', e); }
    setGauge(null, 'AMAN');
    setEnvGauges({});
    setNetwork({ net: 'OFFLINE' });
    loadHistory();
    loadEnvHistory();
    loadLteUsage();
    loadTimeline();
    setInterval(loadHistory, 30000);
    setInterval(loadEnvHistory, 30000);
    setInterval(loadLteUsage, 60000);
    setInterval(loadTimeline, 60000);

    document.querySelectorAll('#range-btns .chip').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#range-btns .chip').forEach((x) => x.classList.remove('chip-active'));
        b.classList.add('chip-active');
        currentRange = b.dataset.range;
        loadHistory();
      });
    });

    document.querySelectorAll('#env-range-btns .chip').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#env-range-btns .chip').forEach((x) => x.classList.remove('chip-active'));
        b.classList.add('chip-active');
        envRange = b.dataset.range;
        loadEnvHistory();
      });
    });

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
