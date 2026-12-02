// Konfigurasi push check EpixPOS ke server membership (mitralink.com).
// Semua nilai bisa dioverride dari .env supaya bisa diarahkan ke server lokal.
const toPositiveNumber = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

// Untuk nilai yang boleh 0 (misalnya AUTO_SYNC_DAYS_BACK=0 = hari ini saja).
const toNonNegativeNumber = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

const trimmed = (value) => String(value || "").trim();

const syncConfig = {
  baseUrl: trimmed(process.env.MEMBERSHIP_BASE_URL).replace(/\/+$/, "") || "https://mitralink.com",
  apiKey: trimmed(process.env.MEMBERSHIP_SYNC_API_KEY),
  // Opsional: kalau kosong, nama database EpicPOS dipakai sebagai outletCode.
  outletCode: trimmed(process.env.SYNC_OUTLET_CODE),
  batchSize: toPositiveNumber(process.env.SYNC_BATCH_SIZE, 200),
  timeoutMs: toPositiveNumber(process.env.SYNC_TIMEOUT_MS, 20000),
  retryCount: toPositiveNumber(process.env.SYNC_RETRY_COUNT, 3),
  retryDelayMs: toPositiveNumber(process.env.SYNC_RETRY_DELAY_MS, 1000),
  // Jeda antar tanggal saat push per tanggal (app.js / autoSync.js).
  // 0 = tanpa jeda; default 1000 ms sesuai permintaan operator.
  dayDelayMs: toNonNegativeNumber(process.env.SYNC_DAY_DELAY_MS, 1000),
  checkPath: "/api/v1/pos/checks",
  // Member sync langsung ke `members` (tanpa staging), khusus server-to-server.
  memberPath: "/api/admin/sync/epicPos/members",
  memberBatchSize: toPositiveNumber(process.env.SYNC_MEMBER_BATCH_SIZE, 200),
  // Auto sync harian (autoSync.js): jam default saat prompt + rentang tanggal.
  // autoSyncDaysBack default 0 = hanya tanggal hari ini (dihitung otomatis).
  autoSyncTime: trimmed(process.env.AUTO_SYNC_TIME) || "01:00:00",
  autoSyncDaysBack: toNonNegativeNumber(process.env.AUTO_SYNC_DAYS_BACK, 0)
};

module.exports = syncConfig;
