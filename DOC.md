# Panduan Pemakaian — Kirim Data Check EpixPOS ke Membership

Dokumen ini ditujukan untuk **operator** dan **tim aplikasi epicReports**.
Langkah harian bisa dijalankan tanpa harus paham programming — cukup mengikuti
urutan di bawah, semua perintah bisa **copy-paste**.

> Detail teknis (isi payload, struktur tabel, aturan commit) ada di
> [`README.md`](README.md) dan `server/AI-agent/epicpos-sync.md`.
> Dokumen ini fokus ke **cara pakai**.

### Daftar isi

| Bagian | Isi |
|---|---|
| [Ringkasan 1 menit](#ringkasan-1-menit) | Gambaran besar alurnya |
| [1. Kamus istilah](#1-kamus-istilah) | Arti kata yang dipakai di dokumen ini |
| [2. Alur lengkap](#2-alur-lengkap-versi-sederhana) | Siapa melakukan apa |
| [3. Persiapan](#3-persiapan-sekali-saja) | Sekali saja: Node.js, `.env`, jalankan app |
| [4. Langkah harian](#4-langkah-harian-pilih-salah-satu-cara) | **Cara A** CLI `app.js` (termasuk A.4 mode interaktif), **Cara B** dari epicReports, **Cara C** Postman |
| [5. Review & commit](#5-setelah-push-review--commit-oleh-admin) | Menyetujui data agar masuk laporan |
| [6. Membaca hasil push](#6-membaca-hasil-push-arti-setiap-field) | Arti tiap field di hasil |
| [7. OK / WARNING / ERROR](#7-status-per-baris-ok--warning--error) | Status per baris dan tindakannya |
| [8. Pesan error](#8-kalau-muncul-pesan-error) | Troubleshooting |
| [9. Jadwal otomatis](#9-jadwal-otomatis-tiap-hari) | Task Scheduler / cron |
| [10. Aturan data](#10-aturan-data-yang-perlu-diketahui-untuk-bisnis) | Hal penting untuk tim bisnis |
| [11. Checklist production](#11-checklist-sebelum-dipakai-di-production) | Sebelum go-live |
| [12. FAQ](#12-faq) | Pertanyaan yang sering muncul |
| [13. Referensi](#13-referensi-teknis) | Dokumen teknis terkait |
| [14. Push member](#14-push-member-epixpos-member--members) | Kirim tabel `Member` ke `members` (tanpa staging) |

### Mulai cepat (kalau sudah pernah disiapkan)

```powershell
cd C:\nodejs\membership\epicExport
$tgl = (Get-Date).AddDays(-1).ToString('yyyy-MM-dd')

# 1) lihat dulu, tidak mengirim apa pun
node app.js --db=GTL_GADING_SERPONG --start=$tgl --end=$tgl --dry-run

# 2) kirim sungguhan -> catat batchId
node app.js --db=GTL_GADING_SERPONG --start=$tgl --end=$tgl

# 3) minta admin commit batch tersebut (§5.4)
```

Tidak mau hafal perintah? Jalankan `node app.js` (atau `npm run push:ask`) —
ditanya nama database dan tanggal, lalu otomatis dikirim (lihat §3.4 dan §4 A.4).

---

## Ringkasan 1 menit

Data check kasir (`OP_MonthlyCheck`) ada di **SQL Server** milik EpicPOS.
Supaya data itu terlihat di sistem membership, data harus **dikirim** dulu.
App `epicExport` inilah "kurir"-nya:

```
[1] SQL Server EpicPOS
        |  dibaca oleh app epicExport (data check tanggal tertentu)
        v
[2] app epicExport (service di PC/server lokal, port 5000)
        |  kirim lewat internet (HTTPS + API key)
        v
[3] Server Membership mitralink.com
        |  disimpan dulu di "keranjang" (staging) -- BELUM masuk laporan
        v
[4] Admin menyetujui (commit)
        v
[5] Data masuk tabel `transaction` -> muncul di laporan/membership
```

Poin penting untuk dipahami:

| # | Yang perlu diingat |
|---|---|
| 1 | Push **tidak langsung** mengubah laporan. Data mendarat di **staging** dulu. |
| 2 | Setelah push, harus ada **admin yang commit** supaya data masuk `transaction`. |
| 3 | Push ulang data yang sama **aman** — tidak membuat data dobel (lihat §8). |
| 4 | Sinkronisasi ini **tidak** menambah/mengurangi saldo point member. |
| 5 | Tanggal yang dikirim **inklusif**: `startDate=2026-09-15&endDate=2026-09-15` berarti seluruh hari itu. |

---

## 1. Kamus istilah

| Istilah | Arti sederhana |
|---|---|
| **Check** | Satu struk/transaksi kasir di EpicPOS (punya `CheckID`). |
| **Database** | Nama data toko di SQL Server, contoh `GTL_GADING_SERPONG`. Ini yang dipakai di URL. |
| **Outlet** | Kode toko untuk awalan nomor bill, biasanya sama dengan nama database. |
| **Bill** | Nomor unik check setelah diberi awalan outlet: `OUTLET.YYYYMMDD.CHECKID`. |
| **Push** | Kegiatan mengirim data check dari epicExport ke server membership. |
| **Staging** | Tempat penampungan sementara di server membership (sudah masuk, belum jadi laporan). |
| **Batch** | Satu kiriman push = satu batch, punya nomor (`batchId`). |
| **Commit** | Persetujuan admin: memindahkan isi batch dari staging ke tabel `transaction`. |
| **Severity** | Status per baris: `OK` (aman), `WARNING` (perlu dicek, boleh lanjut), `ERROR` (tidak boleh lanjut). |
| **dryRun** | Simulasi: menyiapkan data dan menampilkan contoh, **tanpa** mengirim apa pun. |
| **API key** | Kata sandi khusus antar-server (`x-api-key`) agar hanya epicExport yang boleh mengirim data. |

---

## 2. Alur lengkap (versi sederhana)

| Langkah | Siapa | Yang dilakukan | Bagian |
|---|---|---|---|
| 1 | Operator | Pastikan app epicExport menyala & `.env` benar | §3 |
| 2 | Operator | Coba dulu `dryRun` (tidak mengirim apa pun) | §4 Cara A |
| 3 | Operator / epicReports | Kirim data check tanggal yang diminta | §4 |
| 4 | Admin membership | Cek batch, lihat `WARNING`, lalu commit | §5 |
| 5 | Admin/Operator | Pastikan data muncul di `transaction` | §5.5 |

Kalau push ingin otomatis tiap hari, langkah 2–3 diganti penjadwalan — lihat §9.

---

## 3. Persiapan (sekali saja)

Lakukan bagian ini **satu kali** di PC/server tempat EpicPOS berjalan.
Kalau sudah pernah disiapkan dan hanya ingin push data, langsung ke §4.

### 3.1 Cek Node.js

Buka **PowerShell** di folder `epicExport`, lalu jalankan:

```powershell
node -v
```

- Kalau muncul angka versi **18 atau lebih** (contoh `v20.11.1`) → lanjut.
- Kalau muncul pesan *"node is not recognized"* → install Node.js LTS dari
  <https://nodejs.org> (pilih **LTS**, next‑next‑finish), lalu **tutup dan buka
  ulang** PowerShell.

### 3.2 Install dependensi (sekali saja)

```powershell
cd C:\nodejs\membership\epicExport
npm install
```

Kalau folder `node_modules` sudah ada, langkah ini boleh dilewati.

### 3.3 Isi file `.env`

Buka file **`epicExport\.env`** dengan Notepad, pastikan baris berikut benar:

```ini
# --- Koneksi SQL Server EpicPOS ---
PORT=5000
DB_USER=sa
DB_PASSWORD=password_sql_server
DB_SERVER=localhost
DB_PORT=1433
DB_NAME=master
DB_ENCRYPT=false
DB_TRUST_SERVER_CERT=true

# --- Kirim ke server membership ---
# Isi ALAMAT SERVER saja (tanpa /api/v1/pos/checks). Contoh lokal: http://localhost:3200
MEMBERSHIP_BASE_URL=https://mitralink.com
MEMBERSHIP_SYNC_API_KEY=epicpos_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx

# --- Opsional (boleh dibiarkan) ---
SYNC_OUTLET_CODE=
SYNC_BATCH_SIZE=200
SYNC_TIMEOUT_MS=20000
SYNC_RETRY_COUNT=3
SYNC_RETRY_DELAY_MS=1000
# Jeda antar tanggal saat kirim per tanggal (1000 = 1 detik).
SYNC_DAY_DELAY_MS=1000
```

| Baris | Wajib | Penjelasan untuk operator |
|---|---|---|
| `DB_USER`, `DB_PASSWORD`, `DB_SERVER`, `DB_PORT` | ya | Akun & alamat SQL Server EpicPOS. Ini yang dipakai aplikasi kasir. |
| `DB_NAME` | ya | Boleh `master`; nama database toko tetap diambil dari URL. |
| `MEMBERSHIP_BASE_URL` | ya | Alamat **server** membership saja: `https://mitralink.com` (production) atau `http://localhost:3200` (server lokal). **Jangan** ditambah `/api/v1/pos/checks` — path itu ditambahkan otomatis oleh epicExport. |
| `MEMBERSHIP_SYNC_API_KEY` | ya | **Harus sama** dengan `SYNC_API_KEY` di `server/.env` milik server membership. Minta ke admin membership. Kalau beda/salah → error `401`. |
| `SYNC_OUTLET_CODE` | tidak | Kalau diisi, semua push memakai outlet ini. Kalau kosong → nama database dipakai sebagai outlet (disarankan kosong). |
| `SYNC_BATCH_SIZE` | tidak | Jumlah baris per kiriman (default 200). Jangan diubah kecuali diminta. |
| `SYNC_TIMEOUT_MS`, `SYNC_RETRY_COUNT`, `SYNC_RETRY_DELAY_MS` | tidak | Pengaturan bila internet lambat: timeout, jumlah percobaan ulang, jeda antar percobaan. |
| `SYNC_DAY_DELAY_MS` | tidak | Jeda antar tanggal saat kirim per tanggal (default `1000` = 1 detik). `0` = tanpa jeda. |

> **Penting:** setiap kali `.env` diubah, **matikan lalu nyalakan ulang** app
> epicExport. Perubahan `.env` tidak terbaca kalau app tidak di-restart.

### 3.4 Nyalakan app epicExport

```powershell
cd C:\nodejs\membership\epicExport
npm start
```

Kalau berhasil akan muncul:

```
[Server] SQL Server read-only API running on http://localhost:5000
```

Biarkan jendela PowerShell itu **tetap terbuka**. Tutup jendela = app mati.

- Ingin app otomatis reload saat file diubah (untuk developer)? Pakai `npm run dev`.
- Error `Port 5000 sudah dipakai` → app lama masih jalan. Tutup jendela lamanya,
  atau ubah `PORT=5001` di `.env` (ingat: alamat di epicReports juga harus diubah).

**Satu file, dua mode.** Semua dijalankan lewat `app.js`. Tanpa opsi tambahan,
`app.js` langsung masuk **mode push** (ditanya database + tanggal). REST API
hanya dinyalakan kalau `--server` ditulis.

| Perintah | Yang terjadi | Port 5000 |
|---|---|---|
| `node app.js` | Mode **push**: ditanya nama database + tanggal, lalu kirim ke staging | tidak dibuka |
| `node app.js --ask` | Sama seperti di atas (ditulis eksplisit) | tidak dibuka |
| `node app.js --db=GTL_GADING_SERPONG --start=2026-09-15 --end=2026-09-15` | Push langsung tanpa pertanyaan (untuk Task Scheduler / cron) | tidak dibuka |
| `node app.js --server` | Mode **server**: REST API hidup, tanpa pertanyaan | dibuka |
| `node app.js --server --ask` | REST API hidup **dan** langsung ditanya data yang mau dipush | dibuka |

Padanan shortcut npm: `npm start` = `node app.js --server`, `npm run push:ask`
= `node app.js --ask`, `npm run dev` = `nodemon app.js --server`.

### 3.5 Tes cepat tanpa mengirim data

Buka **browser** dan akses:

```
http://localhost:5000/api
```

Harus muncul daftar endpoint (`"success": true`). Ini membuktikan app hidup.
Untuk memastikan koneksi SQL Server juga benar, lihat §4 Cara C langkah 1.

---

## 4. Langkah harian (pilih salah satu cara)

Ketiga cara di bawah hasilnya **sama**: data masuk ke staging server membership.
Pilih yang paling nyaman.

| Cara | Cocok untuk | Butuh app epicExport menyala? |
|---|---|---|
| **A. CLI (`node app.js`)** | Operator, penjadwalan otomatis | tidak |
| **B. HTTP dari app epicReports** | Integrasi tombol/otomasi di aplikasi | ya |
| **C. Postman / PowerShell** | Uji coba manual sesekali | ya |

> **Selalu mulai dengan `dryRun`.** Perintah ini hanya menampilkan apa yang
> *akan* dikirim (jumlah baris, contoh 3 baris, daftar yang dilewati) dan
> **tidak mengirim apa pun** ke server membership.

### Cara A — paling mudah untuk operator (CLI `app.js`)

Jalankan dari folder `epicExport`. Nama database (`--db`) **wajib** sama dengan
nama database toko di SQL Server.

> Semua perintah di Cara A memakai `node app.js`. Script lama
> `node scripts/push-check.js` masih berfungsi dan sintaks opsinya **sama persis**,
> tapi tidak perlu dipakai lagi (logikanya sudah ada di `app.js`).

**A.1 Simulasi (tidak mengirim) untuk tanggal kemarin**

```powershell
cd C:\nodejs\membership\epicExport
$tgl = (Get-Date).AddDays(-1).ToString('yyyy-MM-dd')
node app.js --db=GTL_GADING_SERPONG --start=$tgl --end=$tgl --dry-run
```

Yang perlu dicek di hasilnya:

- `rowCount` — jumlah check yang akan dikirim (kalau `0`, cek tanggal/database).
- `skippedCount` — idealnya `0`. Kalau ada, baca daftar `skipped`: ada baris yang
  tidak bisa dikirim beserta alasannya.
- `sample` — contoh 3 baris; pastikan `bill`, `memberId`, `totalAmount` masuk akal.

**A.2 Kirim sungguhan**

```powershell
node app.js --db=GTL_GADING_SERPONG --start=$tgl --end=$tgl
```

Catat `batchId` yang muncul, lalu serahkan ke admin untuk commit (§5). Contoh
hasil (dipotong):

```json
{
  "database": "GTL_GADING_SERPONG",
  "outletCode": "GTL_GADING_SERPONG",
  "rowCount": 17,
  "skippedCount": 0,
  "batchCount": 1,
  "ok": true,
  "batches": [
    {
      "batch": 1,
      "batchId": 12,
      "status": "STAGED",
      "rowCount": 17,
      "okCount": 17,
      "warningCount": 0,
      "errorCount": 0,
      "canCommit": true,
      "commit": null
    }
  ]
}
```

**A.3 Contoh tanggal lain**

```powershell
# tanggal tertentu
node app.js --db=GTL_GADING_SERPONG --start=2026-09-15 --end=2026-09-15

# rentang beberapa hari -> dikirim PER TANGGAL, jeda 1 detik
# 2026-09-01 dikirim, jeda, 2026-09-02 dikirim, jeda, ... 2026-09-30 dikirim
node app.js --db=GTL_GADING_SERPONG --start=2026-09-01 --end=2026-09-30

# rentang beberapa hari tapi mau sekali kirim (perilaku lama)
node app.js --db=GTL_GADING_SERPONG --start=2026-09-01 --end=2026-09-30 --range

# atur sendiri jeda antar tanggal (milidetik; 0 = tanpa jeda)
node app.js --db=GTL_GADING_SERPONG --start=2026-09-01 --end=2026-09-30 --delay=2000

# outlet berbeda dari nama database
node app.js --db=GTL_GADING_SERPONG --start=$tgl --end=$tgl --outlet=GTL_GDS

# kirim lalu langsung commit (hati-hati: tanpa review admin)
node app.js --db=GTL_GADING_SERPONG --start=$tgl --end=$tgl --auto-commit
```

Kalau `--start` dan `--end` berbeda, epicExport **tidak** mengirim seluruh rentang
dalam satu payload. Setiap tanggal dikirim sendiri-sendiri (satu hari satu
request), dengan jeda default 1 detik di antaranya, misalnya:

```text
[1/3] 2026-09-01 : 350 baris, 2 batch, 780 ms
           batchId: 128, 129
           jeda 1000 ms ...
[2/3] 2026-09-02 : tidak ada data, dilewati.
           jeda 1000 ms ...
[3/3] 2026-09-03 : 280 baris, 1 batch, 620 ms
           batchId: 130
Ringkasan: 2/3 tanggal terkirim, 630 baris, 3 batch, 2410 ms.
```

Tanggal yang tidak ada transaksinya dilewati (bukan error). Kalau satu tanggal
gagal (mis. server menolak), tanggal berikutnya tetap dikirim dan di akhir
muncul daftar tanggal yang gagal — jalankan ulang tanggal tersebut saja. Kalau
koneksi database putus, proses berhenti lebih awal dan tanggal yang belum
diproses ikut dilaporkan.

Daftar opsi lengkap:

| Opsi | Arti |
|---|---|
| `--db=<nama>` | Nama database toko (wajib). |
| `--start=<YYYY-MM-DD>`, `--end=<YYYY-MM-DD>` | Rentang tanggal check (wajib, inklusif). Beda tanggal = dikirim per tanggal. |
| `--outlet=<kode>` | Awalan bill kalau berbeda dari nama database. |
| `--batch-size=<n>` | Baris per kiriman; default 200. |
| `--delay=<ms>` | Jeda antar tanggal saat mode per tanggal; default `SYNC_DAY_DELAY_MS` (1000 ms). |
| `--range` | Matikan mode per tanggal: seluruh rentang dikirim dalam satu proses. |
| `--dry-run` | Simulasi, tidak mengirim. |
| `--auto-commit` | Kirim lalu langsung commit (hanya kalau tidak ada `ERROR`). |
| `--override` | Paksa kirim walau data yang sama pernah dikirim sebelumnya. |

Kalau lupa opsinya, jalankan `node app.js --help` → muncul bantuan.

**A.4 Mode interaktif (tanpa hafal argumen)**

Untuk operator yang tidak mau mengetik perintah panjang. Mode ini ada di file
`app.js` yang sama (tanpa opsi apa pun), jadi tidak perlu script tambahan —
logika push tetap memakai service yang sama dengan A.1–A.3.

```powershell
cd C:\nodejs\membership\epicExport
node app.js
```

Bisa juga lewat shortcut npm (isinya sama):

```powershell
npm run push:ask
```

Yang muncul di layar:

```
=== Push check EpixPOS ke staging membership ===
Tujuan: POST https://mitralink.com/api/v1/pos/checks
Tekan Enter untuk memakai nilai dalam [ ], ketik q untuk batal.

Nama database EpicPOS: GTL_GADING_SERPONG
Tanggal mulai [2026-11-30]: 2026-09-15
Tanggal akhir [2026-09-15]: 2026-09-16
```

Setelah tiga jawaban terisi, script menampilkan ringkasan lalu **otomatis**
mengirim ke `POST {MEMBERSHIP_BASE_URL}/api/v1/pos/checks` (tidak ada pertanyaan
konfirmasi tambahan). Contoh ringkasannya:

```
--- Rencana push ---------------------------------
Database   : GTL_GADING_SERPONG
Outlet     : GTL_GADING_SERPONG
Rentang    : 2026-09-15 s/d 2026-09-16
Tujuan     : POST https://mitralink.com/api/v1/pos/checks
Dry run    : tidak
Auto commit: tidak (admin yang commit)
--------------------------------------------------
```

Baris `Tujuan` mengikuti `MEMBERSHIP_BASE_URL` di `.env`. Kalau diarahkan ke
server lokal, tampilannya `http://localhost:3200/api/v1/pos/checks`.

Aturan pengisian:

| Ketikan | Efek |
|---|---|
| langsung Enter | pakai nilai di dalam `[ ]` (tanggal mulai default = hari ini, tanggal akhir default = tanggal mulai) |
| `q` / `quit` / `exit` / `batal` | berhenti, tidak ada data dikirim |
| `2026-09-15` atau `2026/09/15` | tanggal valid (disimpan sebagai `2026-09-15`) |
| format lain (mis. `15-09-2026`) | ditanya ulang |
| tanggal akhir < tanggal mulai | ditanya ulang untuk tanggal akhir |
| nama database berspasi | ditolak, ditanya ulang |

Opsi tambahan tetap bisa dipakai. Kalau `--db`, `--start`, dan `--end` sudah
diisi semua, tidak ada pertanyaan yang muncul (sama seperti A.1–A.3):

```powershell
# simulasi tanpa kirim (aman untuk latihan)
node app.js --dry-run

# lewati pertanyaan tanggal
node app.js --start=2026-09-15 --end=2026-09-16

# lengkap tanpa pertanyaan
node app.js --db=GTL_GADING_SERPONG --start=2026-09-15 --end=2026-09-16
```

Opsi tambahan cukup ditulis langsung setelah `node app.js`. Kalau tetap ingin
lewat npm, opsinya harus diletakkan setelah `--` (`npm run push:ask -- --db=...`).
**Tetapi di PowerShell tanda `--` dimakan PowerShell**, sehingga opsi tidak sampai
ke app — `--dry-run` malah dibaca sebagai opsi npm sendiri dan push tetap
terkirim. Jadi untuk opsi apa pun pakai `node app.js ...`; `npm run push:ask`
hanya untuk mode tanya tanpa opsi.

Butuh REST API tetap terbuka sambil mengisi prompt? Tambahkan `--server`:

```powershell
node app.js --server --ask
```

### Cara B — dari aplikasi epicReports (lewat HTTP)

Cara ini dipakai kalau epicReports ingin menyediakan tombol
**"Kirim ke Membership"** atau menjadwalkan push sendiri.

**B.1 Pastikan epicExport menyala** (§3.4). Semua request di bawah diarahkan ke
`http://<host-epicExport>:5000`.

**B.2 Endpoint yang dipakai**

```
POST /api/{db_name}/check/push?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
```

| Query | Wajib | Arti |
|---|---|---|
| `startDate`, `endDate` | ya | Tanggal check, format `YYYY-MM-DD`, inklusif. |
| `outlet` | tidak | Kode outlet untuk awalan bill (default: `SYNC_OUTLET_CODE`, lalu nama database). |
| `dryRun=1` | tidak | Simulasi, tidak mengirim. |
| `autoCommit=1` | tidak | Staging lalu langsung commit. Sebaiknya **jangan** dipakai kecuali sudah disepakati. |
| `override=1` | tidak | Paksa kirim walau bill yang sama pernah dikirim. |
| `batchSize=200` | tidak | Baris per request ke server membership. |

Catatan: **tidak perlu body**. Semua parameter lewat URL, method tetap `POST`.

**B.3 Contoh kode (Node.js 18+, tanpa library tambahan)**

```js
// epicReports: kirim check satu hari untuk satu database
async function kirimCheckKeMembership({ database, tanggal, dryRun = false }) {
  const url =
    `http://localhost:5000/api/${encodeURIComponent(database)}/check/push` +
    `?startDate=${tanggal}&endDate=${tanggal}` +
    (dryRun ? '&dryRun=1' : '');

  const res = await fetch(url, { method: 'POST' });
  const body = await res.json();

  if (!res.ok || body.success === false) {
    throw new Error(body.message || `Gagal kirim (HTTP ${res.status})`);
  }

  return body; // { success, rowCount, skippedCount, batchCount, batches: [...] }
}

// pemakaian: coba simulasi dulu, lalu kirim sungguhan
const simulasi = await kirimCheckKeMembership({
  database: 'GTL_GADING_SERPONG',
  tanggal: '2026-09-15',
  dryRun: true
});
console.log(`Akan kirim ${simulasi.rowCount} check, dilewati ${simulasi.skippedCount}`);

const hasil = await kirimCheckKeMembership({
  database: 'GTL_GADING_SERPONG',
  tanggal: '2026-09-15'
});
console.log('Batch:', hasil.batches.map((b) => b.batchId).join(', '));
```

Kalau epicReports memakai **axios**:

```js
const { data } = await axios.post(
  'http://localhost:5000/api/GTL_GADING_SERPONG/check/push?startDate=2026-09-15&endDate=2026-09-15'
);
```

**B.4 Menampilkan hasil ke pengguna (saran teks)**

| Kondisi hasil | Teks yang ditampilkan |
|---|---|
| `rowCount = 0` / `batchCount = 0` | "Tidak ada transaksi pada tanggal tersebut." |
| semua `batches[].errorCount = 0` dan `warningCount = 0` | "Berhasil dikirim. Menunggu persetujuan admin (batch #12)." |
| ada `batches[].warningCount > 0` | "Terkirim, tapi ada N baris perlu dicek admin (kode member tidak dikenal)." |
| ada `batches[].duplicate: true` | "Data tanggal ini sudah pernah dikirim — tidak dikirim ulang." |
| ada `batches[].errorCount > 0` | "Masuk staging tetapi ada N baris error. Perbaiki di POS lalu kirim ulang." |

**B.5 Catatan integrasi**

- epicExport mengaktifkan **CORS**, jadi boleh dipanggil dari aplikasi web di
  jaringan yang sama.
- Jangan menaruh `MEMBERSHIP_SYNC_API_KEY` di kode front-end epicReports.
  API key cukup di `epicExport/.env`; epicReports hanya memanggil epicExport.
- Timeout yang disarankan di sisi epicReports: **60 detik** (1 hari biasanya
  < 1 detik; 1 bulan bisa lebih lama karena dipecah per 200 baris).

### Cara C — Postman / PowerShell / browser

**C.1 Lihat data mentah dulu (GET, tidak mengubah apa pun)**

Buka browser:

```
http://localhost:5000/api/GTL_GADING_SERPONG/check?startDate=2026-09-15&endDate=2026-09-15
```

Akan tampil JSON berisi `rowCount` dan `rows`. Kalau muncul pesan
`Tabel OP_MonthlyCheck tidak ditemukan...`, berarti nama database salah.

**C.2 Kirim (POST)**

```powershell
# simulasi
Invoke-RestMethod -Method Post -Uri "http://localhost:5000/api/GTL_GADING_SERPONG/check/push?startDate=2026-09-15&endDate=2026-09-15&dryRun=1"

# kirim sungguhan
Invoke-RestMethod -Method Post -Uri "http://localhost:5000/api/GTL_GADING_SERPONG/check/push?startDate=2026-09-15&endDate=2026-09-15"
```

Postman:

1. Method: **POST**
2. URL: `http://localhost:5000/api/GTL_GADING_SERPONG/check/push?startDate=2026-09-15&endDate=2026-09-15&dryRun=1`
3. Tab **Body** → pilih **none**
4. Klik **Send**; cek `rowCount`, lalu hapus `&dryRun=1` dan **Send** lagi untuk
   benar-benar mengirim.

---

## 5. Setelah push: review & commit oleh admin

Setelah push, data **belum** masuk laporan. Admin membership harus menyetujui
(commit). Saat ini belum ada halaman khusus di Admin App, jadi langkah di bawah
dilakukan lewat **Postman** atau **PowerShell**. Semua langkah butuh **JWT
admin** (token login).

### 5.1 Ambil token admin (sekali per sesi)

Ganti `email` dan `password` dengan akun admin membership:

```powershell
$login = Invoke-RestMethod -Method Post `
  -Uri "https://mitralink.com/api/admin/auth/login" `
  -ContentType "application/json" `
  -Body '{"email":"admin@mitralink.com","password":"passwordadmin"}'

$token = $login.data.token
$h = @{ Authorization = "Bearer $token" }
$token.Substring(0,20) + '...'   # cek token terisi
```

> Token bisa dipakai berulang sampai kedaluwarsa. Kalau balasan berubah menjadi
> `401`, ulangi langkah ini (token habis).

### 5.2 Lihat daftar batch yang menunggu

```powershell
(Invoke-RestMethod -Headers $h -Uri "https://mitralink.com/api/admin/imports/epicpos?status=STAGED").data.batches |
  Format-Table batchId, outletCode, status, rowCount, okCount, warningCount, errorCount, createdAt -AutoSize
```

Yang perlu dilihat tiap batch:

| Field | Arti |
|---|---|
| `batchId` | Nomor batch (dipakai untuk commit). |
| `outletCode` | Toko asal data. |
| `window.startDate` / `window.endDate` | Tanggal data yang dikirim. |
| `rowCount` | Jumlah baris. |
| `okCount` / `warningCount` / `errorCount` | Rincian status baris. |
| `canCommit` | `true` bila baris siap di-commit. |
| `status` | `STAGED` (menunggu), `COMMITTED` (sudah masuk), `REJECTED` (ditolak). |
| `createdAt` | Waktu data dikirim. |
| `committedAt` / `committedBy` | Waktu & admin yang melakukan commit (kalau sudah). |

Total data ada di `data.total`, `data.page`, `data.pageSize`, `data.totalPages`.
Default 10 batch per halaman — tambah `&pageSize=50` bila batch banyak.
Mau lihat semua status (bukan hanya `STAGED`)? Hapus `?status=STAGED`.

### 5.3 Lihat isi batch (opsional tapi disarankan)

```powershell
# ringkasan batch (canCommit, commitResult, jumlah baris)
(Invoke-RestMethod -Headers $h -Uri "https://mitralink.com/api/admin/imports/epicpos/12").data

# baris yang perlu perhatian (WARNING / ERROR)
(Invoke-RestMethod -Headers $h -Uri "https://mitralink.com/api/admin/imports/epicpos/12/rows?severity=WARNING").data.rows |
  Format-Table rowNo, bill, memberId, totalAmount, billDate, severity, message -AutoSize
```

`severity` bisa `OK`, `WARNING`, atau `ERROR`. Tanpa `severity`, semua baris
ditampilkan (default 50 per halaman; tambah `&pageSize=200` bila perlu).

### 5.4 Commit (menyetujui)

```powershell
Invoke-RestMethod -Method Post -Headers $h -Uri "https://mitralink.com/api/admin/imports/epicpos/12/commit"
```

Balasan sukses:

```json
{
  "success": true,
  "message": "EpixPOS sync batch committed",
  "data": {
    "batchId": 12,
    "status": "COMMITTED",
    "outletCode": "GTL_GADING_SERPONG",
    "inserted": 17,
    "updated": 0,
    "skipped": 0,
    "transactions": {
      "inserted": 17,
      "updated": 0,
      "skipped": 0,
      "syncType": "EpixPOS",
      "merchantId": 0
    },
    "message": "Batch #12 committed — 17 transaction row(s) inserted."
  }
}
```

| Field | Arti |
|---|---|
| `inserted` | Baris baru yang masuk `transaction`. |
| `updated` | Baris lama dengan bill sama yang diperbarui (bukan dobel). |
| `skipped` | Baris yang tidak diproses. |
| `data.message` | Ringkasan dalam bahasa manusia, mis. `Batch #12 committed — 17 transaction row(s) inserted.` |

Commit akan **ditolak (409)** kalau batch masih punya baris `ERROR`, atau batch
sudah pernah di-commit. Data yang salah harus diperbaiki di POS lalu dikirim ulang.

### 5.5 Memastikan data sudah masuk

```powershell
(Invoke-RestMethod -Headers $h -Uri "https://mitralink.com/api/admin/transactions?search=GTL_GADING_SERPONG&pageSize=10").data.rows |
  Format-Table bill, memberId, totalAmount, billDate, syncType -AutoSize
```

`search` mencari di `bill`, `note`, `redeemCode`, nama member, dan nama merchant.
Untuk melihat beberapa hari sekaligus bisa tambahkan `inputDateFrom` /
`inputDateTo` (format `YYYY-MM-DD`).

Atau lewat SQL (untuk tim teknis):

```sql
SELECT bill, memberId, totalAmount, billDate, syncType
FROM transaction
WHERE syncType = 'EpixPOS' AND bill LIKE 'GTL_GADING_SERPONG.%'
ORDER BY billDate DESC;
```

### 5.6 Membatalkan batch yang salah (sebelum commit)

Kalau ternyata yang dikirim tanggal/toko yang salah, hapus batch **selama masih
`STAGED`**:

```powershell
Invoke-RestMethod -Method Delete -Headers $h -Uri "https://mitralink.com/api/admin/imports/epicpos/12"
```

Batch yang sudah `COMMITTED` **tidak bisa** dihapus (untuk menjaga jejak audit).
Kalau data yang sudah ter-commit ternyata salah, perbaiki di POS lalu kirim ulang
tanggal tersebut — commit ulang akan **mengupdate** baris yang sama, bukan
menggandakan.

---

## 6. Membaca hasil push (arti setiap field)

Contoh hasil ada di §4 Cara A. Artinya:

| Field | Arti | Kalau nilainya tidak wajar |
|---|---|---|
| `database` | Database yang dibaca. | Salah nama database → cek URL/`--db`. |
| `outletCode` | Awalan bill yang dipakai. | Kalau kosong → isi `SYNC_OUTLET_CODE` atau `--outlet`. |
| `filter.startDate` / `filter.endDate` | Tanggal yang dipakai. | Pastikan sesuai permintaan (inklusif). |
| `sourceRowCount` | Jumlah check di SQL Server. | `0` → tidak ada transaksi di tanggal itu, atau check batal (`Void = 1`) tidak dihitung. |
| `rowCount` | Jumlah baris yang akan/sudah dikirim. | Lebih kecil dari `sourceRowCount` → lihat `skipped`. |
| `skippedCount` + `skipped` | Baris yang dilewati beserta alasannya. | Seharusnya `0`. Alasan umum: bill > 50 karakter, `CheckID` kosong, bill dobel. |
| `batchSize`, `batchCount` | Dipecah per berapa baris; jadi berapa batch. | `batchCount = 5` berarti ada 5 `batchId`; semuanya harus di-commit. |
| `batches[].batchId` | Nomor batch di server membership. | Dicatat untuk commit. |
| `batches[].status` | `STAGED` = menunggu commit. | `COMMITTED` = sudah masuk (bila `autoCommit`). |
| `batches[].okCount` / `warningCount` / `errorCount` | Rincian status baris. | `errorCount > 0` → batch tidak bisa di-commit. |
| `batches[].canCommit` | Boleh lanjut commit atau tidak. | `false` → lihat `errorCount`. |
| `batches[].commit` | Hasil commit (kalau `autoCommit`). | `null` = masih menunggu admin. |
| `batches[].duplicate: true` | Bill yang sama sudah pernah dikirim. | **Aman**, bukan kegagalan. Lanjut ke batch lain. |
| `durationMs` | Lama proses. | Ribuan ms untuk satu bulan penuh itu normal. |

---

## 7. Status per baris: OK / WARNING / ERROR

Setiap baris check dinilai server membership saat diterima:

| Status | Kapan muncul | Menghalangi commit? | Tindakan |
|---|---|---|---|
| **OK** | Data lengkap dan valid. | tidak | — |
| **WARNING** | (a) `memberId` (dari `Remark` di POS) tidak ada di tabel `members`; (b) bill dobel dalam satu kiriman. | **tidak** | Baris tetap masuk `transaction`. Minta admin cek kode member di POS. |
| **ERROR** | `bill` kosong, `totalAmount` bukan angka/negatif, atau `billDate` tidak valid. | **ya** | Perbaiki data di EpicPOS, lalu kirim ulang tanggal tersebut. |

Melihat baris yang bermasalah setelah push:

```powershell
(Invoke-RestMethod -Headers $h -Uri "https://mitralink.com/api/admin/imports/epicpos/12/rows?severity=ERROR").data.rows |
  Format-Table rowNo, bill, message -AutoSize
```

---

## 8. Kalau muncul pesan error

Urutan troubleshooting: **baca pesan → cocokkan tabel → jalankan solusi**.

### 8.1 Error saat menjalankan `push-check.js` / memanggil epicExport

| Pesan / kode | Arti | Solusi |
|---|---|---|
| `MEMBERSHIP_SYNC_API_KEY belum diset di .env epicExport.` | API key kosong, atau perintah dijalankan dari folder lain sehingga `.env` tidak terbaca. | Isi `MEMBERSHIP_SYNC_API_KEY` di `.env` (minta ke admin membership); jalankan `node app.js` **dari folder `epicExport`**. |
| `Server membership menolak batch (401)` | API key salah / tidak cocok dengan server. | Pastikan nilainya **persis sama** dengan `SYNC_API_KEY` di `server/.env`. Tidak boleh ada spasi/enter di akhir baris. |
| `Server membership menolak batch (409)` | Data yang sama sudah pernah dikirim. | **Bukan error.** Hasil menampilkan `duplicate: true` + `batchId` lama. Ingin memaksa? tambah `--override`. |
| `Server membership menolak batch (422)` | Payload/outlet ditolak (mis. `outlet` kosong atau > 500 baris). | Isi `--outlet=` yang valid (`A-Z`, `0-9`, `_`, `-`, maks 50 karakter); turunkan `--batch-size`. |
| `Server membership menolak batch (404): Route not found` | `MEMBERSHIP_BASE_URL` diisi terlalu panjang (mis. `http://localhost:3200/api/v1/pos/checks`), sehingga URL menjadi dobel path. | Isi **alamat server saja**: `MEMBERSHIP_BASE_URL=http://localhost:3200`. Path `/api/v1/pos/checks` sudah otomatis (lihat §13.1). Restart app setelah mengubah `.env`. |
| `Server membership bermasalah (5xx)` | Server membership sedang gangguan. | Tunggu beberapa menit, jalankan ulang. Aman diulang. |
| `Timeout 20000ms saat menghubungi ...` | Koneksi lambat / jaringan putus. | Cek internet, coba lagi. Bisa naikkan `SYNC_TIMEOUT_MS=60000`. |
| `Gagal menghubungi https://...` / `502` | Server membership tidak terjangkau. | Cek `MEMBERSHIP_BASE_URL`, firewall/proxy, pastikan server hidup. |
| `Tidak ada baris check yang bisa dikirim pada rentang tanggal tersebut.` | Tidak ada data, atau semua baris dilewati. | Cek tanggal, nama database, dan daftar `skipped`. |
| `Parameter startDate dan endDate wajib diisi dengan format YYYY-MM-DD.` | Tanggal salah format. | Pakai `2026-09-15`, bukan `15-09-2026` atau `2026/09/15`. |
| `Parameter startDate tidak boleh lebih besar dari endDate.` | Urutan tanggal terbalik. | Tukar `--start` dan `--end`. |
| `Tabel OP_MonthlyCheck tidak ditemukan di database "X".` | Nama database salah / bukan database EpicPOS. | Cek daftar database: `SELECT name FROM sys.databases;` |
| `Login failed for user 'sa'` | Akun/password SQL Server salah. | Perbaiki `DB_USER`/`DB_PASSWORD` di `.env`, lalu restart app. |
| `Port 5000 sudah dipakai` | App epicExport lama masih jalan. | Tutup jendela lama, atau ubah `PORT`. |
| `push-check failed: ...` | Ringkasan kegagalan (detail ada di baris atasnya). | Ikuti pesan detailnya. |

### 8.2 Error saat commit (sisi admin)

| Pesan / kode | Arti | Solusi |
|---|---|---|
| `401` | JWT admin tidak ada / kedaluwarsa. | Login ulang (§5.1), pakai token baru. |
| `404` | `batchId` tidak ada. | Cek ulang nomor batch dari daftar (§5.2). |
| `409` + "masih ada error" | Batch berisi baris `ERROR`. | Perbaiki data di POS, kirim ulang tanggal tersebut. |
| `409` + "sudah committed" | Batch sudah pernah di-commit. | Tidak perlu di-commit lagi. |
| `409` + "hanya batch STAGED yang bisa dihapus" | Mencoba hapus batch yang sudah commit. | Biarkan; perbaiki lewat push ulang. |

### 8.3 "Sudah push tapi data tidak muncul di laporan"

Itu **normal** kalau belum di-commit. Cek berurutan:

1. Apakah push menghasilkan `batchId`? Kalau tidak → push gagal (lihat §8.1).
2. Apakah batch masih `STAGED`? → `GET /api/admin/imports/epicpos?status=STAGED`.
3. Sudah commit? → §5.4.
4. Setelah commit, cek `transaction` (§5.5). Kalau hasilnya `inserted = 0` dan
   `updated = 17`, artinya data sudah ada sebelumnya (tidak dobel) — ini benar.

---

## 9. Jadwal otomatis tiap hari

Push harian paling aman dijalankan **jam 01:00** untuk **hari sebelumnya**.

### 9.1 Windows Task Scheduler

1. Buka **Task Scheduler** → **Create Task** (bukan *Basic Task*).
2. Tab **General**: nama `EpixPOS Push Membership`, pilih **Run whether user is
   logged on or not**.
3. Tab **Triggers** → **New** → Daily, jam `01:00`.
4. Tab **Actions** → **New** → Program: `powershell.exe`
   Arguments:

   ```
   -NoProfile -ExecutionPolicy Bypass -Command "cd 'C:\nodejs\membership\epicExport'; $tgl=(Get-Date).AddDays(-1).ToString('yyyy-MM-dd'); node app.js --db=GTL_GADING_SERPONG --start=$tgl --end=$tgl"
   ```

5. Tab **Conditions**: hilangkan centang **Start the task only if the computer is
   on AC power** (khusus laptop).
6. Tab **Settings**: centang **Run task as soon as possible after a scheduled
   start is missed**.
7. **OK**, lalu klik kanan task → **Run** untuk uji sekali.
8. Cek kolom **Last Run Result**: `0x0` berarti sukses.

Ingin menyimpan log harian? Buat foldernya sekali saja:

```powershell
New-Item -ItemType Directory -Force 'C:\nodejs\membership\epicExport\logs' | Out-Null
```

Lalu pakai Arguments ini:

```
-NoProfile -ExecutionPolicy Bypass -Command "cd 'C:\nodejs\membership\epicExport'; $tgl=(Get-Date).AddDays(-1).ToString('yyyy-MM-dd'); node app.js --db=GTL_GADING_SERPONG --start=$tgl --end=$tgl *>> 'C:\nodejs\membership\epicExport\logs\push-$(Get-Date -Format yyyyMMdd).log'"
```

### 9.2 Beberapa outlet sekaligus

Buat satu task per database, atau satu script yang memanggil berulang:

```powershell
$tgl = (Get-Date).AddDays(-1).ToString('yyyy-MM-dd')
$dbs = @('GTL_GADING_SERPONG','GTL_KARAWACI','GTL_BANDUNG')

foreach ($db in $dbs) {
  Write-Host "=== $db $tgl ==="
  node app.js --db=$db --start=$tgl --end=$tgl
}
```

> Untuk penjadwalan, **selalu** pakai argumen lengkap (`--db --start --end`).
> Mode tanya (`node app.js` tanpa opsi) butuh manusia di depan keyboard, jadi
> tidak cocok untuk Task Scheduler / cron.

### 9.3 Linux / cron

```bash
0 1 * * * cd /opt/epicExport && /usr/bin/node app.js --db=GTL_GADING_SERPONG --start=$(date -d yesterday +\%F) --end=$(date -d yesterday +\%F) >> /var/log/push-check.log 2>&1
```

> **Catatan untuk push otomatis:** menjalankan dua kali untuk tanggal yang sama
> tidak membuat data dobel — server menjawab `duplicate: true`. Commit tetap
> dilakukan admin, kecuali Anda sengaja memakai `--auto-commit`.

---

## 10. Aturan data yang perlu diketahui (untuk bisnis)

1. **Nomor bill berawalan outlet** — `GTL_GADING_SERPONG.20260915.10018`.
   Tujuannya agar dua toko dengan `CheckID` sama tidak saling menimpa.
   Bill yang lebih dari 50 karakter **dilewati** (muncul di `skipped`), bukan
   dipotong diam-diam.
2. **Check batal tidak dikirim** — hanya baris dengan `Void = 0` yang diambil.
3. **Jam mengikuti jam POS** — `billDate` dikirim apa adanya dari SQL Server,
   jadi tidak bergeser karena zona waktu.
4. **Kode member diambil dari `OP_MonthlyItemDiscount.Remark`.** Kalau kolom itu
   kosong, check tetap dikirim **tanpa** member. Kalau isinya kode yang tidak
   terdaftar di tabel `members`, baris menjadi `WARNING` (boleh commit) dan
   kodenya dicatat di `unknownMembers`.
5. **Tidak ada penulisan point** — sinkronisasi ini hanya memindahkan data
   transaksi (`transaction`), tidak mengubah saldo point member.
6. **Commit bersifat idempotent** — mengirim dan commit ulang tanggal yang sama
   akan **memperbarui** baris lama (bill sama), bukan membuat duplikat.
7. **`merchantId` default `0`** — kalau outlet perlu terhubung ke merchant
   tertentu, minta admin mengisi `EPICPOS_MERCHANT_MAP` di `server/.env`.
8. **Baris staging tidak dihapus setelah commit** — disimpan untuk audit.

---

## 11. Checklist sebelum dipakai di production

Dikerjakan bersama admin membership / tim teknis:

- [ ] `server/AI-agent/epicpos-sync-staging.sql` sudah dijalankan di DB
      production (tabel `epicpos_sync_batch` dan `epicpos_check_daily` ada).
- [ ] `SYNC_API_KEY` sudah diisi di `server/.env` production, server sudah
      di-restart.
- [ ] `MEMBERSHIP_SYNC_API_KEY` di `epicExport/.env` **sama** dengan nilai di atas.
- [ ] `MEMBERSHIP_BASE_URL=https://mitralink.com` (bukan `127.0.0.1`).
- [ ] Uji `dryRun` untuk satu hari berjalan tanpa `skipped`.
- [ ] Uji push satu hari → cek batch `STAGED` di admin → commit → cek
      `transaction` (`syncType = 'EpixPOS'`).
- [ ] Nama database per outlet sudah dicatat (mis. GTL_GADING_SERPONG → outlet
      code yang dipakai di laporan).
- [ ] Task Scheduler / cron sudah dibuat dan diuji **Run** manual.
- [ ] Ada PIC yang memantau batch `STAGED` tiap pagi dan melakukan commit.

---

## 12. FAQ

**T: Apakah aman menjalankan push dua kali untuk tanggal yang sama?**
Ya. Server menyimpan sidik jari batch (outlet + tanggal + daftar bill). Kiriman
identik kedua kali dijawab `409` dan dilaporkan `duplicate: true`. Commit ulang
juga hanya memperbarui baris yang sama.

**T: Kenapa `rowCount` lebih kecil dari jumlah transaksi di POS?**
Beberapa kemungkinan: check berstatus `Void = 1` (batal) tidak diambil; bill
lebih dari 50 karakter; atau bill dobel dalam satu kiriman. Semua yang dilewati
tercatat di `skipped`.

**T: Apa bedanya `--auto-commit` dengan commit manual admin?**
Hasil akhirnya sama. `--auto-commit` melewati review admin dan **hanya** berjalan
kalau tidak ada baris `ERROR`. Untuk operasi normal, biarkan admin yang commit.

**T: Berapa lama data tersedia di staging?**
Tidak ada batas waktu. Batch `COMMITTED` tidak bisa dihapus lewat API (audit);
batch `STAGED` bisa dihapus.

**T: Apakah butuh VPN / IP publik di toko?**
Tidak. epicExport yang menghubungi server membership (koneksi keluar), jadi mesin
POS tidak perlu dibuka ke internet. Cukup ada akses keluar ke `mitralink.com`
port 443.

**T: Bagaimana kalau internet mati saat push?**
Push mencoba ulang otomatis (default 3x). Kalau tetap gagal, jalankan ulang
perintahnya nanti. Tidak ada data setengah jadi di `transaction`, karena data
baru masuk `transaction` setelah commit.

**T: Apakah epicReports harus menyimpan API key?**
Tidak. API key hanya di `epicExport/.env`. epicReports cukup memanggil
`POST /api/{db}/check/push` di epicExport.

**T: Bisakah mengambil ulang data yang sudah lama (mis. 3 bulan lalu)?**
Bisa, selama data masih ada di SQL Server EpicPOS (`OP_MonthlyCheck`). Cukup
sesuaikan `--start`/`--end` (atau `startDate`/`endDate`).

---

## 13. Referensi teknis

| Dokumen / file | Isi |
|---|---|
| [`README.md`](README.md) | Kontrak endpoint epicExport, contoh payload/response, setup lengkap. |
| `../server/AI-agent/epicpos-sync.md` | Kontrak sisi server membership: validasi, staging, commit, tabel. |
| `../server/AI-agent/epicpos-member-sync.md` | Kontrak endpoint push member (`Member` → `members`, tanpa staging). |
| `member.js` | CLI push member (`--db`, `--batch-size`, `--dry-run`). |
| `scripts/test-push-member.js` | Test offline push member (batching, retry, header, validasi). |
| `../server/AI-agent/epicpos-sync-staging.sql` | DDL tabel staging (untuk DBA). |
| `app.js` | Entry tunggal: mode push (`node app.js`) + mode REST API (`node app.js --server`). |
| `scripts/push-check.js` | Versi lama CLI push (masih jalan, opsi sama seperti `node app.js`). |
| `scripts/push-check-interactive.js` | Versi lama mode tanya (penggantinya `node app.js`). |
| `scripts/test-push-check.js` | Test offline tanpa SQL Server & tanpa server membership. |

Menjalankan test offline (aman, tidak mengirim data):

```powershell
cd C:\nodejs\membership\epicExport
node scripts/test-push-check.js   # check harian  -> 12 assertions passed
node scripts/test-push-member.js  # push member   -> 14 assertions passed
```

Harus berakhir dengan `assertions passed` tanpa `FAILED`.

### 13.1 URL penerima push (untuk developer/DBA)

`push-check.js` (dan route `POST /api/{db}/check/push` di epicExport) mengirim data
ke **server membership**, bukan ke API epicExport sendiri:

```
POST {MEMBERSHIP_BASE_URL}/api/v1/pos/checks
```

| Bagian | Diatur di | Contoh production | Contoh lokal |
|---|---|---|---|
| `MEMBERSHIP_BASE_URL` | `epicExport/.env` | `https://mitralink.com` | `http://localhost:3200` |
| `/api/v1/pos/checks` | tetap (hard-code di `src/config/sync.js`) | — | — |
| URL lengkap hasil | — | `https://mitralink.com/api/v1/pos/checks` | `http://localhost:3200/api/v1/pos/checks` |

Yang **salah** (path dobel → `404 Route not found`):

```ini
MEMBERSHIP_BASE_URL=http://localhost:3200/api/v1/pos/checks   # SALAH
```

Yang **benar**:

```ini
MEMBERSHIP_BASE_URL=http://localhost:3200                     # BENAR (path ditambah otomatis)
```

Detail request/response sisi penerima:

- Route: `server/src/routes/v1/pos.router.js` (`POST /checks`), handler
  `controllers/v1/posChecks.controller.js` → `modules/sync/epicpos.service.js`
  (`stageChecks`) → tabel staging `epicpos_sync_batch` + `epicpos_check_daily`.
- Header wajib: `x-api-key` (nilainya `SYNC_API_KEY` di `server/.env`) dan
  `x-source: EpixPOS`.
- Kode balasan: `201` sukses (staging), `401` key salah/kosong, `409` duplikat,
  `422` validasi gagal, `503` `SYNC_API_KEY` belum diset di server.
- `/api/admin/imports/epicpos` **bukan** penerima push; itu endpoint admin untuk
  review, commit, dan hapus batch (§5).
- Cara cepat memastikan tujuan kiriman: lihat field `endpoint` pada output
  `push-check.js`; kalau `--dry-run`, tidak ada request HTTP yang dikirim.

---

## 14. Push member EpixPOS (`Member` → `members`)

Selain data check harian, epicExport bisa mengirim **master member** EpicPOS
(tabel SQL Server `Member`) ke tabel `members` di server membership.
Berbeda dengan check, **tidak ada staging dan tidak ada commit admin**: member
baru langsung masuk, member yang sudah ada (id sama) dilewati.

Kapan dipakai: saat ada member baru di POS yang belum ada di aplikasi
membership. Boleh dijalankan berulang — push kedua tidak menggandakan data.

### 14.1 Perintah

```powershell
cd C:\nodejs\membership\epicExport

# 1) lihat rencana + contoh baris (tidak mengirim apa pun)
node member.js --db=GTL_GADING_SERPONG --dry-run

# 2) kirim sungguhan
node member.js --db=GTL_GADING_SERPONG        # atau: npm run push:member -- --db=...
```

Tanpa `--db`, script akan menanyakan nama database.

| Opsi | Arti |
|---|---|
| `--db=NAMA` | Database EpicPOS (sama seperti `app.js`). |
| `--batch-size=200` | Baris per kiriman; maksimal 500 (batas server). Default `SYNC_MEMBER_BATCH_SIZE`. |
| `--dry-run` | Hanya menyiapkan payload + 3 contoh baris, tanpa request HTTP. |

### 14.2 Hasil yang ditampilkan

```text
Members synced — 120 inserted, 1.700 existing, 29 skipped (conflict/invalid/duplicate).
```

| Angka | Arti | Tindakan |
|---|---|---|
| `inserted` | Member baru yang masuk `members`. | — |
| `existing` | Sudah ada di membership (id sama), tidak diubah. | Normal saat push ulang. |
| `conflicted` | `phone`/`email` sudah dipakai member lain. | Cek manual; data POS sering memakai email bersama. |
| `invalid` | Baris tidak layak (id kosong / terlalu panjang). | Perbaiki di POS kalau perlu. |
| `duplicate` | Id yang sama muncul dua kali dalam satu payload. | Diabaikan. |

`skippedDetails` (maksimal 50) menunjukkan baris mana yang dilewati beserta
alasannya. Ringkasan per batch ada di `batches`.

### 14.3 Yang perlu diketahui

- Nama member dirapikan jadi Title Case (`AGNES  CHOU` → `Agnes Chou`, spasi
  ganda dibuang); nilai placeholder `0` dari POS dikirim sebagai kosong.
- `phone` atau `email` kosong di POS **diisi kode member** supaya tetap bisa
  disimpan (kolomnya wajib + unik). Jadi jangan kaget melihat nomor HP berisi
  kode member.
- Tanggal lahir kosong/tidak valid memakai `1990-01-01`.
- Member hasil sync **belum bisa login** (password acak). Minta member melakukan
  reset password / daftar ulang.
- Kalau server membership masih versi lama, muncul pesan
  `Endpoint /api/admin/sync/epicPos/members belum tersedia ...` → update server
  dulu.
- Kontrak teknis lengkap: `../server/AI-agent/epicpos-member-sync.md`.
