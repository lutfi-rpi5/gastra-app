/* history.js — preset hari/minggu/bulan/tahun + range custom + tabel + CSV.
 * Chart hanya memakai data dari API. Tidak ada titik live yang ditempel ke
 * ujung chart karena titik live memakai `lastSeen` (berubah saat heartbeat/
 * env) dan dulu memotong array ke 600 titik sehingga sumbu waktu kacau.
 * Penyegaran berkala menyinkronkan ulang chart, statistik, dan tabel.
 */
(function () {
  let chart = null;
  let page = 1;
  let envPage = 1;
  const perPage = 20;
  let current = { from: null, to: null, status: '' };
  // Mengikuti waktu "sekarang": preset (Hari ini dst.) dan rentang custom yang
  // ujungnya mendekati sekarang akan ikut bergerak saat penyegaran berkala.
  let liveFollow = true;
  let loadSeq = 0;
  let loadAbort = null;

  function pad2(v) {
    return String(v).padStart(2, '0');
  }

  // Tanggal lokal untuk <input type="date"> (bukan slice ISO UTC yang bisa
  // mundur sehari di WIB saat tengah malam).
  function toISODate(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function presetRange(name) {
    const now = new Date();
    const to = now;
    let from = new Date(now);
    if (name === 'today') from.setHours(0, 0, 0, 0);
    else if (name === 'week') { from.setDate(from.getDate() - 7); }
    else if (name === 'month') { from.setMonth(from.getMonth() - 1); }
    else if (name === 'year') { from.setFullYear(from.getFullYear() - 1); }
    return { from, to };
  }

  function initChart() {
    const ctx = document.getElementById('hist-chart');
    if (!ctx || typeof Chart === 'undefined') return;
    chart = new Chart(ctx, {
      type: 'line',
      data: {
        datasets: [{
          label: 'ppm',
          data: [],
          borderColor: '#0F766E',
          backgroundColor: 'rgba(15,118,110,.08)',
          fill: true,
          tension: 0.2,
          cubicInterpolationMode: 'monotone',
          pointRadius: 0,
          pointHoverRadius: 4,
          borderWidth: 2,
          spanGaps: false,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: 'nearest', axis: 'x', intersect: false },
        plugins: { legend: { display: false } },
        scales: {
          x: {
            type: 'time',
            time: { tooltipFormat: 'dd MMM yyyy HH:mm:ss' },
            ticks: { maxTicksLimit: 8, font: { size: 11 }, maxRotation: 0, autoSkip: true },
            grid: { display: false },
          },
          y: { beginAtZero: true, ticks: { font: { size: 11 } }, grid: { color: '#EDF2F7' } },
        },
      },
    });
  }

  function fmtDT(iso) {
    return new Date(iso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
  }

  function badge(s) {
    const cls = s === 'BAHAYA' ? 'status-bahaya' : s === 'WASPADA' ? 'status-waspada' : 'status-aman';
    return `<span class="status-badge ${cls}">${s}</span>`;
  }

  async function fetchJson(url, signal) {
    const r = await fetch(url, { signal, headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    if (!j.ok) throw new Error(j.message || 'Permintaan gagal');
    return j.data;
  }

  async function loadAll() {
    if (!current.from || !current.to) return;
    if (liveFollow) current.to = new Date();
    const from = current.from;
    const to = current.to;
    const seq = ++loadSeq;
    if (loadAbort) loadAbort.abort();
    loadAbort = new AbortController();

    const q = new URLSearchParams({ from: from.toISOString(), to: to.toISOString(), bucket: 'auto' });
    try {
      const [hist, stats] = await Promise.all([
        fetchJson('/api/history?' + q.toString(), loadAbort.signal),
        fetchJson('/api/stats?' + q.toString(), loadAbort.signal),
      ]);
      if (seq !== loadSeq) return;
      if (chart) {
        chart.options.scales.x.min = from.getTime();
        chart.options.scales.x.max = to.getTime();
        chart.data.datasets[0].data = (hist.points || []).map((p) => ({
          x: new Date(p.t).getTime(),
          y: p.ppm === null || p.ppm === undefined ? null : Number(p.ppm),
        }));
        chart.update('none');
      }
      const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
      set('st-max', stats.max === null || stats.max === undefined ? '—' : Number(stats.max).toFixed(1) + ' ppm');
      set('st-avg', stats.avg === null || stats.avg === undefined ? '—' : Number(stats.avg).toFixed(1) + ' ppm');
      set('st-count', String(stats.sampled || 0));
      set('st-bahaya', String((stats.counts && stats.counts.BAHAYA) || 0) + 'x');
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      console.error('[gastra] riwayat gagal dimuat:', e);
    }

    if (seq === loadSeq) {
      loadTable(from, to);
      loadEnvTable(from, to);
    }
  }

  let tableSeq = 0;
  let envTableSeq = 0;

  function fmtCell(v, digits) {
    if (v === null || v === undefined) return '—';
    const n = Number(v);
    return Number.isFinite(n) ? n.toFixed(digits) : '—';
  }

  async function loadEnvTable(fromArg, toArg) {
    const body = document.getElementById('env-tbl-body');
    if (!body) return;
    body.innerHTML = '<tr><td colspan="6" class="text-center text-muted">Memuat…</td></tr>';
    const from = fromArg || current.from;
    const to = toArg || current.to;
    const seq = ++envTableSeq;
    const q = new URLSearchParams({
      from: from.toISOString(), to: to.toISOString(),
      page: String(envPage), perPage: String(perPage),
    });
    try {
      const data = await fetchJson('/api/env-history/table?' + q.toString());
      if (seq !== envTableSeq) return;
      body.innerHTML = data.rows.length
        ? data.rows.map((x) => `<tr>
            <td>${fmtDT(x.recordedAt)}</td>
            <td class="font-bold">${fmtCell(x.temperatureC, 1)}</td>
            <td>${fmtCell(x.humidity, 1)}</td>
            <td>${fmtCell(x.weightKg, 2)}</td>
            <td class="font-bold">${fmtCell(x.gasPct, 1)}</td>
            <td>${fmtCell(x.gasKg, 2)}</td>
          </tr>`).join('')
        : '<tr><td colspan="6" class="text-center text-muted">Belum ada log suhu/estimasi gas pada rentang ini.</td></tr>';
      const info = document.getElementById('env-pg-info');
      if (info) info.textContent = `Halaman ${data.page} dari ${data.totalPages} · ${data.total} data`;
    } catch (e) {
      if (seq !== envTableSeq) return;
      body.innerHTML = '<tr><td colspan="6" class="text-center text-muted">Gagal memuat.</td></tr>';
    }
  }

  async function downloadEnvCsv() {
    const q = new URLSearchParams({
      from: current.from.toISOString(), to: current.to.toISOString(), page: '1', perPage: '100',
    });
    let rows = [];
    for (let p = 1; p <= 10; p++) {
      q.set('page', String(p));
      try {
        const data = await fetchJson('/api/env-history/table?' + q.toString());
        if (!data.rows.length) break;
        rows = rows.concat(data.rows);
        if (p >= data.totalPages) break;
      } catch (_e) {
        break;
      }
    }
    const cell = (v) => (v === null || v === undefined ? '' : v);
    const csv = 'waktu,suhu_c,kelembapan_pct,berat_kg,estimasi_gas_pct,gas_kg\n' +
      rows.map((x) => [x.recordedAt, cell(x.temperatureC), cell(x.humidity), cell(x.weightKg), cell(x.gasPct), cell(x.gasKg)].join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'gastra-log-lingkungan.csv';
    a.click();
  }

  async function loadTable(fromArg, toArg) {
    const body = document.getElementById('tbl-body');
    if (body) body.innerHTML = '<tr><td colspan="3" class="text-center text-muted">Memuat…</td></tr>';
    const from = fromArg || current.from;
    const to = toArg || current.to;
    const seq = ++tableSeq;
    const q = new URLSearchParams({
      from: from.toISOString(), to: to.toISOString(),
      page: String(page), perPage: String(perPage),
    });
    if (current.status) q.set('status', current.status);
    try {
      const data = await fetchJson('/api/history/table?' + q.toString());
      if (seq !== tableSeq) return;
      if (body) {
        body.innerHTML = data.rows.length
          ? data.rows.map((x) => `<tr><td>${fmtDT(x.recordedAt)}</td><td class="font-bold">${x.ppm.toFixed(1)}</td><td>${badge(x.status)}</td></tr>`).join('')
          : '<tr><td colspan="3" class="text-center text-muted">Tidak ada data pada rentang ini.</td></tr>';
      }
      const info = document.getElementById('pg-info');
      if (info) info.textContent = `Halaman ${data.page} dari ${data.totalPages} · ${data.total} data`;
    } catch (e) {
      if (seq !== tableSeq) return;
      if (body) body.innerHTML = '<tr><td colspan="3" class="text-center text-muted">Gagal memuat.</td></tr>';
    }
  }

  async function downloadCsv() {
    const q = new URLSearchParams({ from: current.from.toISOString(), to: current.to.toISOString(), page: '1', perPage: '100' });
    if (current.status) q.set('status', current.status);
    // Unduh bertahap max 10 halaman (1000 baris) agar ringan di HP.
    let rows = [];
    for (let p = 1; p <= 10; p++) {
      q.set('page', String(p));
      try {
        const data = await fetchJson('/api/history/table?' + q.toString());
        if (!data.rows.length) break;
        rows = rows.concat(data.rows);
        if (p >= data.totalPages) break;
      } catch (_e) {
        break;
      }
    }
    const csv = 'waktu,ppm,status\n' + rows.map((x) => `${x.recordedAt},${x.ppm},${x.status}`).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'gastra-riwayat.csv';
    a.click();
  }

  document.addEventListener('DOMContentLoaded', () => {
    try { initChart(); } catch (e) { console.error('[gastra] grafik riwayat gagal dibuat:', e); }
    const r = presetRange('today');
    current = { ...r, status: '' };
    document.getElementById('f-from').value = toISODate(r.from);
    document.getElementById('f-to').value = toISODate(r.to);

    document.querySelectorAll('#preset-btns .chip').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#preset-btns .chip').forEach((x) => x.classList.remove('chip-active'));
        b.classList.add('chip-active');
        const rr = presetRange(b.dataset.preset);
        current.from = rr.from;
        current.to = rr.to;
        liveFollow = true;
        document.getElementById('f-from').value = toISODate(rr.from);
        document.getElementById('f-to').value = toISODate(rr.to);
        page = 1;
        envPage = 1;
        loadAll();
      });
    });

    document.getElementById('btn-apply').addEventListener('click', () => {
      const f = document.getElementById('f-from').value;
      const t = document.getElementById('f-to').value;
      if (f) current.from = new Date(f + 'T00:00:00');
      if (t) current.to = new Date(t + 'T23:59:59');
      current.status = document.getElementById('f-status').value || '';
      // Ikuti live hanya jika ujung rentang menyentuh waktu sekarang
      // (mis. pengguna memilih tanggal sampai hari ini).
      liveFollow = current.to.getTime() >= Date.now() - 5 * 60 * 1000;
      document.querySelectorAll('#preset-btns .chip').forEach((x) => x.classList.remove('chip-active'));
      page = 1;
      envPage = 1;
      loadAll();
    });

    document.getElementById('pg-prev').addEventListener('click', () => { if (page > 1) { page -= 1; loadTable(); } });
    document.getElementById('pg-next').addEventListener('click', () => { page += 1; loadTable(); });
    document.getElementById('btn-csv').addEventListener('click', downloadCsv);

    document.getElementById('env-pg-prev').addEventListener('click', () => { if (envPage > 1) { envPage -= 1; loadEnvTable(); } });
    document.getElementById('env-pg-next').addEventListener('click', () => { envPage += 1; loadEnvTable(); });
    document.getElementById('btn-csv-env').addEventListener('click', downloadEnvCsv);

    // Penyegaran penuh berkala saat mengikuti live: chart, statistik, dan
    // tabel selalu berasal dari database yang sama.
    setInterval(() => { if (liveFollow) loadAll(); }, 60000);

    loadAll();
  });
})();
