/* history.js — halaman Riwayat:
 *  - Kartu Tren Historis (TrendPanel, filter sendiri)
 *  - Datalog gabungan dengan rentang waktu sendiri (independen dari chart),
 *    rentang kustom sampai jam & menit, pencarian, pagination, dan CSV.
 */
(function () {
  function perPage() {
    return window.matchMedia && window.matchMedia('(max-width: 639px)').matches ? 8 : 20;
  }
  const RANGES = {
    '1H': { ms: 3600 * 1000, label: '1 jam' },
    '6H': { ms: 6 * 3600 * 1000, label: '6 jam' },
    '24H': { ms: 24 * 3600 * 1000, label: '24 jam' },
    '7D': { ms: 7 * 24 * 3600 * 1000, label: '7 hari' },
    '30D': { ms: 30 * 24 * 3600 * 1000, label: '30 hari' },
  };
  const MONTHS_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

  let logRange = '24H';
  let customFrom = null;
  let customTo = null;
  let currentFrom = null;
  let currentTo = null;
  let currentLabel = '24 jam';
  let page = 1;
  let searchTimer = null;
  let tableSeq = 0;
  let tableAbort = null;
  let logView = 'grid';

  function pad2(v) {
    return String(v).padStart(2, '0');
  }

  function fmtDateTime(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return `${pad2(d.getDate())} ${MONTHS_ID[d.getMonth()]} ${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function fmtRangeDate(ms) {
    const d = new Date(ms);
    return `${pad2(d.getDate())} ${MONTHS_ID[d.getMonth()]} ${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function badge(status) {
    if (!status) return '<span class="text-muted">—</span>';
    const cls = status === 'BAHAYA' ? 'status-bahaya' : status === 'WASPADA' ? 'status-waspada' : 'status-aman';
    return `<span class="status-badge ${cls}">${status}</span>`;
  }

  function fmtCell(v, digits) {
    if (v === null || v === undefined) return '—';
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return n.toLocaleString('id-ID', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  }

  function computeWindow() {
    if (logRange === 'custom') {
      if (!customFrom || !customTo) return null;
      return {
        from: customFrom,
        to: customTo,
        label: `${fmtRangeDate(customFrom.getTime())} – ${fmtRangeDate(customTo.getTime())}`,
      };
    }
    const def = RANGES[logRange] || RANGES['24H'];
    const to = new Date();
    const from = new Date(to.getTime() - def.ms);
    return { from, to, label: def.label };
  }

  function updateRangeLabel() {
    const label = document.getElementById('log-range');
    if (label) label.textContent = `Rentang: ${currentLabel}`;
  }

  function applyWindow(preservePage) {
    const win = computeWindow();
    if (!win) return false;
    currentFrom = win.from;
    currentTo = win.to;
    currentLabel = win.label;
    updateRangeLabel();
    if (!preservePage) page = 1;
    return true;
  }

  function searchValue() {
    const el = document.getElementById('log-search');
    const v = el ? el.value.trim() : '';
    const resetEl = document.getElementById('log-reset');
    if (resetEl) resetEl.classList.toggle('hidden', !v);
    return v;
  }

  function buildQuery(extra) {
    const q = new URLSearchParams({
      from: currentFrom.toISOString(),
      to: currentTo.toISOString(),
      page: String(page),
      perPage: String(perPage()),
    });
    const search = searchValue();
    if (search) q.set('search', search);
    if (extra) {
      Object.keys(extra).forEach((k) => q.set(k, String(extra[k])));
    }
    return q;
  }

  async function fetchJson(url, signal) {
    const r = await fetch(url, { signal, headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    if (!j.ok) throw new Error(j.message || 'Permintaan gagal');
    return j.data;
  }

  async function loadTable() {
    const body = document.getElementById('tbl-body');
    if (!body || !currentFrom || !currentTo) return;
    body.innerHTML = '<tr><td colspan="8" class="text-center text-muted">Memuat…</td></tr>';
    const seq = ++tableSeq;
    if (tableAbort) tableAbort.abort();
    tableAbort = new AbortController();
    try {
      const data = await fetchJson('/api/datalog?' + buildQuery().toString(), tableAbort.signal);
      if (seq !== tableSeq) return;
      if (data.totalPages < page && data.totalPages >= 1) {
        page = data.totalPages;
        loadTable();
        return;
      }
      body.innerHTML = data.rows.length
        ? data.rows
            .map(
              (x) => `<tr>
                <td data-label="Waktu" class="whitespace-nowrap">${fmtDateTime(x.recordedAt)}</td>
                <td data-label="Kadar Gas" class="font-bold">${fmtCell(x.ppm, 1)}</td>
                <td data-label="Status">${badge(x.status)}</td>
                <td data-label="Suhu Lemari">${fmtCell(x.temperatureC, 1)}</td>
                <td data-label="Kelembapan">${fmtCell(x.humidity, 1)}</td>
                <td data-label="Berat">${fmtCell(x.weightKg, 2)}</td>
                <td data-label="Sisa Gas" class="font-bold">${fmtCell(x.gasPct, 1)}</td>
                <td data-label="Gas">${fmtCell(x.gasKg, 2)}</td>
              </tr>`
            )
            .join('')
        : '<tr><td colspan="8" class="text-center text-muted" style="padding:26px">Tidak ada rekaman yang sesuai filter.</td></tr>';
      const info = document.getElementById('pg-info');
      if (info) {
        const start = data.total ? (data.page - 1) * data.perPage + 1 : 0;
        const end = data.total ? Math.min(data.total, start + data.rows.length - 1) : 0;
        info.textContent = data.total
          ? `Menampilkan ${start.toLocaleString('id-ID')}–${end.toLocaleString('id-ID')} dari ${data.total.toLocaleString('id-ID')} baris`
          : '0 baris';
      }
      const now = document.getElementById('pg-now');
      if (now) now.textContent = `${data.page} / ${data.totalPages}`;
      const prev = document.getElementById('pg-prev');
      const next = document.getElementById('pg-next');
      if (prev) prev.disabled = data.page <= 1;
      if (next) next.disabled = data.page >= data.totalPages;
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      console.error('[gastra] datalog gagal dimuat:', e);
      if (seq !== tableSeq) return;
      body.innerHTML = '<tr><td colspan="8" class="text-center text-muted" style="padding:26px">Gagal memuat datalog.</td></tr>';
    }
  }

  async function downloadCsv() {
    if (!currentFrom || !currentTo) return;
    const btn = document.getElementById('btn-csv');
    if (btn) btn.disabled = true;
    const rows = [];
    const maxRows = 5000;
    try {
      for (let p = 1; p <= Math.ceil(maxRows / 100); p += 1) {
        const data = await fetchJson('/api/datalog?' + buildQuery({ page: p, perPage: 100 }).toString());
        if (!data.rows.length) break;
        rows.push(...data.rows);
        if (p >= data.totalPages) break;
      }
      if (!rows.length) {
        if (window.GastraToast) window.GastraToast('Tidak ada data untuk diunduh.');
        return;
      }
      const cell = (v, digits) => (v === null || v === undefined ? '' : digits === null ? String(v) : Number(v).toFixed(digits));
      const head = 'waktu,kadar_gas_ppm,status,suhu_lemari_c,kelembapan_pct,berat_kg,sisa_gas_pct,gas_kg';
      const lines = rows.map((x) =>
        [
          x.recordedAt,
          cell(x.ppm, 1),
          cell(x.status, null),
          cell(x.temperatureC, 1),
          cell(x.humidity, 1),
          cell(x.weightKg, 2),
          cell(x.gasPct, 1),
          cell(x.gasKg, 2),
        ].join(',')
      );
      const blob = new Blob([head + '\n' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `gastra-datalog-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      if (window.GastraToast) window.GastraToast(`Berhasil mengunduh ${rows.length.toLocaleString('id-ID')} baris CSV.`);
    } catch (e) {
      console.error('[gastra] unduh CSV gagal:', e);
      if (window.GastraToast) window.GastraToast('Gagal mengunduh CSV.');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function setActiveRange(range) {
    document.querySelectorAll('#log-range-seg button').forEach((b) => {
      b.classList.toggle('active', b.dataset.range === range);
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    const searchEl = document.getElementById('log-search');
    const resetEl = document.getElementById('log-reset');
    const prevBtn = document.getElementById('pg-prev');
    const nextBtn = document.getElementById('pg-next');
    const csvBtn = document.getElementById('btn-csv');
    const rangeSeg = document.getElementById('log-range-seg');
    const customBox = document.getElementById('log-custom-range');
    const cApply = document.getElementById('log-c-apply');
    const datalogCard = document.querySelector('.datalog-card');
    const viewSwitch = document.getElementById('log-view-switch');

    function applyLogView(view, persist) {
      logView = view === 'table' ? 'table' : 'grid';
      if (datalogCard) {
        datalogCard.classList.toggle('view-grid', logView === 'grid');
        datalogCard.classList.toggle('view-table', logView === 'table');
      }
      if (viewSwitch) {
        viewSwitch.querySelectorAll('button[data-view]').forEach((b) => {
          const active = b.dataset.view === logView;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
      }
      if (persist) {
        try { localStorage.setItem('gastra_datalog_view', logView); } catch (_e) { /* abaikan */ }
      }
    }
    try {
      const savedView = localStorage.getItem('gastra_datalog_view');
      if (savedView === 'table' || savedView === 'grid') logView = savedView;
    } catch (_e) { /* abaikan */ }
    applyLogView(logView, false);
    if (viewSwitch) {
      viewSwitch.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-view]');
        if (!b) return;
        applyLogView(b.dataset.view, true);
      });
    }

    if (searchEl) {
      searchEl.addEventListener('input', () => {
        searchValue();
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
          page = 1;
          loadTable();
        }, 300);
      });
    }
    if (resetEl) {
      resetEl.addEventListener('click', () => {
        if (searchEl) searchEl.value = '';
        searchValue();
        page = 1;
        loadTable();
      });
    }
    if (prevBtn) {
      prevBtn.addEventListener('click', () => {
        if (page > 1) {
          page -= 1;
          loadTable();
        }
      });
    }
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        page += 1;
        loadTable();
      });
    }
    if (csvBtn) csvBtn.addEventListener('click', downloadCsv);

    if (rangeSeg) {
      rangeSeg.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-range]');
        if (!b) return;
        logRange = b.dataset.range;
        setActiveRange(logRange);
        if (logRange === 'custom') {
          if (customBox) customBox.classList.add('show');
          const picker = window.GastraDateTime;
          if (picker) {
            if (!picker.hasPickerValue('log-c-from')) {
              picker.setPicker('log-c-from', new Date(Date.now() - 24 * 3600 * 1000));
            }
            if (!picker.hasPickerValue('log-c-to')) {
              picker.setPicker('log-c-to', new Date());
            }
            const a = picker.readPickerMs('log-c-from');
            const b = picker.readPickerMs('log-c-to');
            if (Number.isFinite(a) && Number.isFinite(b) && a < b) {
              customFrom = new Date(a);
              customTo = new Date(b);
              if (applyWindow(false)) loadTable();
            }
          }
          return;
        }
        if (customBox) customBox.classList.remove('show');
        customFrom = null;
        customTo = null;
        if (applyWindow(false)) loadTable();
      });
    }

    if (cApply) {
      cApply.addEventListener('click', () => {
        const picker = window.GastraDateTime;
        const a = picker ? picker.readPickerMs('log-c-from') : NaN;
        const b = picker ? picker.readPickerMs('log-c-to') : NaN;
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
        logRange = 'custom';
        setActiveRange('custom');
        if (applyWindow(false)) loadTable();
      });
    }

    try {
      if (window.GastraTrendPanel) {
        window.GastraTrendPanel.create({
          showCustom: true,
          initialRange: '24H',
          initialMetric: 'ppm',
          refreshMs: 60000,
        });
      }
    } catch (e) {
      console.error('[gastra] tren historis gagal dibuat:', e);
    }

    setActiveRange(logRange);
    if (applyWindow(false)) loadTable();
    setInterval(() => {
      if (logRange !== 'custom' && !document.hidden) {
        if (applyWindow(true)) loadTable();
      }
    }, 60000);
  });
})();
