

# build Exe
Langkah 1: Perbaiki Cara Memanggil dotenv di Kode
contoh :
📁 epicExport/
 ├── 📄 member.exe      <-- Hasil build dari pkg
 ├── 📄 app.exe         <-- Hasil build dari pkg
 ├── 📄 .env            <-- File konfigurasi (PORT, koneksi MySQL DB, dll)
 └── 📁 public/         <-- Folder aset publik (gambar/laporan) Jika ada

```bash
const path = require('path');
const dotenv = require('dotenv');

// Pakai process.cwd() agar dotenv membaca file .env di luar / di sebelah server.exe
dotenv.config({
  path: path.join(process.cwd(), '.env')
});

// Contoh pengujian:
console.log('PORT dari .env:', process.env.PORT);
console.log('DATABASE_URL:', process.env.DATABASE_URL);
```

> **Status di repo ini:** pola di atas sudah dipakai lewat satu helper,
> `src/config/loadEnv.js`, yang di-require di baris paling atas setiap entry point
> (`app.js`, `member.js`, `scripts/*.js`) — bukan `require("dotenv").config()` langsung.
> Jadi `.env` selalu dibaca dari folder tempat `node` / `.exe` dijalankan.
> Kalau dijalankan lewat Task Scheduler, isi **Start in** dengan folder `.exe` + `.env`,
> karena `process.cwd()` mengikuti folder kerja proses.

### 1. Install pkg secara global:
```bash
npm install -g pkg
```


### 2. Ubah file index.js kamu jadi .exe:

- win 10 11 
```bash
pkg app.js -o app.exe --targets node18-win-x64

pkg autoSync.js -o autoSync.exe --targets node18-win-x64

```

- win 7
```bash
pkg app.js -o app-win7x64.exe --targets node14-win-x64
```

### 3. Build entry point lain (member.js):

- win 10 11
```bash
pkg member.js -o member.exe --targets node18-win-x64
```

- win 7
```bash
pkg member.js -o member-win7x64.exe --targets node14-win-x64
```

Setelah build, susun folder hasil seperti di Langkah 1 (`.exe` + `.env` dalam satu folder)
lalu jalankan dari folder itu, misalnya `.\member.exe --db=GTL_GADING_SERPONG --dry-run`.