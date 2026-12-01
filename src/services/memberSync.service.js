// Push member EpixPOS (SQL Server `Member`) langsung ke `members` (MySQL)
// lewat server membership. Tanpa staging: server hanya INSERT member yang
// belum ada (dicek per `id`), baris yang sudah ada dilewati.
const syncConfig = require("../config/sync");
const { getPool, normalizeDatabase } = require("../config/db");
const { createHttpError } = require("../helpers/httpError");

const SOURCE = "EpixPOS";
const MAX_ROWS_PER_REQUEST = 500;
const MEMBER_ID_MAX_LENGTH = 50;
const PHONE_MAX_LENGTH = 50;
const EMAIL_MAX_LENGTH = 190;
const NAME_MAX_LENGTH = 120;
const DETAIL_LIMIT = 20;

const clip = (value, maxLength) => {
  const text = String(value === null || value === undefined ? "" : value);

  return text.length > maxLength ? text.slice(0, maxLength) : text;
};

// Sebagian kolom teks di POS diisi `'0'` saat datanya tidak ada (bukan string
// kosong). Nilai `' 0 '` dianggap kosong supaya server memakai fallback-nya
// (`phone`/`email` diisi kode member, `name` diisi `id`).
const normaliseText = (value, maxLength) => {
  const text = String(value === null || value === undefined ? "" : value).trim();

  if (text === "0") {
    return "";
  }

  return maxLength ? clip(text, maxLength) : text;
};

// Nama di POS tersimpan huruf besar semua ("AGNES  CHOU") dan spasinya bisa
// dobel; dirapikan jadi Title Case per kata supaya enak dibaca di aplikasi
// membership ("Agnes Chou").
const toTitleCase = (value) => {
  const text = normaliseText(value).replace(/\s+/g, " ").trim();

  if (!text) {
    return "";
  }

  return text
    .split(" ")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
};

const normaliseName = (value) => clip(toTitleCase(value), NAME_MAX_LENGTH);

// Ambil satu field dari baris SQL Server tanpa melempar error kalau `row`
// bukan object / field-nya null.
const rawValue = (row, key) => {
  if (!row || typeof row !== "object") {
    return "";
  }

  const value = row[key];

  return value === undefined || value === null ? "" : value;
};

// `members.birthdate` NOT NULL; DOB kosong/tidak valid dikirim null supaya
// server memakai default kolom. DOB SQL Server bertipe datetime.
const normaliseBirthdate = (value) => {
  const text = String(value === null || value === undefined ? "" : value).trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);

  if (!match) {
    return null;
  }

  const dateOnly = `${match[1]}-${match[2]}-${match[3]}`;
  const probe = new Date(`${dateOnly}T00:00:00Z`);

  if (Number.isNaN(probe.getTime()) || probe.toISOString().slice(0, 10) !== dateOnly) {
    return null;
  }

  return dateOnly;
};

/**
 * Mapping satu baris `Member` -> payload endpoint member sync.
 *
 * Semua teks di-trim dan placeholder `'0'` dikirim sebagai string kosong.
 * `name` dirapikan jadi Title Case ("AGNES  CHOU" -> "Agnes Chou").
 * `phone`/`email` dibiarkan kosong; server yang mengisi fallback kode member
 * dan mendeteksi bentrok unique.
 */
const normaliseMemberRow = (row) => ({
  id: clip(String(rawValue(row, "id")).trim(), MEMBER_ID_MAX_LENGTH),
  phone: normaliseText(rawValue(row, "phone"), PHONE_MAX_LENGTH),
  email: normaliseText(rawValue(row, "email"), EMAIL_MAX_LENGTH),
  birthdate: normaliseBirthdate(rawValue(row, "birthdate")),
  name: normaliseName(rawValue(row, "name"))
});

const handleQueryError = (error, dbName) => {
  if (/Invalid object name/i.test(error.message)) {
    throw createHttpError(`Tabel Member tidak ditemukan di database "${dbName}".`, 404);
  }

  throw error;
};

/**
 * Baca seluruh member EpicPOS. `DOB` diformat di SQL Server (style 23) supaya
 * tidak bergeser karena konversi timezone saat serialisasi JSON.
 *
 * Baris dirapikan dengan helper yang sama seperti payload push (trim,
 * placeholder `'0'` -> kosong, `name` Title Case) supaya hasil `--dry-run`
 * sama dengan data yang benar-benar dikirim.
 */
const listMembers = async ({ database } = {}) => {
  const dbName = normalizeDatabase(database);
  const pool = await getPool(dbName);

  try {
    const result = await pool.request().query(`
      SELECT
        LTRIM(RTRIM(CONVERT(VARCHAR(50), Member_ID))) as 'id',
        LTRIM(RTRIM(ISNULL(MobileNo, ''))) as 'phone',
        LTRIM(RTRIM(ISNULL(Email, ''))) as 'email',
        CONVERT(VARCHAR(10), DOB, 23) as 'birthdate',
        LTRIM(RTRIM(
          ISNULL(FirstName, '') + ISNULL(LastName, '') + ISNULL(Name_CN, '')
        )) as 'name'
      FROM Member
      ORDER BY Member_ID ASC;
    `);

    const rows = (result.recordset || []).map((row) => ({
      id: clip(String(rawValue(row, "id")).trim(), MEMBER_ID_MAX_LENGTH),
      phone: normaliseText(rawValue(row, "phone"), PHONE_MAX_LENGTH),
      email: normaliseText(rawValue(row, "email"), EMAIL_MAX_LENGTH),
      birthdate: rawValue(row, "birthdate")
        ? String(rawValue(row, "birthdate")).slice(0, 10)
        : null,
      name: normaliseName(rawValue(row, "name"))
    }));

    return {
      database: dbName,
      table: "Member",
      rowCount: rows.length,
      rows
    };
  } catch (error) {
    return handleQueryError(error, dbName);
  }
};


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
 * POST satu batch ke /api/admin/sync/epicPos/members.
 * Retry hanya untuk gangguan jaringan, timeout, HTTP 5xx dan 429.
 */
const postBatch = async (payload) => {
  const url = `${syncConfig.baseUrl}${syncConfig.memberPath}`;
  let lastError = null;

  for (let attempt = 1; attempt <= syncConfig.retryCount; attempt += 1) {
    try {
      const { status, body, text } = await requestJson(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": syncConfig.apiKey,
          "x-source": SOURCE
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
        if (status === 404) {
          throw createHttpError(
            `Endpoint ${syncConfig.memberPath} belum tersedia di ${syncConfig.baseUrl} ` +
              "(update server membership dulu).",
            404
          );
        }

        const error = createHttpError(
          `Server membership menolak batch member (${status}): ${message}`,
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

  throw lastError || createHttpError("Gagal mengirim batch member ke server membership.", 502);
};

const toPayloadRow = (row) => ({
  id: row.id,
  phone: row.phone,
  email: row.email,
  birthdate: row.birthdate,
  name: row.name
});

const emptyTotals = () => ({
  inserted: 0,
  existing: 0,
  conflicted: 0,
  invalid: 0,
  duplicate: 0,
  skipped: 0
});

const addTotals = (totals, data) => {
  for (const key of Object.keys(totals)) {
    totals[key] += Number(data && data[key] ? data[key] : 0);
  }
};

/**
 * Baca `Member` lalu push ke server membership dalam beberapa batch
 * (default 200 baris per request, maksimal 500 = limit server).
 *
 * `rows` opsional (dipakai test offline) untuk melewati query SQL Server.
 * dryRun: hanya menyiapkan payload + sample, tidak ada request HTTP.
 */
const pushMembers = async ({ database, rows, batchSize, dryRun } = {}) => {
  const dbName = normalizeDatabase(database);

  if (!dryRun && !syncConfig.apiKey) {
    throw createHttpError("MEMBERSHIP_SYNC_API_KEY belum diset di .env epicExport.", 500);
  }

  const source = Array.isArray(rows)
    ? { database: dbName, table: "Member", rowCount: rows.length, rows }
    : await listMembers({ database: dbName });

  const payloadRows = source.rows.map(normaliseMemberRow).map(toPayloadRow);
  const requestedSize = Number.parseInt(batchSize, 10) || syncConfig.memberBatchSize;
  const size = Math.min(MAX_ROWS_PER_REQUEST, Math.max(1, requestedSize));
  const chunks = [];

  for (let index = 0; index < payloadRows.length; index += size) {
    chunks.push(payloadRows.slice(index, index + size));
  }

  const summary = {
    database: source.database,
    sourceRowCount: source.rowCount,
    rowCount: payloadRows.length,
    endpoint: `${syncConfig.baseUrl}${syncConfig.memberPath}`,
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

  if (payloadRows.length === 0) {
    throw createHttpError(`Tidak ada member di database "${source.database}".`, 404);
  }

  const startedAt = Date.now();
  const batches = [];
  const totals = emptyTotals();
  const skippedDetails = [];

  for (let index = 0; index < chunks.length; index += 1) {
    const payload = {
      source: SOURCE,
      database: source.database,
      actor: `epicExport:${source.database}`,
      rows: chunks[index]
    };

    // eslint-disable-next-line no-await-in-loop
    const data = await postBatch(payload);

    addTotals(totals, data);

    if (Array.isArray(data && data.skippedDetails)) {
      skippedDetails.push(...data.skippedDetails);
    }

    batches.push({
      batch: index + 1,
      received: Number(data && data.received ? data.received : chunks[index].length),
      inserted: Number(data && data.inserted ? data.inserted : 0),
      existing: Number(data && data.existing ? data.existing : 0),
      conflicted: Number(data && data.conflicted ? data.conflicted : 0),
      invalid: Number(data && data.invalid ? data.invalid : 0),
      duplicate: Number(data && data.duplicate ? data.duplicate : 0),
      skipped: Number(data && data.skipped ? data.skipped : 0)
    });
  }

  return {
    ...summary,
    ok: true,
    totals,
    batches,
    skippedDetails: skippedDetails.slice(0, DETAIL_LIMIT),
    durationMs: Date.now() - startedAt
  };
};

module.exports = {
  pushMembers,
  listMembers,
  normaliseMemberRow,
  normaliseBirthdate,
  MAX_ROWS_PER_REQUEST
};

