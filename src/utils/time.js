/* Utilitas waktu WIB (UTC+7, tanpa DST).
 *
 * Bucket LTE disimpan sebagai tanggal kalender WIB (`YYYY-MM-DD`), bukan
 * tanggal UTC, supaya "hari ini" di dashboard sama dengan "hari ini" di LCD
 * dan di perangkat. Semua fungsi di sini menerima Date dan mengembalikan key
 * string agar aman disimpan di MySQL.
 */
const OFFSET_MINUTES = 420;
const OFFSET_MS = OFFSET_MINUTES * 60 * 1000;
const MONTHS_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

function pad2(v) {
  return String(v).padStart(2, '0');
}

function shifted(date) {
  return new Date(date.getTime() + OFFSET_MS);
}

function dayKey(date = new Date()) {
  const d = shifted(date);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function monthKey(date = new Date()) {
  return dayKey(date).slice(0, 7);
}

function parseDayKey(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
  if (!m) return null;
  // Tengah malam WIB = 17:00 UTC hari sebelumnya.
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - OFFSET_MS);
}

function addDaysKey(key, delta) {
  const d = parseDayKey(key);
  if (!d) return key;
  return dayKey(new Date(d.getTime() + delta * 86400000 + 12 * 3600000));
}

function startOfWeekKey(date = new Date()) {
  const key = dayKey(date);
  const d = shifted(parseDayKey(key));
  const dow = d.getUTCDay(); // 0 Minggu, 1 Senin, ...
  const offset = (dow + 6) % 7; // Senin = 0
  return addDaysKey(key, -offset);
}

function startOfMonthKey(date = new Date()) {
  return `${dayKey(date).slice(0, 7)}-01`;
}

function addMonthsKey(key, delta) {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-01`;
}

function formatDayLabel(key) {
  const d = parseDayKey(key);
  if (!d) return key;
  const j = shifted(d);
  return `${pad2(j.getUTCDate())} ${MONTHS_ID[j.getUTCMonth()]}`;
}

function formatWeekLabel(startKey) {
  const endKey = addDaysKey(startKey, 6);
  return `${formatDayLabel(startKey)}–${formatDayLabel(endKey)}`;
}

function formatMonthLabel(key) {
  const [y, m] = key.split('-').map(Number);
  return `${MONTHS_ID[m - 1]} ${y}`;
}

function rangeToMs(range) {
  if (range === '7d') return 7 * 86400000;
  if (range === '30d') return 30 * 86400000;
  return 86400000;
}

function isValidDayKey(key) {
  const k = String(key || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) return false;
  const d = parseDayKey(k);
  return !!d && dayKey(d) === k;
}

module.exports = {
  OFFSET_MINUTES,
  dayKey,
  monthKey,
  parseDayKey,
  addDaysKey,
  startOfWeekKey,
  startOfMonthKey,
  addMonthsKey,
  formatDayLabel,
  formatWeekLabel,
  formatMonthLabel,
  rangeToMs,
  isValidDayKey,
};
