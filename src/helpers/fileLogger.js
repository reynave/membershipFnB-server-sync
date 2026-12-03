// fileLogger.js
// Inti logger file untuk entry point epicExport (app.js, autoSync.js):
//   - folder log dibuat otomatis (mkdir recursive) saat log pertama ditulis,
//     jadi `--help` / argumen salah tidak meninggalkan folder kosong;
//   - setiap baris diberi prefix [YYYY-MM-DD HH:MM:SS] (waktu lokal komputer);
//   - pesan multi-baris ditulis per baris, baris kosong dilewati;
//   - console tetap dicetak (echo) supaya tampilan CLI tidak berubah;
//   - gagal menulis log TIDAK pernah menggagalkan proses (cukup 1 peringatan).
//
// Nama file ditentukan pemanggil lewat opsi `fileName` (string atau fungsi yang
// menerima tanggal), sehingga:
//   - syncLogger.js  -> berganti file tiap hari (sync-YYYY-MM-DD.txt)
//   - appLogger.js   -> satu file per sesi (appLog-YYYY-MM-DD HHmm)
const fs = require("fs");
const os = require("os");
const path = require("path");

const DIR_NAME = "logs";

const LEVELS = {
  info: { tag: "", echo: "log" },
  warn: { tag: "[WARN] ", echo: "warn" },
  error: { tag: "[ERROR] ", echo: "error" }
};

const pad2 = (value) => String(value).padStart(2, "0");

// YYYY-MM-DD (waktu lokal komputer, bukan UTC).
const isoDate = (date) =>
  `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;

const formatClock = (date) =>
  `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;

const formatStamp = (date) => `${isoDate(date)} ${formatClock(date)}`;

// Folder log default: <folder kerja proses>/logs (sama seperti .env, lihat
// BUILD-EXE.md — diisi lewat "Start in" bila dijalankan Task Scheduler).
const defaultLogDir = () => path.join(process.cwd(), DIR_NAME);

const toText = (message) => {
  if (message === undefined || message === null) {
    return "";
  }

  if (typeof message === "string") {
    return message;
  }

  if (typeof message === "object") {
    try {
      return JSON.stringify(message, null, 2);
    } catch (error) {
      return String(message);
    }
  }

  return String(message);
};

/**
 * Buat logger file. Tidak ada file / folder yang disentuh sampai log pertama
 * ditulis.
 *
 * @param {object} [options]
 * @param {string} [options.dir]      folder log (default: <process.cwd()>/logs)
 * @param {string|Function} [options.fileName] nama file, atau fungsi (date) => nama file
 * @param {boolean} [options.echo]    cetak juga ke console (default: true)
 */
const createFileLogger = ({ dir = defaultLogDir(), fileName = "log.txt", echo = true } = {}) => {
  let dirReady = false;
  let warnShown = false;

  const warnOnce = (message) => {
    if (warnShown) {
      return;
    }

    warnShown = true;
    // Pakai console langsung supaya masalah log tidak ikut gagal ditulis.
    console.error(message);
  };

  const resolveName = (date) => (typeof fileName === "function" ? fileName(date) : fileName);

  const filePath = (date = new Date()) => path.join(dir, resolveName(date));

  const ensureDir = () => {
    if (dirReady) {
      return true;
    }

    try {
      fs.mkdirSync(dir, { recursive: true });
      dirReady = true;
      return true;
    } catch (error) {
      warnOnce(`[Log] Gagal membuat folder log ${dir}: ${error.message}`);
      return false;
    }
  };

  const write = (level, message) => {
    const spec = LEVELS[level] || LEVELS.info;
    const text = toText(message);

    // Console tetap seperti sebelumnya (tanpa prefix) supaya tampilan CLI tidak berubah.
    if (echo) {
      console[spec.echo](text);
    }

    if (!ensureDir()) {
      return;
    }

    // Baris kosong tidak perlu ditulis ke file supaya log tetap rapi.
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.trim() !== "");

    if (lines.length === 0) {
      return;
    }

    const now = new Date();
    const stamp = formatStamp(now);
    const target = filePath(now);
    const payload = `${lines.map((line) => `[${stamp}] ${spec.tag}${line}`).join(os.EOL)}${os.EOL}`;

    try {
      fs.appendFileSync(target, payload, "utf8");
    } catch (error) {
      warnOnce(`[Log] Gagal menulis log ${target}: ${error.message}`);
    }
  };

  return {
    dir,
    filePath,
    log: (message) => write("info", message),
    warn: (message) => write("warn", message),
    error: (message) => write("error", message)
  };
};

module.exports = {
  createFileLogger,
  defaultLogDir,
  formatClock,
  formatStamp,
  isoDate,
  pad2
};
