# epicExport - API OP_MonthlyCheck (SQL Server)

API read-only Node.js + Express + mssql untuk membaca data `OP_MonthlyCheck`
dengan filter rentang tanggal. Nama database **dinamis** lewat path URL.

> **Panduan pemakaian untuk operator / tim epicReports:** lihat
> [`DOC.md`](DOC.md) — langkah harian, arti hasil, troubleshooting, dan
> penjadwalan otomatis. README ini untuk detail teknis/endpoint.

## Setup

```bash
cd epicExport
npm install
```

`.env`:

```ini
PORT=5000
DB_USER=sa
DB_PASSWORD=admin123
DB_SERVER=localhost
DB_PORT=1433
DB_NAME=master
DB_ENCRYPT=false
DB_TRUST_SERVER_CERT=true

# Push check ke server membership (staging)
MEMBERSHIP_BASE_URL=https://mitralink.com
MEMBERSHIP_SYNC_API_KEY=<SYNC_API_KEY server membership>
SYNC_OUTLET_CODE=
SYNC_BATCH_SIZE=200
# Batch push member (maks 500 = limit server)
SYNC_MEMBER_BATCH_SIZE=200
SYNC_TIMEOUT_MS=20000
SYNC_RETRY_COUNT=3
SYNC_RETRY_DELAY_MS=1000
# Jeda antar tanggal saat push per tanggal (1000 = 1 detik, 0 = tanpa jeda)
SYNC_DAY_DELAY_MS=1000
```

> Rentang multi-hari (`--start` ≠ `--end`) dikirim **per tanggal**: satu hari satu
> request, jeda `SYNC_DAY_DELAY_MS` antar tanggal. Pakai `--range` untuk
> mengirim seluruh rentang sekaligus, atau `--delay=<ms>` untuk mengubah jeda.

Menjalankan:

```bash
# mode push (prioritas): ditanya nama database + tanggal, lalu kirim ke staging
node app.js

# mode server (REST API) — perilaku sama seperti versi sebelumnya
npm start          # = node app.js --server
npm run dev        # = nodemon app.js --server
```

Tanpa opsi tambahan, `app.js` masuk **mode push**. REST API hanya dinyalakan
kalau `--server` ditulis (`node app.js --server`), dan bisa digabung dengan
prompt push (`node app.js --server --ask`). Tabel mode lengkap ada di
[`DOC.md` §3.4](DOC.md#34-nyalakan-app-epicexport).

## Struktur folder

```
epicExport/
├── app.js                          # entry tunggal: mode push (default) + mode --server (Express)
├── member.js                       # CLI push member: node member.js --db=<db> [--batch-size] [--dry-run]
├── .env
├── scripts/
│   ├── push-check.js               # (lama) CLI push; opsi sama, sekarang ada di app.js
│   ├── push-check-interactive.js   # (lama) mode tanya; penggantinya: node app.js
│   ├── test-push-check.js          # Test offline: batching, retry, duplicate, bill prefix
│   └── test-push-member.js         # Test offline push member: batching, retry, header, validasi
└── src/
    ├── config/db.js                # koneksi + cache pool per database
    ├── config/sync.js              # konfigurasi push membership (baseUrl, apiKey, batch, retry)
    ├── routes/index.js             # GET /api + GET /api/{db_name}/check + POST /api/{db_name}/check/push
    ├── controllers/opMonthlyCheck.controller.js
    ├── services/opMonthlyCheck.service.js  # query OP_MonthlyCheck + filter tanggal
    ├── services/membershipSync.service.js  # push ke /api/v1/pos/checks (batch + retry)
    ├── services/memberSync.service.js      # push Member -> /api/admin/sync/epicPos/members
    ├── helpers/httpError.js        # error dengan statusCode
    ├── helpers/response.js         # format response success/fail
    └── middleware/errorHandler.js  # handler error terakhir
```

## Endpoint OP_MonthlyCheck

```
GET /api/{db_name}/check?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
```

| Query | Wajib | Keterangan |
| --- | --- | --- |
| `startDate` | ya | Tanggal awal, format `YYYY-MM-DD` |
| `endDate` | ya | Tanggal akhir, format `YYYY-MM-DD` (inklusif sehari penuh) |

Nama database diambil dari **path** (`:db`), bukan query string.
Tanggal dikirim ke SQL Server sebagai parameter (`@startDate`, `@endDate`), bukan disambung ke string SQL.

```powershell
Invoke-RestMethod "http://localhost:5000/api/GTL_GADING_SERPONG/check?startDate=2026-09-15&endDate=2026-09-16"
```

Response:

```json
{
  "success": true,
  "database": "GTL_GADING_SERPONG",
  "table": "OP_MonthlyCheck",
  "filter": { "startDate": "2026-09-15", "endDate": "2026-09-16" },
  "rowCount": 20,
  "rows": [ { "CheckID": "10018", "TimeOpen": "2026-09-16T01:27:45.837Z", "Remark": "Promo" } ]
}
```

Validasi:

- `startDate`/`endDate` wajib, format `YYYY-MM-DD`, harus tanggal valid.
- `startDate` tidak boleh lebih besar dari `endDate`.
- Kalau tabel tidak ada di database yang diminta → `404` `Tabel OP_MonthlyCheck tidak ditemukan di database "...".`

## Push check ke server membership (staging EpixPOS)

```
POST /api/{db_name}/check/push?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
```

| Query | Wajib | Keterangan |
| --- | --- | --- |
| `startDate` | ya | Tanggal awal, format `YYYY-MM-DD` |
| `endDate` | ya | Tanggal akhir, format `YYYY-MM-DD` (inklusif sehari penuh) |
| `outlet` | tidak | `outletCode` (default `SYNC_OUTLET_CODE`, lalu nama database) |
| `dryRun` | tidak | `1` → hanya menyiapkan payload + sample, tanpa request HTTP |
| `autoCommit` | tidak | `1` → staging lalu langsung commit (hanya kalau tidak ada baris ERROR) |
| `override` | tidak | `1` → buat batch baru walau bill yang sama pernah dikirim |
| `batchSize` | tidak | Baris per request (default `SYNC_BATCH_SIZE` / 200) |

Data **tidak** langsung masuk `transaction`: epicExport mengirim ke
`POST {MEMBERSHIP_BASE_URL}/api/v1/pos/checks` (header `x-api-key`) dan server
menyimpannya di staging `epicpos_sync_batch` + `epicpos_check_daily`. Admin
melakukan commit lewat `POST /api/admin/imports/epicpos/:batchId/commit`
(`syncType = 'EpixPOS'`). Kontrak lengkap: `server/AI-agent/epicpos-sync.md`.

Aturan payload:

- `bill` = `OUTLET.YYYYMMDD.CHECKID` (prefix outlet) — `transaction.bill` UNIQUE,
  jadi dua outlet dengan `CheckID` sama tidak saling menimpa. Bill > 50 karakter
  dilewati dan dilaporkan di `skipped`.
- `billDate` dikirim sebagai string waktu lokal POS (`YYYY-MM-DD HH:MM:SS`) hasil
  `CONVERT(..., 120)` di SQL Server, supaya jam tidak bergeser oleh timezone.
- `memberId` = `OP_MonthlyItemDiscount.Remark` apa adanya; kode yang belum ada di
  `members` menjadi `WARNING` (tidak memblokir commit).
- Retry (default 3x) hanya untuk timeout / gangguan jaringan / HTTP 5xx / 429.
  Balasan `409` (bill identik sudah pernah dikirim) dilaporkan sebagai
  `duplicate: true` pada batch terkait dan push lanjut.

Contoh CLI (tanpa lewat HTTP API epicExport):

```powershell
# lihat payload dulu
node app.js --db=GTL_GADING_SERPONG --start=2026-09-15 --end=2026-09-15 --dry-run

# kirim ke staging
node app.js --db=GTL_GADING_SERPONG --start=2026-09-15 --end=2026-09-15
```

Mode tanya (ditanya database + tanggal, lalu otomatis push):

```powershell
node app.js
# atau
npm run push:ask        # = node app.js --ask
```

Semua opsi (`--dry-run`, `--outlet=`, `--auto-commit`, `--override`) bisa
dipakai langsung, mis. `node app.js --dry-run`. Script lama
`scripts/push-check.js` dan `scripts/push-check-interactive.js` masih ada dan
sintaksnya sama persis, tetapi tidak perlu dipakai lagi.

Response (ringkas):

```json
{
  "success": true,
  "database": "GTL_GADING_SERPONG",
  "outletCode": "GTL_GADING_SERPONG",
  "filter": { "startDate": "2026-09-15", "endDate": "2026-09-15" },
  "endpoint": "https://mitralink.com/api/v1/pos/checks",
  "sourceRowCount": 17,
  "rowCount": 17,
  "skippedCount": 0,
  "batchSize": 200,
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
  ],
  "durationMs": 177
}
```

Test offline (tanpa SQL Server & tanpa server membership):

```powershell
node scripts/test-push-check.js
```

## Push member ke `members` (tanpa staging)

Selain data check, epicExport bisa memindahkan master member EpicPOS (tabel SQL
Server `Member`) ke tabel `members` di server membership.

```
POST {MEMBERSHIP_BASE_URL}/api/admin/sync/epicPos/members
```

- **Tanpa staging / tanpa commit admin**: baris baru langsung `INSERT`, member
  dengan `id` yang sudah ada dilewati (tidak di-update).
- Header `x-api-key` (`MEMBERSHIP_SYNC_API_KEY`) + `x-source: EpixPOS`.
- Maksimal **500 baris** per request; CLI memecah otomatis
  (`SYNC_MEMBER_BATCH_SIZE`, default 200).
- Retry hanya untuk timeout / jaringan / HTTP 5xx / 429; `401`/`422` langsung
  dilaporkan. Kalau server belum punya route-nya, muncul pesan
  “Endpoint … belum tersedia”.

CLI:

```powershell
# lihat rencana + 3 contoh baris, tanpa request HTTP
node member.js --db=GTL_GADING_SERPONG --dry-run

# kirim seluruh member database (1.849 baris -> 10 batch @200)
node member.js --db=GTL_GADING_SERPONG
npm run push:member -- --db=GTL_GADING_SERPONG --batch-size=100

# tanpa --db: ditanya nama database (ketik q untuk batal)
node member.js
```

| Opsi | Keterangan |
| --- | --- |
| `--db=<nama>` | Database SQL Server; wajib saat non-interaktif |
| `--batch-size=<n>` | Baris per request (1–500, default `SYNC_MEMBER_BATCH_SIZE`) |
| `--dry-run` | Hanya menyiapkan payload + sample |

Payload per baris: `id` (wajib, `Member_ID`), `phone` (`MobileNo`), `email`,
`birthdate` (`YYYY-MM-DD` dari `DOB`), `name` (`FirstName + LastName + Name_CN`).

epicExport merapikan dulu sebelum kirim: semua teks di-trim, spasi ganda jadi
satu, `name` diubah ke Title Case (`AGNES  CHOU` → `Agnes Chou`), dan nilai
placeholder `0` (`' 0 '`) dikirim sebagai string kosong — server lalu mengisi
`phone`/`email`/`name` dengan `id`.

Aturan server:

- `phone`/`email` kosong diisi `id` (kolomnya UNIQUE NOT NULL); bentrok dengan
  member lain dilaporkan `conflicted`, bukan error.
- `birthdate` kosong/tidak valid → `1990-01-01`.
- `password_hash` = bcrypt acak (member tidak bisa login sampai reset password).

Response (ringkas):

```json
{
  "success": true,
  "message": "Members synced — 2 inserted, 3 existing, 3 skipped (conflict/invalid/duplicate).",
  "data": {
    "database": "GTL_GADING_SERPONG",
    "received": 8,
    "candidates": 6,
    "inserted": 2,
    "existing": 3,
    "conflicted": 1,
    "invalid": 1,
    "duplicate": 1,
    "skipped": 6,
    "skippedDetails": [{ "rowNo": 4, "id": null, "reason": "id wajib diisi" }],
    "durationMs": 355
  }
}
```

Kontrak lengkap: `server/AI-agent/epicpos-member-sync.md`.

Test offline push member (tanpa SQL Server & tanpa server membership):

```powershell
node scripts/test-push-member.js
```

## Response error

Semua error memakai format:

```json
{
  "success": false,
  "message": "..."
}
```

| Status | Kapan |
| --- | --- |
| `400` | `startDate`/`endDate` kosong, format bukan `YYYY-MM-DD`, tanggal tidak valid, atau `startDate > endDate`; nama database di path tidak valid |
| `401` | `MEMBERSHIP_SYNC_API_KEY` ditolak server membership (`x-api-key` salah) |
| `404` | Route tidak ada, tabel `OP_MonthlyCheck` tidak ada di database tersebut, atau tidak ada baris check yang bisa dikirim |
| `422` | Server membership menolak batch (mis. `outletCode` tidak valid, payload > 500 baris) |
| `500` | Error SQL / `MEMBERSHIP_SYNC_API_KEY` belum diset / server tak terduga |
| `502` / `504` | Server membership tidak dapat dihubungi atau timeout setelah retry |

Untuk `POST /api/admin/sync/epicPos/members` (push member): `404` juga dipakai
kalau tabel `Member` tidak ada atau tidak ada member yang bisa dikirim, dan `422`
kalau `rows` kosong / lebih dari 500 baris / bukan array.

