// syncLogger.js
// Logger untuk autoSync.js: setiap proses ditulis ke logs/sync-YYYY-MM-DD.txt
// (folder dibuat otomatis kalau belum ada) dan tetap dicetak ke console supaya
// operator bisa melihat progresnya.
//
// Contoh isi logs/sync-2026-12-03.txt:
//   [2026-12-03 23:00:00] === Auto sync dijalankan 2026-12-03 23:00:00 ===
//   [2026-12-03 23:00:00] Log file : C:\epicExport\logs\sync-2026-12-03.txt
//   [2026-12-03 23:00:00] [AutoSync] Aktif. Database GTL_GADING_SERPONG ...
//   [2026-12-03 23:00:00] [AutoSync] Menjalankan sync (jadwal 23:00:00).
//
// Catatan:
//   - Nama file mengikuti tanggal hari ini (waktu lokal komputer), jadi aplikasi
//     yang jalan terus otomatis pindah file begitu lewat tengah malam.
//   - Folder log memakai process.cwd(), sama seperti src/config/loadEnv.js
//     (lihat BUILD-EXE.md): .env dan folder logs dibaca dari folder tempat
//     node / .exe dijalankan.
//   - Gagal menulis log TIDAK pernah menggagalkan proses sync: cukup satu
//     peringatan di console.
//
// Inti penulisan file ada di src/helpers/fileLogger.js (dipakai juga appLogger.js).
const { createFileLogger, defaultLogDir, formatStamp, isoDate } = require("./fileLogger");

const FILE_PREFIX = "sync";

/**
 * Buat logger auto sync. Nama file: sync-YYYY-MM-DD.txt (otomatis ganti tiap hari).
 *
 * @param {object} [options]
 * @param {string} [options.dir]  folder log (default: <process.cwd()>/logs)
 * @param {boolean} [options.echo] cetak juga ke console (default: true)
 */
const createSyncLogger = ({ dir = defaultLogDir(), echo = true } = {}) =>
  createFileLogger({
    dir,
    echo,
    fileName: (date) => `${FILE_PREFIX}-${isoDate(date)}.txt`
  });

module.exports = {
  createSyncLogger,
  defaultLogDir,
  formatStamp,
  isoDate
};
