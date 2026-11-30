// Konfigurasi koneksi SQL Server + cache pool per database.
const sql = require("mssql");
const { createHttpError } = require("../helpers/httpError");

const toBoolean = (value, fallback) => {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }

  return ["true", "1", "yes", "on"].includes(String(value).toLowerCase());
};

const baseConfig = {
  server: process.env.DB_SERVER || "localhost",
  port: Number(process.env.DB_PORT) || 1433,
  user: process.env.DB_USER || "sa",
  password: process.env.DB_PASSWORD || "",
  options: {
    encrypt: toBoolean(process.env.DB_ENCRYPT, false),
    trustServerCertificate: toBoolean(process.env.DB_TRUST_SERVER_CERT, true),
    enableArithAbort: true
  },
  connectionTimeout: 15000,
  requestTimeout: 30000
};

const pools = new Map();

const getDefaultDatabase = () => process.env.DB_NAME || "master";

const normalizeDatabase = (database) => {
  const name = String(database || getDefaultDatabase()).trim();

  if (!/^[A-Za-z0-9_\- ]{1,128}$/.test(name)) {
    throw createHttpError(`Nama database tidak valid: "${name}"`);
  }

  return name;
};

// ?db=POSDB -> pool khusus database tersebut (di-cache supaya tidak connect ulang).
const getPool = async (database) => {
  const name = normalizeDatabase(database);
  const key = name.toLowerCase();

  if (!pools.has(key)) {
    const pool = new sql.ConnectionPool({ ...baseConfig, database: name });

    const ready = pool.connect()
      .then(() => pool)
      .catch((error) => {
        pools.delete(key);
        pool.close().catch(() => {});
        throw createHttpError(`Gagal koneksi ke database "${name}": ${error.message}`, 502);
      });

    pools.set(key, ready);
  }

  return pools.get(key);
};

const closePools = async () => {
  const connections = [...pools.values()];
  pools.clear();

  await Promise.allSettled(
    connections.map((connection) => connection.then((pool) => pool.close()))
  );
};

module.exports = {
  getPool,
  closePools,
  getDefaultDatabase,
  normalizeDatabase
};
