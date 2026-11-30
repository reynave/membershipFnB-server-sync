// Handler error terakhir: semua error dari controller/service masuk ke sini.
const { fail } = require("../helpers/response");

const errorHandler = (error, req, res, next) => {
  const statusCode = Number(error.statusCode) || 500;

  if (statusCode >= 500) {
    console.error("[API]", error.message);
  }

  return fail(res, error.message || "Internal server error", statusCode);
};

module.exports = errorHandler;
