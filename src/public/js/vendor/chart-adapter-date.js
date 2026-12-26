/* chart-adapter-date.js — adapter tanggal MINIMAL untuk skala `type:'time'`
 * Chart.js, dibuat sendiri tanpa dependensi eksternal (tanpa date-fns/luxon).
 *
 * Latar belakang: Chart.js TIDAK menyertakan adapter tanggal. Tanpa adapter,
 * setiap pembuatan chart dengan skala waktu akan MELEMPAR error:
 *   "This method is not implemented: Check that a complete date adapter is provided."
 * Adapter ini mengisi kontrak resmi "Date Adapters" Chart.js
 * (init/formats/parse/format/add/diff/startOf/endOf) memakai `Date` bawaan
 * peramban, sehingga sumbu waktu bisa dipakai offline tanpa CDN.
 *
 * Urutan pemuatan WAJIB: setelah chart.umd.js, sebelum skrip chart aplikasi.
 */
(function () {
  if (typeof Chart === 'undefined') {
    console.error('[gastra] chart-adapter-date.js gagal: Chart.js belum dimuat.');
    return;
  }

  /* Durasi rata-rata per unit (ms). Bulan/tahun memakai rata-rata karena
   * panjangnya bervariasi; hanya dipakai untuk estimasi jarak label. */
  const MS_PER_UNIT = {
    millisecond: 1,
    second: 1000,
    minute: 60 * 1000,
    hour: 3600 * 1000,
    day: 24 * 3600 * 1000,
    week: 7 * 24 * 3600 * 1000,
    month: 2629800000, /* 30,4375 hari */
    quarter: 3 * 2629800000,
    year: 31557600000, /* 365,25 hari */
  };

  /* Format label bawaan per unit waktu (dipakai Chart.js untuk teks sumbu).
   * Token mengikuti gaya date-fns: yyyy yy MMMM MMM MM M dd d HH H mm m ss s SSS. */
  const DEFAULT_FORMATS = {
    millisecond: 'HH:mm:ss.SSS',
    second: 'HH:mm:ss',
    minute: 'HH:mm',
    hour: 'dd MMM HH:mm',
    day: 'dd MMM',
    week: 'dd MMM',
    month: 'MMM yyyy',
    quarter: 'MMM yyyy',
    year: 'yyyy',
  };

  /** Tambah nol di depan sampai lebar tertentu. @param {number} value @param {number} width @returns {string} */
  function pad(value, width) {
    return String(value).padStart(width, '0');
  }

  /** Nama bulan Indonesia singkat, mis. "Okt". @param {Date} date @returns {string} */
  function monthShort(date) {
    return date.toLocaleDateString('id-ID', { month: 'short' });
  }

  /** Nama bulan Indonesia panjang, mis. "Oktober". @param {Date} date @returns {string} */
  function monthLong(date) {
    return date.toLocaleDateString('id-ID', { month: 'long' });
  }

  /**
   * Format stempel waktu menjadi teks memakai token gaya date-fns.
   * @param {number} timeMs Stempel waktu (ms epoch).
   * @param {string} pattern Pola, mis. 'dd MMM HH:mm'.
   * @returns {string}
   */
  function formatDate(timeMs, pattern) {
    const d = new Date(timeMs);
    const tokens = {
      yyyy: String(d.getFullYear()),
      yy: pad(d.getFullYear() % 100, 2),
      MMMM: monthLong(d),
      MMM: monthShort(d),
      MM: pad(d.getMonth() + 1, 2),
      M: String(d.getMonth() + 1),
      dd: pad(d.getDate(), 2),
      d: String(d.getDate()),
      HH: pad(d.getHours(), 2),
      H: String(d.getHours()),
      mm: pad(d.getMinutes(), 2),
      m: String(d.getMinutes()),
      ss: pad(d.getSeconds(), 2),
      s: String(d.getSeconds()),
      SSS: pad(d.getMilliseconds(), 3),
    };
    /* Urutan alternatif terpanjang dulu agar 'yyyy' tidak terbaca sebagian. */
    return String(pattern).replace(/yyyy|yy|MMMM|MMM|MM|M|dd|d|HH|H|mm|m|SSS|ss|s/g, (t) => tokens[t]);
  }

  /* Kontrak adapter tanggal Chart.js. */
  const adapter = {
    init() {},

    formats() {
      return Object.assign({ datetime: 'dd MMM yyyy HH:mm:ss' }, DEFAULT_FORMATS);
    },

    /**
     * Ubah nilai sumbu menjadi stempel waktu (ms). Data aplikasi sudah berupa
     * angka ms; string ISO (cadangan) diparse dengan `Date.parse`.
     * @param {number|string|Date|null} value
     * @returns {number|null}
     */
    parse(value) {
      if (value === null || value === undefined) return null;
      if (typeof value === 'number') return Number.isFinite(value) ? value : null;
      if (value instanceof Date) return value.getTime();
      const t = Date.parse(String(value));
      return Number.isNaN(t) ? null : t;
    },

    /** @param {number} time @param {string} [pattern] @returns {string} */
    format(time, pattern) {
      return formatDate(time, pattern || 'dd MMM yyyy HH:mm:ss');
    },

    /** Tambah `amount` unit waktu ke stempel waktu. @returns {number} */
    add(time, amount, unit) {
      const d = new Date(time);
      switch (String(unit || '').toLowerCase()) {
        case 'millisecond': d.setMilliseconds(d.getMilliseconds() + amount); break;
        case 'second': d.setSeconds(d.getSeconds() + amount); break;
        case 'minute': d.setMinutes(d.getMinutes() + amount); break;
        case 'hour': d.setHours(d.getHours() + amount); break;
        case 'day': d.setDate(d.getDate() + amount); break;
        case 'week': d.setDate(d.getDate() + 7 * amount); break;
        case 'month': d.setMonth(d.getMonth() + amount); break;
        case 'quarter': d.setMonth(d.getMonth() + 3 * amount); break;
        case 'year': d.setFullYear(d.getFullYear() + amount); break;
        default: break;
      }
      return d.getTime();
    },

    /** Selisih `max - min` dalam unit tertentu. @returns {number} */
    diff(max, min, unit) {
      return (max - min) / (MS_PER_UNIT[String(unit || '').toLowerCase()] || 1);
    },

    /**
     * Awal periode yang memuat stempel waktu.
     * @param {number} time
     * @param {string} unit millisecond..year
     * @param {number} [weekday] Hari pertama minggu (0 = Minggu) untuk unit 'week'.
     * @returns {number}
     */
    startOf(time, unit, weekday) {
      const d = new Date(time);
      const u = String(unit || '').toLowerCase();
      if (u === 'millisecond') return d.getTime();
      d.setMilliseconds(0);
      if (u === 'second') return d.getTime();
      d.setSeconds(0);
      if (u === 'minute') return d.getTime();
      d.setMinutes(0);
      if (u === 'hour') return d.getTime();
      d.setHours(0);
      if (u === 'day') return d.getTime();
      if (u === 'week') {
        const firstDay = Number.isInteger(weekday) ? weekday : 0;
        d.setDate(d.getDate() - ((d.getDay() - firstDay + 7) % 7));
        return d.getTime();
      }
      d.setDate(1);
      if (u === 'month') return d.getTime();
      if (u === 'quarter') {
        d.setMonth(Math.floor(d.getMonth() / 3) * 3);
        return d.getTime();
      }
      d.setMonth(0);
      return d.getTime();
    },

    /** Akhir periode (1 ms sebelum awal periode berikutnya). @returns {number} */
    endOf(time, unit, weekday) {
      return adapter.add(adapter.startOf(time, unit, weekday), 1, unit) - 1;
    },
  };

  /* Daftarkan ke registry adapter Chart.js (satu-satunya API resminya). */
  Chart._adapters._date.override(adapter);
})();
