// loadEnv.js
// Loader .env sesuai aturan epicExport/BUILD-EXE.md: file .env dibaca dari folder
// tempat proses dijalankan (process.cwd()) — bukan dari dalam snapshot pkg — supaya
// .env di sebelah member.exe / app.exe bisa diubah tanpa build ulang.
//
// Pakai di baris paling atas entry point (app.js, member.js, scripts/*), sebelum
// modul lain yang membaca process.env (src/config/db.js, src/config/sync.js).
//
// Kalau dijalankan lewat Task Scheduler, isi "Start in" dengan folder tempat .exe
// dan .env berada, karena process.cwd() mengikuti folder kerja proses.
const path = require("path");

require("dotenv").config({
  path: path.join(process.cwd(), ".env")
});
