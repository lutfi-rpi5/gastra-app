/* trend-panel.js — kontrol + loader untuk kartu "Tren Historis" gabungan.
 * Dipakai di Dashboard (tanpa opsi Kustom) dan halaman Riwayat (dengan Kustom).
 * Semua data diambil dari /api/history/trend.
 */
(function () {
  const RANGES = {
    '1H': { ms: 3600 * 1000, label: '1 jam' },
    '6H': { ms: 6 * 3600 * 1000, label: '6 jam' },
    '24H': { ms: 24 * 3600 * 1000, label: '24 jam' },
    '7D': { ms: 7 * 24 * 3600 * 1000, label: '7 hari' },
    '30D': { ms: 30 * 24 * 3600 * 1000, label: '30 hari' },
  };

  const METRICS = {
    ppm: {
      key: 'ppm',
      label: 'Kadar Gas',
      unit: 'ppm',
      color: '#0F766E',
      zero: true,
      empty: 'Belum ada data kadar gas pada rentang ini',
      fmt: (v) => nf(v, 1) + ' ppm',
    },
    temp: {
      key: 'temperatureC',
      label: 'Suhu Lemari',
      unit: '°C',
      color: '#D97706',
      zero: false,
      empty: 'Belum ada data suhu lemari pada rentang ini',
      fmt: (v) => nf(v, 1) + ' °C',
    },
    gasPct: {
      key: 'gasPct',
      label: 'Sisa Gas',
      unit: '%',
      color: '#2563EB',
      zero: false,
      empty: 'Belum ada data estimasi sisa gas pada rentang ini',
      fmt: (v) => nf(v, 1) + ' %',
    },
  };

  function pad2(v) {
    return String(v).padStart(2, '0');
  }

  const MONTHS_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

  function fmtDateTime(ms) {
    const d = new Date(ms);
    return `${pad2(d.getDate())} ${MONTHS_ID[d.getMonth()]} ${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function nf(v, digits) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return n.toLocaleString('id-ID', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  }

  function createTrendPanel(opt) {
    opt = opt || {};
    const showCustom = !!opt.showCustom;
    const refreshMs = opt.refreshMs || 60000;
    const metricSeg = document.getElementById('trend-metric-seg');
    const rangeSeg = document.getElementById('trend-range-seg');
    const customBox = document.getElementById('trend-custom-range');
    const cApply = document.getElementById('trend-c-apply');
    const statEl = document.getElementById('trend-stat');
    const chartEl = document.getElementById('trend-chart');
    const loadingEl = document.getElementById('trend-loading');
    if (!chartEl || typeof window.TrendChart === 'undefined') return null;

    const chart = new window.TrendChart(chartEl);
    let metric = opt.initialMetric || 'ppm';
    let range = opt.initialRange || '24H';
    let customFrom = null;
    let customTo = null;
    let seq = 0;
    let abort = null;
    let loadedOnce = false;

    function setActive(parent, attr, value) {
      if (!parent) return;
      parent.querySelectorAll('button').forEach((b) => {
        b.classList.toggle('active', b.dataset[attr] === value);
      });
    }

    function currentWindow() {
      if (range === 'custom') {
        if (!customFrom || !customTo) return null;
        return {
          from: customFrom,
          to: customTo,
          label: `${fmtDateTime(customFrom.getTime())} – ${fmtDateTime(customTo.getTime())}`,
        };
      }
      const def = RANGES[range] || RANGES['24H'];
      const to = new Date();
      const from = new Date(to.getTime() - def.ms);
      return { from, to, label: def.label };
    }

    function renderStat(points, cfg, updatedAt) {
      if (!statEl) return;
      const vals = points
        .map((p) => p[cfg.key])
        .filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v)))
        .map(Number);
      if (!vals.length) {
        statEl.innerHTML = `<span class="trend-stat-title">${cfg.label}</span> · belum ada data pada rentang ini`;
        return;
      }
      const min = Math.min(...vals);
      const max = Math.max(...vals);
      const avg = vals.reduce((a, v) => a + v, 0) / vals.length;
      const dec = 1;
      statEl.innerHTML =
        `<span class="trend-stat-title">${cfg.label}</span> · min <b>${nf(min, dec)}</b>` +
        ` · rata-rata <b>${nf(avg, dec)}</b> · maks <b>${nf(max, dec)}</b> ${cfg.unit}` +
        ` · <b>${vals.length.toLocaleString('id-ID')}</b> titik waktu` +
        ` · <span class="trend-updated">Diperbarui ${updatedAt}</span>`;
    }

    function renderChart(points, cfg, win) {
      const x = points.map((p) => new Date(p.t).getTime());
      const values = points.map((p) => {
        const v = p[cfg.key];
        return v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v);
      });
      const refs = [];
      if (metric === 'ppm' && window.GASTRASET) {
        const s = window.GASTRASET;
        if (Number.isFinite(Number(s.warnPpm))) {
          refs.push({ v: Number(s.warnPpm), label: `Waspada ${s.warnPpm} ppm`, color: '#D97706' });
        }
        if (Number.isFinite(Number(s.dangerPpm))) {
          refs.push({ v: Number(s.dangerPpm), label: `Bahaya ${s.dangerPpm} ppm`, color: '#DC2626' });
        }
      }
      const fromMs = win.from.getTime();
      const toMs = win.to.getTime();
      const xMin = x.length ? Math.min(fromMs, x[0]) : fromMs;
      const xMax = x.length ? Math.max(toMs, x[x.length - 1]) : toMs;
      const markers = [];
      if (metric === 'ppm') {
        for (let k = 0; k < points.length; k += 1) {
          const st = String(points[k].status || '').toUpperCase();
          const v = values[k];
          if (v === null || v === undefined || !Number.isFinite(Number(v))) continue;
          if (st === 'BAHAYA' || st === 'WASPADA') {
            markers.push({
              k,
              v: Number(v),
              color: st === 'BAHAYA' ? '#DC2626' : '#D97706',
            });
          }
        }
      }
      const series = {
        name: cfg.label,
        color: cfg.color,
        data: values,
        fill: true,
        width: 2.2,
        fmt:
          metric === 'gasPct'
            ? (v, k) => {
                const kg = points[k] ? Number(points[k].gasKg) : NaN;
                let text = nf(v, 1) + ' %';
                if (Number.isFinite(kg)) text += ` (${nf(kg, 2)} kg)`;
                return text;
              }
            : cfg.fmt,
      };
      const tipNote =
        metric === 'ppm'
          ? (k) => {
              const pt = points[k];
              if (!pt) return '';
              const parts = [];
              if (pt.status) parts.push('Status ' + pt.status);
              if (pt.ppmAvg !== null && pt.ppmAvg !== undefined && Number(pt.ppmAvg) !== Number(pt.ppm)) {
                parts.push('rata-rata ' + nf(pt.ppmAvg, 1) + ' ppm');
              }
              return parts.join(' · ');
            }
          : null;
      chart.setData({
        x,
        xMin,
        xMax,
        series: [series],
        fmtY: (v) => nf(v, metric === 'gasPct' ? 0 : 1),
        zero: cfg.zero,
        refs,
        markers,
        tipNote,
        empty: cfg.empty,
      });
    }

    async function load(meta) {
      const win = currentWindow();
      if (!win) return;
      meta = meta || {};
      const reason = meta.reason || 'range';
      const mySeq = ++seq;
      if (abort) abort.abort();
      abort = new AbortController();
      if (!loadedOnce && loadingEl) loadingEl.classList.remove('hidden');
      if (meta.notify !== false && opt.onRangeChange) {
        try {
          opt.onRangeChange(
            { from: win.from, to: win.to, label: win.label, range, metric },
            { reason }
          );
        } catch (e) {
          console.error('[gastra] onRangeChange gagal:', e);
        }
      }
      const q = new URLSearchParams({
        from: win.from.toISOString(),
        to: win.to.toISOString(),
        bucket: 'auto',
      });
      try {
        const res = await fetch('/api/history/trend?' + q.toString(), {
          signal: abort.signal,
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const j = await res.json();
        if (!j.ok) throw new Error(j.message || 'Permintaan gagal');
        if (mySeq !== seq) return;
        const points = j.data.points || [];
        const cfg = METRICS[metric] || METRICS.ppm;
        renderChart(points, cfg, win);
        renderStat(points, cfg, new Date().toLocaleTimeString('id-ID'));
        loadedOnce = true;
        if (loadingEl) loadingEl.classList.add('hidden');
      } catch (e) {
        if (e && e.name === 'AbortError') return;
        console.error('[gastra] gagal memuat tren historis:', e);
        if (mySeq === seq) {
          loadedOnce = true;
          if (loadingEl) loadingEl.classList.add('hidden');
          if (statEl) statEl.textContent = 'Gagal memuat data tren. Mencoba lagi pada pembaruan berikutnya.';
        }
      }
    }

    function bind() {
      if (metricSeg) {
        metricSeg.addEventListener('click', (e) => {
          const b = e.target.closest('button[data-metric]');
          if (!b) return;
          metric = b.dataset.metric;
          setActive(metricSeg, 'metric', metric);
          load({ reason: 'metric', notify: false });
        });
      }
      if (rangeSeg) {
        rangeSeg.addEventListener('click', (e) => {
          const b = e.target.closest('button[data-range]');
          if (!b) return;
          const r = b.dataset.range;
          range = r;
          setActive(rangeSeg, 'range', r);
          if (r === 'custom') {
            if (customBox) customBox.classList.add('show');
            if (window.GastraDateTime) {
              if (!window.GastraDateTime.hasPickerValue('trend-c-from')) {
                window.GastraDateTime.setPicker('trend-c-from', new Date(Date.now() - 3 * 24 * 3600 * 1000));
              }
              if (!window.GastraDateTime.hasPickerValue('trend-c-to')) {
                window.GastraDateTime.setPicker('trend-c-to', new Date());
              }
            }
            return;
          }
          if (customBox) customBox.classList.remove('show');
          customFrom = null;
          customTo = null;
          load({ reason: 'range' });
        });
      }
      if (cApply) {
        cApply.addEventListener('click', () => {
          const picker = window.GastraDateTime;
          const a = picker ? picker.readPickerMs('trend-c-from') : NaN;
          const b = picker ? picker.readPickerMs('trend-c-to') : NaN;
          if (!Number.isFinite(a) || !Number.isFinite(b)) {
            if (window.GastraToast) window.GastraToast('Pilih tanggal & jam Dari dan Sampai.');
            return;
          }
          if (a >= b) {
            if (window.GastraToast) window.GastraToast('Waktu Dari harus lebih awal dari Sampai.');
            return;
          }
          customFrom = new Date(a);
          customTo = new Date(b);
          load({ reason: 'custom' });
        });
      }
    }

    bind();
    setActive(metricSeg, 'metric', metric);
    setActive(rangeSeg, 'range', range);
    load({ reason: 'initial' });
    setInterval(() => {
      if (range !== 'custom' && !document.hidden) load({ reason: 'refresh' });
    }, refreshMs);

    return {
      getRange: () => {
        const w = currentWindow();
        return w ? { from: w.from, to: w.to, label: w.label, range } : null;
      },
      reload: (reason) => load({ reason: reason || 'range' }),
    };
  }

  window.GastraTrendPanel = { create: createTrendPanel };
})();
