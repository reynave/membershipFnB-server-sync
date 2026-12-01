// Logic baca tabel OP_MonthlyCheck (filter tanggal via query param).
const sql = require("mssql");

const { getPool, normalizeDatabase } = require("../config/db");
const { createHttpError } = require("../helpers/httpError");

const DATE_FORMAT = /^\d{4}-\d{2}-\d{2}$/;

// Validasi startDate/endDate dipakai listRecent (API baca) dan listForSync (push membership).
const normalizeRange = ({ startDate, endDate } = {}) => {
  const start = String(startDate || "").trim();
  const end = String(endDate || "").trim();

  if (!DATE_FORMAT.test(start) || !DATE_FORMAT.test(end)) {
    throw createHttpError("Parameter startDate dan endDate wajib diisi dengan format YYYY-MM-DD.");
  }

  const startDateValue = new Date(`${start}T00:00:00Z`);
  const endDateValue = new Date(`${end}T00:00:00Z`);

  if (
    Number.isNaN(startDateValue.getTime()) ||
    Number.isNaN(endDateValue.getTime()) ||
    startDateValue.toISOString().slice(0, 10) !== start ||
    endDateValue.toISOString().slice(0, 10) !== end
  ) {
    throw createHttpError("Parameter startDate atau endDate bukan tanggal yang valid.");
  }

  if (startDateValue > endDateValue) {
    throw createHttpError("Parameter startDate tidak boleh lebih besar dari endDate.");
  }

  return { start, end };
};

const handleQueryError = (error, dbName) => {
  if (/Invalid object name/i.test(error.message)) {
    throw createHttpError(`Tabel OP_MonthlyCheck tidak ditemukan di database "${dbName}".`, 404);
  }

  throw error;
};

// Daftar check pada rentang tanggal (endDate inklusif sehari penuh).
const listRecent = async ({ database, startDate, endDate } = {}) => {
  const dbName = normalizeDatabase(database);
  const { start, end } = normalizeRange({ startDate, endDate });
  const pool = await getPool(dbName);

  try {
    const result = await pool.request()
      .input("startDate", sql.VarChar(10), start)
      .input("endDate", sql.VarChar(10), end)
      .query(`
        SELECT c.CheckID as 'checkId', c.Date,  ( c.CheckTotal - (TaxTotal + ServiceChargeTotal))  as 'totalAmount', 
        'EpixPOS 3rd party' as 'note',
        'EpixPOS' as 'syncType',
        c.TimeOpen as 'billDate',
        CONVERT(VARCHAR(8), CAST(c.[date] AS DATETIME2), 112) + CAST(c.CheckID AS VARCHAR(50)) AS 'bill', m.Remark as 'memberId'
        FROM OP_MonthlyCheck as c
        LEFT JOIN (
          SELECT Remark,
          CONVERT(VARCHAR(8), CAST([date] AS DATETIME2), 112) + CAST(CheckID AS VARCHAR(50)) AS id
          from OP_MonthlyItemDiscount
          where Remark != '' and void = 0
          and [Date] >= CAST(@startDate AS date)
          and [Date] < DATEADD(day, 1, CAST(@endDate AS date))
          group by Remark, CONVERT(VARCHAR(8), CAST([date] AS DATETIME2), 112) + CAST(CheckID AS VARCHAR(50))
        ) as m on m.id = CONVERT(VARCHAR(8), CAST(c.[date] AS DATETIME2), 112) + CAST(c.CheckID AS VARCHAR(50))
        where c.Void = 0
        and c.[Date] >= CAST(@startDate AS date)
        and c.[Date] < DATEADD(day, 1, CAST(@endDate AS date))
        order by c.TimeOpen ASC;
      `);

    const rows = result.recordset || [];

    return {
      database: dbName,
      table: "OP_MonthlyCheck",
      filter: { startDate: start, endDate: end },
      rowCount: rows.length,
      rows
    };
  } catch (error) {
    return handleQueryError(error, dbName);
  }
};

/**
 * Data check untuk di-push ke server membership.
 *
 * Tanggal/waktu diformat di SQL Server (bukan di JavaScript) supaya jam
 * `TimeOpen` tidak bergeser karena konversi timezone saat JSON serialisasi:
 *   checkDate -> 'YYYY-MM-DD'          (CONVERT style 23)
 *   billDate  -> 'YYYY-MM-DD HH:MM:SS' (CONVERT style 120)
 */
const listForSync = async ({ database, startDate, endDate } = {}) => {
  const dbName = normalizeDatabase(database);
  const { start, end } = normalizeRange({ startDate, endDate });
  const pool = await getPool(dbName);

  try {
    const result = await pool.request()
      .input("startDate", sql.VarChar(10), start)
      .input("endDate", sql.VarChar(10), end)
      .query(`
        SELECT c.CheckID as 'checkId',
        CONVERT(VARCHAR(10), c.[date], 23) as 'checkDate',
        CONVERT(VARCHAR(19), c.TimeOpen, 120) as 'billDate',
        (c.CheckTotal - (c.TaxTotal + c.ServiceChargeTotal)) as 'totalAmount',
        m.Remark as 'memberId'
        FROM OP_MonthlyCheck as c
        LEFT JOIN (
          SELECT Remark,
          CONVERT(VARCHAR(8), CAST([date] AS DATETIME2), 112) + CAST(CheckID AS VARCHAR(50)) AS id
          from OP_MonthlyItemDiscount
          where Remark != '' and void = 0
          and [Date] >= CAST(@startDate AS date)
          and [Date] < DATEADD(day, 1, CAST(@endDate AS date))
          group by Remark, CONVERT(VARCHAR(8), CAST([date] AS DATETIME2), 112) + CAST(CheckID AS VARCHAR(50))
        ) as m on m.id = CONVERT(VARCHAR(8), CAST(c.[date] AS DATETIME2), 112) + CAST(c.CheckID AS VARCHAR(50))
        where c.Void = 0
        and c.[Date] >= CAST(@startDate AS date)
        and c.[Date] < DATEADD(day, 1, CAST(@endDate AS date))
        order by c.TimeOpen ASC;
      `);

    const rows = (result.recordset || []).map((row) => ({
      checkId: row.checkId === null || row.checkId === undefined ? "" : String(row.checkId).trim(),
      checkDate: row.checkDate ? String(row.checkDate).slice(0, 10) : "",
      billDate: row.billDate ? String(row.billDate).slice(0, 19) : null,
      totalAmount: row.totalAmount === null ? null : Number(row.totalAmount),
      memberId: row.memberId === null || row.memberId === undefined ? "" : String(row.memberId).trim()
    }));

    return {
      database: dbName,
      table: "OP_MonthlyCheck",
      filter: { startDate: start, endDate: end },
      rowCount: rows.length,
      rows
    };
  } catch (error) {
    return handleQueryError(error, dbName);
  }
};

module.exports = { listRecent, listForSync };
