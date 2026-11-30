// Push check EpixPOS (OP_MonthlyCheck) ke server membership mitralink.com.
// Data masuk ke tabel staging; commit ke `transaction` dilakukan admin.
const syncConfig = require("../config/sync");
const opMonthlyCheckService = require("./opMonthlyCheck.service");
const { createHttpError } = require("../helpers/httpError");

const CHECK_DATE_FORMAT = /^\d{4}-\d{2}-\d{2}$/;
const BILL_MAX_LENGTH = 50;
const SYNC_TYPE = "EpixPOS";
const NOTE = "EpixPOS 3rd party";

const compactDate = (checkDate) => String(checkDate || "").replace(/-/g, "").slice(0, 8);

// bill = OUTLET.YYYYMMDD.CHECKID -> unik antar outlet pada transaction.bill.
const buildBill = (outletCode, checkDate, checkId) => {
  const outlet = String(outletCode || "").trim();
  const date = String(checkDate || "").trim();
  const id = String(checkId || "").trim();

  if (!outlet || !id || !CHECK_DATE_FORMAT.test(date)) {
    return null;
  }

  return `${outlet}.${compactDate(date)}.${id}`;
};

const buildCheckUid = (outletCode, checkDate, checkId) =>
  `${String(outletCode || "").trim()}:${compactDate(checkDate)}:${String(checkId || "").trim()}`.slice(
    0,
    50
  );

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const requestJson = async (url, options) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), syncConfig.timeoutMs);

  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const text = await response.text();

    let body = null;

    if (text) {
      try {
        body = JSON.parse(text);
      } catch (error) {
        body = null;
      }
    }

    return { status: response.status, body, text };
  } catch (error) {
    if (error.name === "AbortError") {
      throw createHttpError(
        `Timeout ${syncConfig.timeoutMs}ms saat menghubungi ${syncConfig.baseUrl}.`,
        504
      );
    }

    throw createHttpError(`Gagal menghubungi ${syncConfig.baseUrl}: ${error.message}`, 502);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * POST satu batch ke /api/v1/pos/checks.
 * Retry hanya untuk gangguan jaringan, timeout, HTTP 5xx dan 429.
 */
const postBatch = async (payload) => {
  const url = `${syncConfig.baseUrl}${syncConfig.checkPath}`;
  let lastError = null;

  for (let attempt = 1; attempt <= syncConfig.retryCount; attempt += 1) {
    try {
      const { status, body, text } = await requestJson(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": syncConfig.apiKey,
          "x-source": SYNC_TYPE
        },
        body: JSON.stringify(payload)
      });

      if (status >= 200 && status < 300) {
        return body && body.data ? body.data : body;
      }

      const message = (body && body.message) || (text ? text.slice(0, 200) : `HTTP ${status}`);

      if (status >= 500 || status === 429) {
        lastError = createHttpError(
          `Server membership bermasalah (${status}): ${message}`,
          502
        );
      } else {
        const error = createHttpError(
          `Server membership menolak batch (${status}): ${message}`,
          status
        );
        error.responseBody = body;
        throw error;
      }
    } catch (error) {
      if (error.statusCode && error.statusCode < 500) {
        throw error;
      }

      lastError = error;
    }

    if (attempt < syncConfig.retryCount) {
      // eslint-disable-next-line no-await-in-loop
      await sleep(syncConfig.retryDelayMs * attempt);
    }
  }

  throw lastError || createHttpError("Gagal mengirim batch ke server membership.", 502);
};

const toIntAmount = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : 0;
};

/**
 * Baca OP_MonthlyCheck lalu push ke server membership dalam beberapa batch
 * (default 200 baris per request, di bawah limit body 1MB server).
 *
 * dryRun: hanya menyiapkan payload + sample, tidak ada request HTTP.
 */
const pushChecks = async ({
  database,
  startDate,
  endDate,
  outletCode,
  dryRun,
  autoCommit,
  override,
  batchSize
} = {}) => {
  const outlet = String(outletCode || syncConfig.outletCode || database || "").trim();

  if (!outlet) {
    throw createHttpError("outletCode wajib diisi (query ?outlet=... atau SYNC_OUTLET_CODE di .env).");
  }

  if (!dryRun && !syncConfig.apiKey) {
    throw createHttpError("MEMBERSHIP_SYNC_API_KEY belum diset di .env epicExport.", 500);
  }

  const source = await opMonthlyCheckService.listForSync({ database, startDate, endDate });

  const rows = [];
  const seen = new Set();
  const skipped = [];

  for (const row of source.rows) {
    const bill = buildBill(outlet, row.checkDate, row.checkId);

    if (!bill) {
      skipped.push({ checkId: row.checkId, reason: "checkId / tanggal check tidak lengkap" });
      continue;
    }

    if (bill.length > BILL_MAX_LENGTH) {
      skipped.push({
        checkId: row.checkId,
        reason: `bill ${bill.length} karakter (maks ${BILL_MAX_LENGTH})`
      });
      continue;
    }

    if (seen.has(bill)) {
      skipped.push({ checkId: row.checkId, bill, reason: "bill duplikat dalam satu payload" });
      continue;
    }

    seen.add(bill);

    rows.push({
      checkId: row.checkId,
      checkUid: buildCheckUid(outlet, row.checkDate, row.checkId),
      bill,
      memberId: row.memberId,
      totalAmount: toIntAmount(row.totalAmount),
      billDate: row.billDate || `${row.checkDate} 00:00:00`,
      note: NOTE,
      syncType: SYNC_TYPE
    });
  }

  const size = Math.max(1, Number.parseInt(batchSize, 10) || syncConfig.batchSize);
  const chunks = [];

  for (let index = 0; index < rows.length; index += size) {
    chunks.push(rows.slice(index, index + size));
  }

  const summary = {
    database: source.database,
    outletCode: outlet,
    filter: source.filter,
    endpoint: `${syncConfig.baseUrl}${syncConfig.checkPath}`,
    sourceRowCount: source.rowCount,
    rowCount: rows.length,
    skippedCount: skipped.length,
    skipped: skipped.slice(0, 20),
    batchSize: size,
    batchCount: chunks.length
  };

  if (dryRun) {
    return {
      ...summary,
      dryRun: true,
      sample: chunks.length > 0 ? chunks[0].slice(0, 3) : []
    };
  }

  if (rows.length === 0) {
    throw createHttpError(
      "Tidak ada baris check yang bisa dikirim pada rentang tanggal tersebut.",
      404
    );
  }

  const startedAt = Date.now();
  const batches = [];

  for (let index = 0; index < chunks.length; index += 1) {
    const payload = {
      source: SYNC_TYPE,
      outletCode: outlet,
      actor: `epicExport:${source.database}`,
      window: source.filter,
      rows: chunks[index],
      autoCommit: Boolean(autoCommit),
      override: Boolean(override)
    };

    try {
      // eslint-disable-next-line no-await-in-loop
      const data = await postBatch(payload);

      batches.push({
        batch: index + 1,
        batchId: data.batchId,
        status: data.status,
        rowCount: data.rowCount,
        okCount: data.okCount,
        warningCount: data.warningCount,
        errorCount: data.errorCount,
        canCommit: data.canCommit,
        commit: data.commit || null
      });
    } catch (error) {
      // Batch dengan bill identik sudah pernah dikirim (409): lanjut ke batch
      // berikutnya supaya push ulang tidak menggagalkan seluruh proses.
      if (error.statusCode === 409) {
        const details = error.responseBody && error.responseBody.errors;

        batches.push({
          batch: index + 1,
          duplicate: true,
          batchId: details ? details.existingBatchId : null,
          status: details && details.status ? details.status : "DUPLICATE",
          rowCount: chunks[index].length,
          message: error.message
        });

        continue;
      }

      throw error;
    }
  }

  return {
    ...summary,
    ok: true,
    batches,
    durationMs: Date.now() - startedAt
  };
};

module.exports = {
  pushChecks,
  buildBill,
  buildCheckUid
};
