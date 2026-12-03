// appLogger.js
// Logger untuk app.js: setiap proses (push check, REST API, error) ditulis ke
// logs/appLog-YYYY-MM-DD HHmm (folder dibuat otomatis kalau belum ada) dan tetap
// dicetak ke console supaya operator bisa melihat progresnya.
//
// Contoh file: logs/appLog-2026-12-03 1350
//   [2026-12-03 13:50:04] === app.js dijalankan 2026-12-03 13:50:04 ===
//   [2026-12-03 13:50:04] Log file : C:\epicExport\logs\appLog-2026-12-03 1350
//   [2026-12-03 13:50:04] Argumen  : --db=GTL_GADING_SERPONG --start=... --end=...
//   [2026-12-03 13:50:05] [HTTP] GET /api/GTL_GADING_SERPONG/check -> 200 (42 ms)
//
// Nama file memakai jam & menit saat proses dijalankan, jadi setiap kali
// app.js / app.exe dijalankan punya file log sendiri (mudah dicari saat error).
// Karena itu satu sesi server yang panjang tetap memakai satu file yang sama.
//
// Folder log memakai process.cwd() (sama seperti .env, lihat BUILD-EXE.md).
// Gagal menulis log tidak pernah menggagalkan proses.
const {
  createFileLogger,
  defaultLogDir,
  formatStamp,
  isoDate,
  pad2
} = require("./fileLogger");

const FILE_PREFIX = "appLog";

// Waktu modul pertama kali di-load = waktu proses dijalankan. Semua logger dalam
// satu proses memakai ini, jadi app.js dan middleware lain selalu menulis ke
// file yang sama walau di-require pada detik yang berbeda.
const SESSION_STARTED_AT = new Date();

// HHmm (jam & menit, waktu lokal komputer).
const formatHourMinute = (date) => `${pad2(date.getHours())}${pad2(date.getMinutes())}`;

// appLog-YYYY-MM-DD HHmm
const logFileName = (startedAt) => `${FILE_PREFIX}-${isoDate(startedAt)} ${formatHourMinute(startedAt)}`;

/**
 * Buat logger app.js. Nama file: appLog-YYYY-MM-DD HHmm (satu file per sesi).
 *
 * @param {object} [options]
 * @param {string} [options.dir]       folder log (default: <process.cwd()>/logs)
 * @param {boolean} [options.echo]     cetak juga ke console (default: true)
 * @param {Date} [options.startedAt]   waktu mulai proses (default: saat modul di-load)
 */
const createAppLogger = ({ dir = defaultLogDir(), echo = true, startedAt = SESSION_STARTED_AT } = {}) => {
  const fileName = logFileName(startedAt);

  return createFileLogger({
    dir,
    echo,
    fileName: () => fileName
  });
};

module.exports = {
  createAppLogger,
  logFileName,
  formatHourMinute,
  formatStamp,
  isoDate
};
