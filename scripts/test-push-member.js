/**
 * Offline test for the EpixPOS member push service — tidak butuh SQL Server.
 *
 * `pushMembers({ rows })` dipanggil dengan data tiruan terhadap endpoint
 * POST /api/admin/sync/epicPos/members tiruan untuk memverifikasi:
 *   - normalisasi id/phone/email/birthdate/name (trim, placeholder '0',
 *     name Title Case)
 *   - pemecahan payload per batch (maks 500 baris)
 *   - header x-api-key + x-source
 *   - agregasi inserted/existing dari beberapa batch
 *   - retry saat 5xx, error jelas saat endpoint belum ada
 *   - dryRun tidak mengirim HTTP, validasi API key
 *
 * Usage: node scripts/test-push-member.js
 */
// Lihat epicExport/BUILD-EXE.md: .env dibaca dari process.cwd() lewat src/config/loadEnv.js.
require("../src/config/loadEnv");

const express = require("express");
const syncConfig = require("../src/config/sync");
const {
  pushMembers,
  normaliseMemberRow,
  normaliseBirthdate,
  MAX_ROWS_PER_REQUEST
} = require("../src/services/memberSync.service");

let passed = 0;

const assert = (condition, message) => {
  if (!condition) {
    throw new Error(`FAILED: ${message}`);
  }

  passed += 1;
  console.log(`ok ${passed} - ${message}`);
};

const makeRow = (index) => ({
  id: `TESTSYNC${String(index).padStart(4, "0")}`,
  phone: index % 3 === 0 ? "" : `08120000${String(index).padStart(3, "0")}`,
  email: index % 2 === 0 ? "" : `member${index}@example.com`,
  birthdate: index % 4 === 0 ? "" : "1990-05-06",
  name: ` Member ${index} `
});

const startFakeMembership = async () => {
  const state = { requests: [], failNext: 0 };

  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.post(syncConfig.memberPath, (req, res) => {
    if (req.headers["x-api-key"] !== "test-key") {
      return res.status(401).json({ success: false, message: "Invalid API key" });
    }

    if (state.failNext > 0) {
      state.failNext -= 1;
      return res.status(503).json({ success: false, message: "temporary outage" });
    }

    state.requests.push({ headers: req.headers, body: req.body });

    const rows = req.body.rows || [];
    const inserted = Math.max(0, rows.length - 1);

    return res.status(201).json({
      success: true,
      message: "synced",
      data: {
        received: rows.length,
        inserted,
        existing: rows.length - inserted,
        conflicted: 0,
        invalid: 0,
        duplicate: 0,
        skipped: rows.length - inserted,
        skippedDetails: []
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
  syncConfig.memberPath = "/api/admin/sync/epicPos/members";
  syncConfig.memberBatchSize = 2;
  syncConfig.timeoutMs = 5000;
  syncConfig.retryCount = 3;
  syncConfig.retryDelayMs = 1;

  try {
    const normalised = normaliseMemberRow({
      id: "  0001  ",
      phone: "",
      email: "  a@b.com ",
      birthdate: "1985-11-22",
      name: "  AGNES CHOU  "
    });

    assert(
      normalised.id === "0001" &&
        normalised.phone === "" &&
        normalised.email === "a@b.com" &&
        normalised.birthdate === "1985-11-22" &&
        normalised.name === "Agnes Chou",
      "normaliseMemberRow trims the POS fields, keeps empty phone and title-cases the name"
    );
    assert(
      normaliseMemberRow({ id: "0002", name: "  aLiCe   wonG  " }).name === "Alice Wong" &&
        normaliseMemberRow({ id: "0003", name: "Agnes Chou" }).name === "Agnes Chou",
      "normaliseMemberRow title-cases the name, collapses extra spaces and is idempotent"
    );

    const placeholders = normaliseMemberRow({
      id: " 0004 ",
      phone: " 0 ",
      email: "0",
      birthdate: "",
      name: " 0 "
    });

    assert(
      placeholders.id === "0004" &&
        placeholders.phone === "" &&
        placeholders.email === "" &&
        placeholders.name === "" &&
        placeholders.birthdate === null,
      "normaliseMemberRow sends the ' 0 ' placeholder as empty text (id stays as is)"
    );
    assert(
      normaliseBirthdate("0001-01-01") === "0001-01-01" &&
        normaliseBirthdate("") === null &&
        normaliseBirthdate("not-a-date") === null,
      "normaliseBirthdate passes real dates and nulls unusable DOB"
    );

    const fiveRows = Array.from({ length: 5 }, (_, index) => makeRow(index));

    const dryRun = await pushMembers({ database: "TESTDB", rows: fiveRows, dryRun: true });

    assert(
      dryRun.dryRun === true &&
        dryRun.rowCount === 5 &&
        dryRun.batchCount === 3 &&
        dryRun.sample.length === 2,
      "dryRun splits 5 rows into 3 batches of 2 and returns a sample"
    );
    assert(fake.state.requests.length === 0, "dryRun does not call the membership endpoint");

    const pushed = await pushMembers({ database: "TESTDB", rows: fiveRows });

    assert(
      pushed.batches.length === 3 &&
        pushed.batches[0].received === 2 &&
        pushed.batches[2].received === 1,
      "pushMembers chunks 5 rows into 2 + 2 + 1"
    );
    assert(
      pushed.totals.inserted === 2 &&
        pushed.totals.existing === 3 &&
        pushed.totals.skipped === 3,
      "totals aggregate inserted/existing across batches"
    );

    const firstRequest = fake.state.requests[0];

    assert(
      fake.state.requests.length === 3 &&
        firstRequest.headers["x-api-key"] === "test-key" &&
        firstRequest.headers["x-source"] === "EpixPOS",
      "each batch carries the x-api-key and x-source headers"
    );
    assert(
      firstRequest.body.source === "EpixPOS" &&
        firstRequest.body.database === "TESTDB" &&
        firstRequest.body.actor === "epicExport:TESTDB",
      "payload identifies the source, database and actor"
    );
    assert(
      firstRequest.body.rows[0].id === "TESTSYNC0000" &&
        firstRequest.body.rows[0].name === "Member 0" &&
        firstRequest.body.rows[0].phone === "" &&
        firstRequest.body.rows[0].birthdate === null,
      "rows are trimmed and unusable DOB is sent as null"
    );

    const beforeRetry = fake.state.requests.length;
    fake.state.failNext = 1;

    const retried = await pushMembers({
      database: "TESTDB",
      rows: [makeRow(9)],
      batchSize: 10
    });

    assert(
      retried.batches.length === 1 &&
        retried.batches[0].received === 1 &&
        fake.state.requests.length === beforeRetry + 1,
      "a 503 response is retried and the batch still lands"
    );

    const manyRows = Array.from({ length: MAX_ROWS_PER_REQUEST + 1 }, (_, index) =>
      makeRow(index)
    );
    const clamped = await pushMembers({
      database: "TESTDB",
      rows: manyRows,
      batchSize: 9999
    });

    assert(
      clamped.batchSize === MAX_ROWS_PER_REQUEST && clamped.batchCount === 2,
      "batch size is clamped to the server limit of 500 rows"
    );

    const originalPath = syncConfig.memberPath;
    syncConfig.memberPath = "/api/admin/sync/epicPos/unknown";
    let missingEndpoint = null;

    try {
      await pushMembers({ database: "TESTDB", rows: [makeRow(1)], batchSize: 10 });
    } catch (error) {
      missingEndpoint = error;
    }

    syncConfig.memberPath = originalPath;

    assert(
      missingEndpoint &&
        missingEndpoint.statusCode === 404 &&
        /belum tersedia/.test(missingEndpoint.message),
      "an unknown endpoint produces a clear 404 instead of a generic error"
    );

    let emptyRows = null;

    try {
      await pushMembers({ database: "TESTDB", rows: [] });
    } catch (error) {
      emptyRows = error;
    }

    assert(
      emptyRows && emptyRows.statusCode === 404,
      "an empty Member result fails with 404 before sending HTTP"
    );

    syncConfig.apiKey = "";
    let missingKey = null;

    try {
      await pushMembers({ database: "TESTDB", rows: [makeRow(1)] });
    } catch (error) {
      missingKey = error;
    }

    syncConfig.apiKey = "test-key";

    assert(
      missingKey && missingKey.statusCode === 500,
      "push without MEMBERSHIP_SYNC_API_KEY fails fast"
    );
  } finally {
    fake.server.close();
  }

  console.log(`\n${passed} assertions passed`);
};

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("\npush-member test failed:", error.message);
    process.exit(1);
  });
