/**
 * Offline test for the EpixPOS push service — tidak butuh SQL Server.
 *
 * `opMonthlyCheckService.listForSync` di-stub, lalu `pushChecks` dijalankan
 * terhadap endpoint tiruan POST /api/v1/pos/checks untuk memverifikasi:
 *   - format bill/checkUid ber-prefix outlet
 *   - pemecahan payload per batch
 *   - retry saat 5xx, mapping 409 ke batch duplicate
 *   - validasi API key
 *
 * Usage: node scripts/test-push-check.js
 */
// Lihat epicExport/BUILD-EXE.md: .env dibaca dari process.cwd() lewat src/config/loadEnv.js.
require("../src/config/loadEnv");

const express = require("express");
const syncConfig = require("../src/config/sync");
const opMonthlyCheckService = require("../src/services/opMonthlyCheck.service");
const { pushChecks, buildBill, buildCheckUid } = require("../src/services/membershipSync.service");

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
