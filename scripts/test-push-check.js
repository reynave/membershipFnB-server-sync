/**
 * Offline test for the EpixPOS push service — tidak butuh SQL Server.
 *
 * `opMonthlyCheckService.listForSync` di-stub, lalu `pushChecks` dijalankan
 * terhadap endpoint tiruan POST /api/v1/pos/checks untuk memverifikasi:
 *   - format bill/checkUid ber-prefix outlet
 *   - pemecahan payload per batch
 *   - retry saat 5xx, mapping 409 ke batch duplicate
 *   - validasi API key
 *   - push PER TANGGAL (pushChecksPerDay): satu hari satu request + jeda antar tanggal
 *
 * Usage: node scripts/test-push-check.js
 */
// Lihat epicExport/BUILD-EXE.md: .env dibaca dari process.cwd() lewat src/config/loadEnv.js.
require("../src/config/loadEnv");

const express = require("express");
const syncConfig = require("../src/config/sync");
const opMonthlyCheckService = require("../src/services/opMonthlyCheck.service");
const {
  pushChecks,
  pushChecksPerDay,
  listDates,
  buildBill,
  buildCheckUid
} = require("../src/services/membershipSync.service");

let passed = 0;

const assert = (condition, message) => {
  if (!condition) {
    throw new Error(`FAILED: ${message}`);
  }

  passed += 1;
  console.log(`ok ${passed} - ${message}`);
};

const CHECK_DATE = "2026-09-15";

const makeRow = (index) => ({
  checkId: String(1000 + index),
  checkDate: CHECK_DATE,
  billDate: `${CHECK_DATE} 10:00:${String(index % 60).padStart(2, "0")}`,
  totalAmount: 10000 + index,
  memberId: index % 2 === 1 ? "00002024000000001498" : ""
});

const stubSource = (rows) => {
  opMonthlyCheckService.listForSync = async ({ startDate, endDate }) => ({
    database: "TESTDB",
    table: "OP_MonthlyCheck",
    filter: { startDate, endDate },
    rowCount: rows.length,
    rows
  });
};

// Stub per tanggal untuk menguji pushChecksPerDay:
//   angka >= 0 = jumlah baris pada tanggal itu
//   -1         = error database (tidak fatal, tanggal lain lanjut)
//   -2         = koneksi database putus (fatal, loop berhenti)
const stubSourceByDate = (rowCounts) => {
  opMonthlyCheckService.listForSync = async ({ startDate, endDate }) => {
    const spec = rowCounts[startDate] === undefined ? 0 : rowCounts[startDate];

    if (spec === -1) {
      throw new Error(`Tabel OP_MonthlyCheck tidak ditemukan di database TESTDB (${startDate}).`);
    }

    if (spec === -2) {
      throw new Error(`Gagal koneksi ke database "TESTDB": Login failed for user 'sa'.`);
    }

    const rows = Array.from({ length: spec }, (_, index) => ({
      ...makeRow(index),
      checkDate: startDate,
      billDate: `${startDate} 10:00:00`
    }));

    return {
      database: "TESTDB",
      table: "OP_MonthlyCheck",
      filter: { startDate, endDate },
      rowCount: rows.length,
      rows
    };
  };
};

const startFakeMembership = async () => {
  const state = { requests: [], failNext: 0, duplicateNext: false };

  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.post("/api/v1/pos/checks", (req, res) => {
    if (req.headers["x-api-key"] !== "test-key") {
      return res.status(401).json({ success: false, message: "Invalid API key" });
    }

    if (state.failNext > 0) {
      state.failNext -= 1;
      return res.status(503).json({ success: false, message: "temporary outage" });
    }

    if (state.duplicateNext) {
      state.duplicateNext = false;
      return res.status(409).json({
        success: false,
        message: "Batch #42 (STAGED) berisi data yang sama sudah pernah dikirim.",
        errors: { existingBatchId: 42, status: "STAGED" }
      });
    }

    state.requests.push(req.body);
    const rows = req.body.rows || [];

    return res.status(201).json({
      success: true,
      message: "staged",
      data: {
        batchId: state.requests.length,
        status: "STAGED",
        rowCount: rows.length,
        okCount: rows.length,
        warningCount: 0,
        errorCount: 0,
        canCommit: true
      }
    });
  });

  const server = await new Promise((resolve) => {
    const instance = app.listen(0, () => resolve(instance));
  });

  return { server, state, baseUrl: `http://127.0.0.1:${server.address().port}` };
};

const main = async () => {
  const fake = await startFakeMembership();

  syncConfig.baseUrl = fake.baseUrl;
  syncConfig.apiKey = "test-key";
  syncConfig.batchSize = 200;
  syncConfig.timeoutMs = 5000;
  syncConfig.retryCount = 3;
  syncConfig.retryDelayMs = 1;

  try {
    assert(
      buildBill("GTL_GADING_SERPONG", "2026-09-15", "10018") ===
        "GTL_GADING_SERPONG.20260915.10018",
      "buildBill prefixes the outlet code and compacts the date"
    );
    assert(
      buildBill("OUTLET", "2026-9-15", "10018") === null &&
        buildBill("", "2026-09-15", "10018") === null,
      "buildBill rejects an invalid date or an empty outlet"
    );
    assert(
      buildCheckUid("OUTLET", "2026-09-15", "10018") === "OUTLET:20260915:10018",
      "buildCheckUid follows outlet:yyyymmdd:checkId"
    );

    stubSource(Array.from({ length: 250 }, (_, index) => makeRow(index)));

    const dryRun = await pushChecks({
      database: "TESTDB",
      startDate: CHECK_DATE,
      endDate: CHECK_DATE,
      dryRun: true
    });

    assert(
      dryRun.dryRun === true && dryRun.rowCount === 250 && dryRun.batchCount === 2,
      "dryRun splits 250 rows into 2 batches without HTTP calls"
    );
    assert(
      dryRun.sample[0].bill === "TESTDB.20260915.1000" &&
        dryRun.sample[0].checkUid === "TESTDB:20260915:1000",
      "dryRun sample exposes the outlet-prefixed bill"
    );
    assert(fake.state.requests.length === 0, "dryRun does not call the membership endpoint");

    const pushed = await pushChecks({
      database: "TESTDB",
      startDate: CHECK_DATE,
      endDate: CHECK_DATE
    });

    assert(
      pushed.batches.length === 2 &&
        pushed.batches[0].rowCount === 200 &&
        pushed.batches[1].rowCount === 50,
      "pushChecks chunks 250 rows into 200 + 50"
    );
    assert(
      fake.state.requests.length === 2 &&
        fake.state.requests[0].outletCode === "TESTDB" &&
        fake.state.requests[0].window.startDate === CHECK_DATE,
      "payload carries outletCode and the requested window"
    );
    assert(
      fake.state.requests[1].rows[1].billDate === `${CHECK_DATE} 10:00:21` &&
        fake.state.requests[1].rows[1].memberId === "00002024000000001498",
      "billDate is sent as a POS-local string and memberId is passed through"
    );

    stubSource([makeRow(0), makeRow(1), makeRow(2)]);
    const beforeRetry = fake.state.requests.length;
    fake.state.failNext = 1;

    const retried = await pushChecks({
      database: "TESTDB",
      startDate: CHECK_DATE,
      endDate: CHECK_DATE,
      batchSize: 10
    });

    assert(
      retried.batches.length === 1 &&
        retried.batches[0].status === "STAGED" &&
        fake.state.requests.length === beforeRetry + 1,
      "a 503 response is retried and the batch still lands"
    );

    fake.state.duplicateNext = true;
    const duplicated = await pushChecks({
      database: "TESTDB",
      startDate: CHECK_DATE,
      endDate: CHECK_DATE,
      batchSize: 10
    });

    assert(
      duplicated.batches[0].duplicate === true && duplicated.batches[0].batchId === 42,
      "a 409 duplicate reply is reported without failing the whole push"
    );

    assert(
      listDates("2026-10-01", "2026-10-03").join(",") === "2026-10-01,2026-10-02,2026-10-03",
      "listDates expands an inclusive date range"
    );
    assert(listDates("2026-10-03", "2026-10-01").length === 0, "listDates rejects a reversed range");

    // --- push per tanggal: 3 tanggal, tanggal tengah tidak ada transaksi ---
    stubSourceByDate({ "2026-10-01": 2, "2026-10-02": 0, "2026-10-03": 3 });
    const beforePerDay = fake.state.requests.length;
    const progress = [];

    const perDay = await pushChecksPerDay({
      database: "TESTDB",
      startDate: "2026-10-01",
      endDate: "2026-10-03",
      batchSize: 10,
      delayMs: 150,
      onDay: (day, index, total) => progress.push(`${index + 1}/${total} ${day.date}`)
    });

    assert(
      perDay.perDay === true && perDay.dayCount === 3 && perDay.sentDays === 2 && perDay.emptyDays === 1,
      "pushChecksPerDay sends one day at a time and skips the empty day"
    );
    assert(
      perDay.rowCount === 5 && perDay.batchCount === 2 && perDay.failedDays === 0 && perDay.delayMs === 150,
      "per-day summary totals rows/batches across dates and keeps the delay"
    );
    assert(
      fake.state.requests.length === beforePerDay + 2 &&
        fake.state.requests[beforePerDay].window.startDate === "2026-10-01" &&
        fake.state.requests[beforePerDay].window.endDate === "2026-10-01" &&
        fake.state.requests[beforePerDay + 1].window.startDate === "2026-10-03" &&
        fake.state.requests[beforePerDay + 1].window.endDate === "2026-10-03",
      "each date is sent as its own single-day window"
    );
    assert(
      progress.join(" | ") === "1/3 2026-10-01 | 2/3 2026-10-02 | 3/3 2026-10-03",
      "onDay reports progress for every date in order"
    );
    assert(perDay.durationMs >= 280, "per-day push waits delayMs between dates");

    // --- dry run per tanggal: tanpa HTTP dan tanpa jeda ---
    stubSourceByDate({ "2026-10-01": 2, "2026-10-02": 1 });
    const beforePerDayDry = fake.state.requests.length;
    const perDayDry = await pushChecksPerDay({
      database: "TESTDB",
      startDate: "2026-10-01",
      endDate: "2026-10-02",
      dryRun: true,
      delayMs: 500
    });

    assert(
      perDayDry.dryRun === true &&
        perDayDry.dayCount === 2 &&
        perDayDry.rowCount === 3 &&
        perDayDry.delayMs === 0,
      "dryRun per tanggal does not wait between dates"
    );
    assert(
      fake.state.requests.length === beforePerDayDry,
      "dryRun per tanggal does not call the membership endpoint"
    );

    // --- satu tanggal gagal (bukan koneksi): tanggal lain tetap dikirim ---
    stubSourceByDate({ "2026-10-01": 2, "2026-10-02": -1, "2026-10-03": 1 });

    const partial = await pushChecksPerDay({
      database: "TESTDB",
      startDate: "2026-10-01",
      endDate: "2026-10-03",
      delayMs: 0
    });

    assert(
      partial.failedDays === 1 && partial.sentDays === 2 && partial.rowCount === 3,
      "a failed date does not stop the remaining dates"
    );
    assert(
      partial.days.find((day) => day.date === "2026-10-02").ok === false,
      "the failed date is reported in the summary"
    );

    // --- tidak ada data sama sekali -> 404 (dipakai autoSync untuk "dilewati") ---
    stubSourceByDate({});
    let emptyRangeError = null;

    try {
      await pushChecksPerDay({
        database: "TESTDB",
        startDate: "2026-10-01",
        endDate: "2026-10-03",
        delayMs: 0
      });
    } catch (error) {
      emptyRangeError = error;
    }

    assert(
      emptyRangeError && emptyRangeError.statusCode === 404,
      "per-day push with no rows at all reports 404"
    );

    // --- koneksi database putus -> loop berhenti lebih awal ---
    stubSourceByDate({ "2026-10-01": -2, "2026-10-02": 1, "2026-10-03": 1 });
    let fatalPerDayError = null;

    try {
      await pushChecksPerDay({
        database: "TESTDB",
        startDate: "2026-10-01",
        endDate: "2026-10-03",
        delayMs: 0
      });
    } catch (error) {
      fatalPerDayError = error;
    }

    assert(
      fatalPerDayError && /Sync dihentikan pada tanggal 2026-10-01/.test(fatalPerDayError.message),
      "a connection error stops the per-day loop early"
    );
    assert(
      fatalPerDayError.summary.stoppedEarly === true &&
        fatalPerDayError.summary.notProcessedDates.length === 2,
      "the aborted summary lists the dates that were not processed"
    );

    syncConfig.apiKey = "";
    let missingKeyError = null;

    try {
      await pushChecks({ database: "TESTDB", startDate: CHECK_DATE, endDate: CHECK_DATE });
    } catch (error) {
      missingKeyError = error;
    }

    assert(
      missingKeyError && missingKeyError.statusCode === 500,
      "push without MEMBERSHIP_SYNC_API_KEY fails fast"
    );
    syncConfig.apiKey = "test-key";
  } finally {
    fake.server.close();
  }

  console.log(`\n${passed} assertions passed`);
};

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("\npush-check test failed:", error.message);
    process.exit(1);
  });
