// Handler error terakhir: semua error dari controller/service masuk ke sini.
const { fail } = require("../helpers/response");
const { createAppLogger } = require("../helpers/appLogger");

// Logger yang sama dengan app.js (logs/appLog-YYYY-MM-DD HHmm), tanpa echo
// karena console sudah ditangani di bawah.
const logger = createAppLogger({ echo: false });

const errorHandler = (error, req, res, next) => {
  const statusCode = Number(error.statusCode) || 500;

  if (statusCode >= 500) {
    logger.error(`[API] ${req.method} ${req.originalUrl} - ${error.message}`);

    if (error.stack) {
      logger.error(error.stack);
    }

    console.error("[API]", error.message);
  }

  return fail(res, error.message || "Internal server error", statusCode);
};

module.exports = errorHandler;
