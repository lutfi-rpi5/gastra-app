/* trend-chart.js — grafik garis waktu ringan berbasis Canvas 2D.
 * Tanpa animasi, responsif (ResizeObserver + devicePixelRatio), tooltip
 * mengikuti pointer, sumbu waktu & sumbu Y dihitung rapi (nice ticks),
 * dan nilai null digambar sebagai gap.
 */
(function () {
  const MONTHS_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const T_STEPS = [6e4, 3e5, 9e5, 18e5, 36e5, 72e5, 108e5, 216e5, 432e5, 864e5, 1728e5, 6048e5];

  function clamp(v, a, b) {
    return Math.max(a, Math.min(b, v));
  }

  function pad2(v) {
    return String(v).padStart(2, '0');
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function nf(value, digits) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    return n.toLocaleString('id-ID', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  }

  function fmtDate(ms) {
    const d = new Date(ms);
    return `${pad2(d.getDate())} ${MONTHS_ID[d.getMonth()]} ${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }

  function fmtDay(ms) {
    const d = new Date(ms);
    return `${pad2(d.getDate())} ${MONTHS_ID[d.getMonth()]}`;
  }

  function fmtDateTimeShort(ms) {
    const d = new Date(ms);
    return `${pad2(d.getDate())} ${MONTHS_ID[d.getMonth()]} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function fmtHM(ms) {
    const d = new Date(ms);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function niceTicks(min, max, count) {
    if (!(max > min)) {
      max = min + 1;
      min = min - 1;
    }
    const raw = (max - min) / count;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const n = raw / mag;
    const step = (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
    const lo = Math.floor(min / step) * step;
    const hi = Math.ceil(max / step) * step;
    const ticks = [];
    for (let v = lo; v <= hi + step * 0.5; v += step) ticks.push(Number(v.toFixed(10)));
    return { lo, hi, ticks, step };
  }

  function timeTicks(a, b, px) {
    const want = Math.max(2, Math.floor(px / 88));
    const step = T_STEPS.find((s) => (b - a) / s <= want) || T_STEPS[T_STEPS.length - 1];
    const off = -new Date(a).getTimezoneOffset() * 6e4;
    const ticks = [];
    for (let t = Math.ceil((a + off) / step) * step - off; t <= b; t += step) ticks.push(t);
    return { ticks, step };
  }

  function readVar(name, fallback) {
    try {
      const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      return v || fallback;
    } catch (_e) {
      return fallback;
    }
  }

  class TrendChart {
    constructor(el, opt) {
      this.el = el;
      this.opt = opt || {};
      this.el.classList.add('mc');
      this.cv = document.createElement('canvas');
      this.tip = document.createElement('div');
      this.tip.className = 'mc-tip';
      this.el.append(this.cv, this.tip);
      this.ctx = this.cv.getContext('2d');
      this.d = null;
      this.geo = null;
      this.hi = -1;
      this.markerHits = [];
      this.pinned = false;

      this.onMove = (e) => this.move(e);
      this.onLeave = () => {
        if (this.pinned) return;
        this.hi = -1;
        this.tip.style.opacity = '0';
        this.draw();
      };
      this.onDown = (e) => this.pointerDown(e);
      this.onDocDown = (e) => {
        if (!this.pinned) return;
        if (this.cv.contains(e.target)) return;
        this.unpin();
      };
      this.onKeyDown = (e) => {
        if (e.key === 'Escape' && this.pinned) this.unpin();
      };
      this.cv.addEventListener('pointermove', this.onMove);
      this.cv.addEventListener('pointerdown', this.onDown);
      this.cv.addEventListener('pointerleave', this.onLeave);
      this.cv.addEventListener('pointercancel', this.onLeave);
      document.addEventListener('pointerdown', this.onDocDown);
      document.addEventListener('keydown', this.onKeyDown);

      if (typeof ResizeObserver !== 'undefined') {
        this.ro = new ResizeObserver(() => this.draw());
        this.ro.observe(this.el);
      } else {
        this.onResize = () => this.draw();
        window.addEventListener('resize', this.onResize);
      }
      this.draw();
    }

    unpin() {
      this.pinned = false;
      this.hi = -1;
      this.tip.style.opacity = '0';
      this.draw();
    }

    pointerDown(e) {
      if (!this.d || !this.geo) return;
      const r = this.cv.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const my = e.clientY - r.top;
      // Area sentuh marker dibuat lega (±26px) agar mudah diklik di mobile.
      const hitRadius = 26;
      let best = null;
      let bestDist = hitRadius * hitRadius;
      for (const m of this.markerHits || []) {
        const dx = mx - m.x;
        const dy = my - m.y;
        const dist = dx * dx + dy * dy;
        if (dist <= bestDist) {
          bestDist = dist;
          best = m;
        }
      }
      if (best) {
        this.pinned = true;
        this.hi = best.k;
        if (e.cancelable) e.preventDefault();
        this.draw();
        return;
      }
      if (this.pinned) this.unpin();
    }

    setData(data) {
      // Pertahankan tooltip yang sedang dipin pada titik waktu yang sama saat
      // chart auto-refresh, supaya tidak hilang sendiri sebelum user menutupnya.
      const keepTime = this.pinned && this.hi >= 0 && this.d && this.d.x ? this.d.x[this.hi] : null;
      this.d = data;
      this.tip.style.opacity = '0';
      if (keepTime != null && data.x && data.x.length) {
        let best = 0;
        let bestDiff = Infinity;
        for (let i = 0; i < data.x.length; i += 1) {
          const diff = Math.abs(data.x[i] - keepTime);
          if (diff < bestDiff) {
            bestDiff = diff;
            best = i;
          }
        }
        this.hi = best;
      } else {
        this.hi = -1;
      }
      this.draw();
    }

    draw() {
      const W = this.el.clientWidth;
      const H = this.el.clientHeight;
      if (!W || !H) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const pxW = Math.round(W * dpr);
      const pxH = Math.round(H * dpr);
      if (this.cv.width !== pxW || this.cv.height !== pxH) {
        this.cv.width = pxW;
        this.cv.height = pxH;
        this.cv.style.width = W + 'px';
        this.cv.style.height = H + 'px';
      }
      const c = this.ctx;
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.clearRect(0, 0, W, H);
      const grid = readVar('--mc-grid', '#EDF2F7');
      const txt = readVar('--mc-text', '#64748B');
      const cross = readVar('--mc-cross', '#94A3B8');
      const surface = readVar('--mc-surface', '#FFFFFF');
      c.font = this.opt.font || "11px 'Plus Jakarta Sans', system-ui, sans-serif";
      const d = this.d;
      this.geo = null;

      const showEmpty = (msg) => {
        c.fillStyle = txt;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillText(msg, W / 2, H / 2);
      };

      if (!d || !d.x || !d.x.length || !d.series || !d.series.length) {
        showEmpty((d && d.empty) || 'Belum ada data pada rentang ini');
        return;
      }

      const n = d.x.length;
      const a = d.xMin != null ? d.xMin : d.x[0];
      const bRaw = d.xMax != null ? d.xMax : d.x[n - 1];
      const b = bRaw === a ? a + 6e4 : bRaw;

      let hasValue = false;
      let lo = Infinity;
      let hi = -Infinity;
      for (const s of d.series) {
        for (const v of s.data) {
          if (v === null || v === undefined || !Number.isFinite(Number(v))) continue;
          const val = Number(v);
          hasValue = true;
          if (val < lo) lo = val;
          if (val > hi) hi = val;
        }
      }
      (d.refs || []).forEach((r) => {
        if (!r.include) return;
        hasValue = true;
        lo = Math.min(lo, r.v);
        hi = Math.max(hi, r.v);
      });
      if (!hasValue) {
        showEmpty((d && d.empty) || 'Belum ada data pada rentang ini');
        return;
      }
      if (d.zero) lo = Math.min(0, lo);
      if (lo === hi) {
        const delta = Math.max(Math.abs(lo) * 0.05, 0.5);
        lo -= delta;
        hi += delta;
      } else {
        const pad = (hi - lo) * 0.12;
        lo -= pad;
        hi += pad;
      }
      if (d.zero) lo = Math.max(0, lo);

      const yt = niceTicks(lo, hi, H < 260 ? 4 : 5);
      const fmtY = d.fmtY || ((v) => nf(v, yt.step < 1 ? (yt.step < 0.1 ? 2 : 1) : 0));
      let padL = 8;
      yt.ticks.forEach((v) => {
        padL = Math.max(padL, c.measureText(fmtY(v)).width + 14);
      });
      const padR = 12;
      const padT = 12;
      const padB = 26;
      const pw = W - padL - padR;
      const ph = H - padT - padB;
      const Y = (v) => padT + ph - ((v - yt.lo) / (yt.hi - yt.lo)) * ph;
      const X = (k) => padL + ((d.x[k] - a) / (b - a)) * pw;

      c.textAlign = 'right';
      c.textBaseline = 'middle';
      c.lineWidth = 1;
      yt.ticks.forEach((v) => {
        const y = Math.round(Y(v)) + 0.5;
        c.strokeStyle = grid;
        c.beginPath();
        c.moveTo(padL, y);
        c.lineTo(W - padR, y);
        c.stroke();
        c.fillStyle = txt;
        c.fillText(fmtY(v), padL - 8, y);
      });

      const tt = timeTicks(a, b, pw);
      const longSpan = b - a > 30 * 36e5;
      c.textAlign = 'center';
      c.textBaseline = 'top';
      c.fillStyle = txt;
      tt.ticks.forEach((t) => {
        const x = padL + ((t - a) / (b - a)) * pw;
        if (x < padL + 20 || x > W - padR - 20) return;
        const label = tt.step >= 864e5 ? fmtDay(t) : longSpan ? fmtDateTimeShort(t) : fmtHM(t);
        c.fillText(label, x, padT + ph + 8);
      });

      (d.refs || []).forEach((r) => {
        if (r.v < yt.lo || r.v > yt.hi) return;
        const y = Math.round(Y(r.v)) + 0.5;
        c.strokeStyle = r.color;
        c.setLineDash([5, 4]);
        c.lineWidth = 1.2;
        c.beginPath();
        c.moveTo(padL, y);
        c.lineTo(W - padR, y);
        c.stroke();
        c.setLineDash([]);
        c.fillStyle = r.color;
        c.textAlign = 'right';
        if (y - 16 < padT) {
          c.textBaseline = 'top';
          c.fillText(r.label, W - padR - 4, y + 4);
        } else {
          c.textBaseline = 'bottom';
          c.fillText(r.label, W - padR - 4, y - 3);
        }
      });

      const xAt = (arr, k) => arr[k];

      d.series.forEach((s) => {
        const color = s.color;
        const vals = s.data;
        // Area fill per segmen kontigu (null = putus).
        if (s.fill) {
          const alphaTop = '2e';
          const alphaBottom = '00';
          const grad = c.createLinearGradient(0, padT, 0, padT + ph);
          grad.addColorStop(0, color + alphaTop);
          grad.addColorStop(1, color + alphaBottom);
          c.fillStyle = grad;
          let start = -1;
          for (let k = 0; k <= n; k += 1) {
            const v = k < n ? vals[k] : null;
            const valid = v !== null && v !== undefined && Number.isFinite(Number(v));
            if (valid && start < 0) start = k;
            if (!valid && start >= 0) {
              const end = k - 1;
              c.beginPath();
              c.moveTo(X(start), padT + ph);
              for (let j = start; j <= end; j += 1) c.lineTo(X(j), Y(Number(vals[j])));
              c.lineTo(X(end), padT + ph);
              c.closePath();
              c.fill();
              start = -1;
            }
          }
        }
        // Garis per segmen kontigu.
        c.strokeStyle = color;
        c.lineWidth = s.width || 2;
        c.lineJoin = 'round';
        c.lineCap = 'round';
        c.globalAlpha = s.dim ? 0.55 : 1;
        let pen = false;
        c.beginPath();
        for (let k = 0; k < n; k += 1) {
          const v = vals[k];
          const valid = v !== null && v !== undefined && Number.isFinite(Number(v));
          if (!valid) {
            pen = false;
            continue;
          }
          const x = X(k);
          const y = Y(Number(v));
          if (!pen) {
            c.moveTo(x, y);
            pen = true;
          } else {
            c.lineTo(x, y);
          }
        }
        c.stroke();
        c.globalAlpha = 1;
      });

      // Marker titik WASPADA/BAHAYA agar lonjakan singkat tetap terlihat jelas.
      this.markerHits = [];
      (d.markers || []).forEach((m) => {
        if (!Number.isFinite(m.k) || !Number.isFinite(m.v)) return;
        if (m.v < yt.lo || m.v > yt.hi) return;
        const mx = X(m.k);
        const my = Y(m.v);
        this.markerHits.push({ k: m.k, x: mx, y: my });
        c.beginPath();
        c.arc(mx, my, 3.6, 0, Math.PI * 2);
        c.fillStyle = m.color || '#D97706';
        c.fill();
        c.strokeStyle = surface;
        c.lineWidth = 1.5;
        c.stroke();
        if (this.hi === m.k) {
          c.beginPath();
          c.arc(mx, my, 6.5, 0, Math.PI * 2);
          c.strokeStyle = m.color || '#D97706';
          c.lineWidth = 1.5;
          c.stroke();
        }
      });

      this.geo = { X, n, padL, pw, a, b };
      if (this.hi >= 0 && this.hi < n) {
        const k = this.hi;
        const x = X(k);
        c.strokeStyle = cross;
        c.lineWidth = 1;
        c.setLineDash([3, 3]);
        c.beginPath();
        c.moveTo(Math.round(x) + 0.5, padT);
        c.lineTo(Math.round(x) + 0.5, padT + ph);
        c.stroke();
        c.setLineDash([]);

        let html = `<div class="tt">${esc(d.tipTitle ? d.tipTitle(k) : fmtDate(d.x[k]))}</div>`;
        d.series.forEach((s) => {
          const v = s.data[k];
          if (v === null || v === undefined || !Number.isFinite(Number(v))) return;
          c.fillStyle = s.color;
          c.strokeStyle = surface;
          c.lineWidth = 2;
          c.beginPath();
          c.arc(x, Y(Number(v)), 4, 0, Math.PI * 2);
          c.fill();
          c.stroke();
          const fmt = s.fmt || d.fmt || ((z) => nf(z, 1));
          html += `<div class="tr"><span><i style="background:${s.tipColor || s.color}"></i>${esc(s.name)}</span><b>${esc(fmt(Number(v), k))}</b></div>`;
        });
        if (!html.includes('class="tr"')) {
          html += '<div class="tr"><span>Tidak ada data</span><b>—</b></div>';
        }
        if (typeof d.tipNote === 'function') {
          const note = d.tipNote(k);
          if (note) html += `<div class="tn">${esc(note)}</div>`;
        }
        this.tip.innerHTML = html;
        this.tip.style.opacity = '1';
        const tw = this.tip.offsetWidth;
        let left = x + 14;
        if (left + tw > W - 4) left = x - tw - 14;
        this.tip.style.left = Math.max(4, left) + 'px';
      }
    }

    move(e) {
      if (this.pinned) return;
      if (!this.geo || !this.d) return;
      const r = this.cv.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const my = e.clientY - r.top;
      const nearMarker = (this.markerHits || []).some((m) => {
        const dx = mx - m.x;
        const dy = my - m.y;
        return dx * dx + dy * dy <= 26 * 26;
      });
      this.cv.style.cursor = nearMarker ? 'pointer' : 'crosshair';
      const g = this.geo;
      const xs = this.d.x;
      const t = g.a + ((mx - g.padL) / g.pw) * (g.b - g.a);
      let lo = 0;
      let hi = g.n - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (xs[mid] < t) lo = mid;
        else hi = mid;
      }
      const k = Math.abs(xs[lo] - t) <= Math.abs(xs[hi] - t) ? lo : hi;
      const idx = clamp(k, 0, g.n - 1);
      if (idx !== this.hi) {
        this.hi = idx;
        this.draw();
      }
    }
  }

  window.TrendChart = TrendChart;
})();
