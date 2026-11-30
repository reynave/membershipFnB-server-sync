// Konfigurasi push check EpixPOS ke server membership (mitralink.com).
// Semua nilai bisa dioverride dari .env supaya bisa diarahkan ke server lokal.
const toPositiveNumber = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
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
  checkPath: "/api/v1/pos/checks",
  // Member sync langsung ke `members` (tanpa staging), khusus server-to-server.
  memberPath: "/api/admin/sync/epicPos/members",
  memberBatchSize: toPositiveNumber(process.env.SYNC_MEMBER_BATCH_SIZE, 200)
};

module.exports = syncConfig;
