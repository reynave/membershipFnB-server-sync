// app.js
// Entry point tunggal epicExport: push check EpixPOS (prioritas) + REST API (alternatif).
//
// Mode push (menggantikan scripts/push-check.js dan scripts/push-check-interactive.js):
//   node app.js                                                  tanya database + tanggal, lalu push
//   node app.js --ask                                            sama, eksplisit
//   node app.js --db=X --start=YYYY-MM-DD --end=YYYY-MM-DD       push langsung (cron/Task Scheduler)
//
// Mode server (alternatif, perilaku sama seperti versi sebelumnya):
//   node app.js --server                                         REST API saja, tanpa prompt
//   node app.js --server --ask                                   REST API hidup + prompt push
//
// Opsi push: --outlet=<kode> --batch-size=<n> --dry-run --auto-commit --override
// Test REST: GET http://localhost:5000/api/GTL_GADING_SERPONG/check?startDate=2026-09-15&endDate=2026-09-16
//
// Logika push tetap di src/services/membershipSync.service.js (tidak diduplikasi).
// Catatan: require("./app") tidak lagi menyalakan server; pakai createApp()/startServer().
// Lihat epicExport/BUILD-EXE.md: require("dotenv").config() langsung tidak dipakai,
// .env dibaca dari process.cwd() lewat src/config/loadEnv.js.
require("./src/config/loadEnv");

const readline = require("readline");
const express = require("express");
const cors = require("cors");

const apiRoutes = require("./src/routes");
const { closePools } = require("./src/config/db");
const { createAppLogger, formatStamp } = require("./src/helpers/appLogger");
const errorHandler = require("./src/middleware/errorHandler");
const syncConfig = require("./src/config/sync");
const { pushChecks, pushChecksPerDay } = require("./src/services/membershipSync.service");

// Semua proses app.js ditulis ke logs/appLog-YYYY-MM-DD HHmm (folder dibuat
// otomatis). Console tetap tercetak seperti biasa.
const logger = createAppLogger();

// Error + stack trace: pesan singkat untuk operator, stack untuk penelusuran.
const logError = (label, error) => {
  const message = error && error.message ? error.message : String(error);
  logger.error(`${label}: ${message}`);

  if (error && error.stack) {
    logger.error(error.stack);
  }
};

const PORT = Number(process.env.PORT) || 5000;
const ENDPOINT = `${syncConfig.baseUrl}${syncConfig.checkPath}`;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const QUIT_WORDS = ["q", "quit", "exit", "batal"];
const ASK_FLAGS = ["ask", "interactive", "prompt", "tanya"];
const SERVER_FLAGS = ["server", "api", "serve", "http"];
const HELP_FLAGS = ["help", "h", "usage"];
const PUSH_OPTION_FLAGS = [
  "dry-run",
  "dryRun",
  "auto-commit",
  "autoCommit",
  "override",
  "per-day",
  "perDay",
  "range",
  "one-range"
];
const PUSH_ARG_KEYS = [
  "db",
  "database",
  "start",
  "startDate",
  "end",
  "endDate",
  "outlet",
  "outletCode",
  "batch-size",
  "batchSize",
  "delay",
  "day-delay",
  "dayDelay"
];

// ---------------------------------------------------------------------------
// Argumen CLI (--kunci=nilai atau --kunci nilai)
// ---------------------------------------------------------------------------
const parseArgs = (tokens) => {
  const args = {};

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];

    if (!token || !token.startsWith("--")) {
      continue;
    }

    const withoutPrefix = token.slice(2);
    const equalIndex = withoutPrefix.indexOf("=");

    if (equalIndex >= 0) {
      args[withoutPrefix.slice(0, equalIndex)] = withoutPrefix.slice(equalIndex + 1);
      continue;
    }

    const next = tokens[index + 1];

    if (next && !next.startsWith("--")) {
      args[withoutPrefix] = next;
      index += 1;
      continue;
    }

    args[withoutPrefix] = "true";
  }

  return args;
};

const isFlag = (value) => ["1", "true", "yes", "on"].includes(String(value || "").toLowerCase());

const hasAnyFlag = (args, flags) => flags.some((flag) => isFlag(args[flag]));

const usage = (exitCode = 0) => {
  const lines = [
    "Usage:",
    "  node app.js                                            tanya database + tanggal, lalu push",
    "  node app.js --ask                                      sama, dengan pertanyaan",
    "  node app.js --db=<database> --start=<tanggal> --end=<tanggal> [opsi]",
    "                                                         push langsung tanpa pertanyaan",
    "  node app.js --server                                   REST API saja (tanpa prompt)",
    "  node app.js --server --ask                             REST API + prompt push",
    "",
    "Kalau --start dan --end berbeda tanggal, data dikirim PER TANGGAL (satu hari",
    "satu request) dengan jeda 1 detik antar tanggal. Pakai --range kalau ingin",
    "seluruh rentang dikirim sekaligus.",
    "",
    "Opsi push:",
    "  --outlet=<code>    outletCode (default: SYNC_OUTLET_CODE atau nama database)",
    "  --batch-size=<n>   baris per request (default: SYNC_BATCH_SIZE / 200)",
    "  --delay=<ms>       jeda antar tanggal saat mode per tanggal (default: SYNC_DAY_DELAY_MS / 1000)",
    "  --range            matikan mode per tanggal, kirim sekali untuk seluruh rentang",
    "  --dry-run          hanya tampilkan rencana/payload contoh, tanpa request HTTP",
    "  --auto-commit      langsung commit ke transaction setelah staging",
    "  --override         paksa buat batch baru walau bill sama sudah pernah dikirim"
  ];

  (exitCode === 0 ? console.log : console.error)(lines.join("\n"));
  process.exitCode = exitCode;
};

// ---------------------------------------------------------------------------
// Validasi input
// ---------------------------------------------------------------------------
const pad2 = (value) => String(value).padStart(2, "0");

const todayIso = () => {
  const now = new Date();
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
};

// Menerima 2026-09-15 dan 2026/09/15; format lain ditolak.
const normalizeDateInput = (value) => String(value || "").trim().replace(/\//g, "-");

const isRealDate = (value) => {
  const text = String(value || "");

  if (!DATE_PATTERN.test(text)) {
    return false;
  }

  const [year, month, day] = text.split("-").map(Number);

  if (year < 2000 || year > 2100) {
    return false;
  }

  const date = new Date(Date.UTC(year, month - 1, day));

  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
};

const isDatabaseName = (value) => /^[A-Za-z0-9_.-]{1,64}$/.test(String(value || ""));

// Jeda antar tanggal: angka milidetik, 0 = tanpa jeda.
const isDelayMs = (value) => /^\d{1,7}$/.test(String(value === undefined ? "" : value).trim());

// ---------------------------------------------------------------------------
// Prompt interaktif (Enter = pakai nilai [default], q = batal)
// ---------------------------------------------------------------------------
const createPrompter = () => {
  const interactive = Boolean(process.stdin.isTTY);
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    // Mode pipe: matikan echo bawaan readline supaya jawaban tidak tercetak dua kali.
    terminal: interactive
  });

  const queue = [];
  let waiting = null;
  let ended = false;

  const deliver = (value) => {
    if (waiting) {
      const resolve = waiting;
      waiting = null;
      // Mode pipe tidak punya echo dari terminal: tulis jawabannya sendiri.
      process.stdout.write(`${value}\n`);
      resolve(value);
      return;
    }

    queue.push(value);
  };

  // Mode pipe (bukan terminal): kumpulkan baris lewat event `line` supaya
  // input yang datang sekaligus tidak hilang.
  if (!interactive) {
    rl.on("line", (line) => deliver(String(line || "").trim()));
  }

  rl.on("close", () => {
    ended = true;

    if (waiting) {
      const resolve = waiting;
      waiting = null;
      resolve(null);
    }
  });

  const ask = (question) => {
    if (interactive) {
      return new Promise((resolve) => {
        rl.question(question, (answer) => resolve(String(answer || "").trim()));
      });
    }

    process.stdout.write(question);

    if (queue.length > 0) {
      const value = queue.shift();
      process.stdout.write(`${value}\n`);
      return Promise.resolve(value);
    }

    if (ended) {
      return Promise.resolve(null);
    }

    return new Promise((resolve) => {
      waiting = resolve;
    });
  };

  // Tanya berulang sampai jawabannya valid. `fallback` dipakai kalau user
  // langsung menekan Enter. Return null kalau user memilih batal / input habis.
  const askUntilValid = async ({ label, example, fallback, validate, hint, normalize }) => {
    for (;;) {
      const suffix = fallback ? ` [${fallback}]` : "";
      // eslint-disable-next-line no-await-in-loop
      const answer = await ask(`${label}${suffix}: `);

      if (answer === null || QUIT_WORDS.includes(answer.toLowerCase())) {
        return null;
      }

      const raw = answer || fallback || "";

      if (!raw) {
        console.log(`  ${label} wajib diisi.${example ? ` Contoh: ${example}` : ""}`);
        continue;
      }

      const value = normalize ? normalize(raw) : raw;

      if (validate(value)) {
        return value;
      }

      console.log(`  Format tidak valid${hint ? `: ${hint}` : "."}`);
    }
  };

  const askDate = (label, fallback) =>
    askUntilValid({
      label,
      example: "2026-09-15",
      fallback,
      hint: "pakai YYYY-MM-DD, contoh 2026-09-15",
      normalize: normalizeDateInput,
      validate: isRealDate
    });

  return { askUntilValid, askDate, close: () => rl.close() };
};

const printPlan = ({ database, outletCode, startDate, endDate, options }) => {
  logger.log("");
  logger.log("--- Rencana push ---------------------------------");
  logger.log(`Database   : ${database}`);
  logger.log(`Outlet     : ${outletCode || database}`);
  logger.log(`Rentang    : ${startDate} s/d ${endDate}`);
  logger.log(
    options.perDay
      ? `Mode kirim : per tanggal (1 hari 1 request, jeda ${options.delayMs} ms antar tanggal)`
      : "Mode kirim : sekali kirim untuk seluruh rentang"
  );
  logger.log(`Tujuan     : POST ${ENDPOINT}`);
  logger.log(`Dry run    : ${options.dryRun ? "ya (tidak ada request HTTP)" : "tidak"}`);
  logger.log(`Auto commit: ${options.autoCommit ? "ya" : "tidak (admin yang commit)"}`);
  if (options.override) {
    logger.log("Override   : ya (buat batch baru walau duplikat)");
  }
  if (options.batchSize) {
    logger.log(`Batch size : ${options.batchSize}`);
  }
  logger.log("--------------------------------------------------");
};

const printDayResult = (day, index, total, options) => {
  const prefix = `[${index + 1}/${total}] ${day.date}`;

  if (day.empty) {
    logger.log(`${prefix} : tidak ada data, dilewati.`);
  } else if (!day.ok) {
    logger.error(`${prefix} : GAGAL - ${day.message}`);
  } else {
    const duplicates = day.duplicateCount > 0 ? `, ${day.duplicateCount} batch duplikat` : "";
    const skipped = day.skippedCount > 0 ? `, ${day.skippedCount} baris dilewati` : "";

    logger.log(
      `${prefix} : ${day.rowCount} baris, ${day.batchCount} batch${duplicates}${skipped}, ` +
        `${day.durationMs} ms`
    );

    if (Array.isArray(day.batchIds) && day.batchIds.length > 0) {
      logger.log(`           batchId: ${day.batchIds.join(", ")}`);
    }
  }

  if (index < total - 1 && !options.dryRun && options.delayMs > 0) {
    logger.log(`           jeda ${options.delayMs} ms ...`);
  }
};

// ---------------------------------------------------------------------------
// Mode push (dulu scripts/push-check.js + scripts/push-check-interactive.js)
// ---------------------------------------------------------------------------
const runPushCli = async (args) => {
  const delayInput =
    args.delay !== undefined
      ? args.delay
      : args["day-delay"] !== undefined
        ? args["day-delay"]
        : args.dayDelay;

  if (delayInput !== undefined && !isDelayMs(delayInput)) {
    logger.error("--delay harus angka 0 atau lebih (milidetik), contoh --delay=1000.");
    usage(1);
    return;
  }

  const options = {
    outletCode: args.outlet || args.outletCode,
    batchSize: args["batch-size"] || args.batchSize,
    dryRun: isFlag(args["dry-run"] || args.dryRun),
    autoCommit: isFlag(args["auto-commit"] || args.autoCommit),
    override: isFlag(args.override),
    // Default: rentang multi-hari dikirim per tanggal; --range = sekali kirim.
    singleRange: hasAnyFlag(args, ["range", "one-range"]),
    delayMs: delayInput === undefined ? syncConfig.dayDelayMs : Number.parseInt(delayInput, 10)
  };

  let database = String(args.db || args.database || "").trim();
  let startDate = normalizeDateInput(args.start || args.startDate);
  let endDate = normalizeDateInput(args.end || args.endDate);

  const needsPrompt = !database || !startDate || !endDate;

  if (!needsPrompt) {
    if (!isDatabaseName(database) || !isRealDate(startDate) || !isRealDate(endDate)) {
      logger.error("Argumen tidak valid. --db tidak boleh kosong, tanggal harus YYYY-MM-DD.");
      usage(1);
      return;
    }

    if (startDate > endDate) {
      logger.error(`--start (${startDate}) tidak boleh lebih besar dari --end (${endDate}).`);
      process.exitCode = 1;
      return;
    }
  }

  if (needsPrompt) {
    logger.log("=== Push check EpixPOS ke staging membership ===");
    logger.log(`Tujuan: POST ${ENDPOINT}`);
    logger.log("Tekan Enter untuk memakai nilai dalam [ ], ketik q untuk batal.");
    logger.log("");

    const prompter = createPrompter();

    try {
      if (!database) {
        database = await prompter.askUntilValid({
          label: "Nama database EpicPOS",
          example: "GTL_GADING_SERPONG",
          hint: "huruf/angka/underscore, tanpa spasi",
          validate: isDatabaseName
        });
      }

      if (database && !isRealDate(startDate)) {
        startDate = await prompter.askDate("Tanggal mulai", todayIso());
      }

      if (database && startDate && !isRealDate(endDate)) {
        endDate = await prompter.askDate("Tanggal akhir", startDate);
      }

      while (database && startDate && endDate && startDate > endDate) {
        logger.log(`  Tanggal akhir (${endDate}) lebih kecil dari tanggal mulai (${startDate}).`);
        // eslint-disable-next-line no-await-in-loop
        endDate = await prompter.askDate("Tanggal akhir", startDate);
      }
    } finally {
      prompter.close();
    }

    if (!database || !startDate || !endDate) {
      logger.log("Dibatalkan. Tidak ada data yang dikirim.");
      return;
    }
  }

  // Rentang lebih dari satu hari -> kirim per tanggal (kecuali --range).
  options.perDay = !options.singleRange && startDate !== endDate;

  printPlan({ database, outletCode: options.outletCode, startDate, endDate, options });

  let result;

  if (options.perDay) {
    result = await pushChecksPerDay({
      database,
      startDate,
      endDate,
      outletCode: options.outletCode,
      dryRun: options.dryRun,
      autoCommit: options.autoCommit,
      override: options.override,
      batchSize: options.batchSize,
      delayMs: options.delayMs,
      onDay: (day, index, total) => printDayResult(day, index, total, options)
    });
  } else {
    result = await pushChecks({
      database,
      startDate,
      endDate,
      outletCode: options.outletCode,
      dryRun: options.dryRun,
      autoCommit: options.autoCommit,
      override: options.override,
      batchSize: options.batchSize
    });
  }

  logger.log(JSON.stringify(result, null, 2));
  logger.log("");

  if (options.dryRun) {
    if (options.perDay && result.failedDays > 0) {
      const failedDates = result.days.filter((day) => !day.ok).map((day) => day.date);
      logger.error(
        `Dry run selesai, tetapi ${result.failedDays} tanggal gagal: ${failedDates.join(", ")}.`
      );
      process.exitCode = 1;
      return;
    }

    logger.log("Dry run selesai: tidak ada request HTTP. Jalankan tanpa --dry-run untuk mengirim.");
    return;
  }

  if (options.perDay) {
    const notes = [];

    if (result.emptyDays > 0) {
      notes.push(`${result.emptyDays} tanggal tanpa data`);
    }

    if (result.duplicateCount > 0) {
      notes.push(`${result.duplicateCount} batch duplikat (pakai --override kalau mau paksa)`);
    }

    logger.log(
      `Ringkasan: ${result.sentDays}/${result.dayCount} tanggal terkirim, ` +
        `${result.rowCount} baris, ${result.batchCount} batch, ${result.durationMs} ms.`
    );

    if (notes.length > 0) {
      logger.log(`Catatan: ${notes.join("; ")}.`);
    }

    if (result.failedDays > 0) {
      const failedDates = result.days.filter((day) => !day.ok).map((day) => day.date);
      logger.error(
        `GAGAL: ${result.failedDays} tanggal (${failedDates.join(", ")}). Jalankan ulang tanggal tersebut.`
      );
      process.exitCode = 1;
    } else {
      logger.log("Selesai. Serahkan batchId ke admin untuk commit (lihat DOC.md bagian 5).");
    }

    return;
  }

  if (Array.isArray(result.batches) && result.batches.some((batch) => batch.duplicate)) {
    logger.warn("Ada batch duplikat (data sama sudah pernah dikirim). Pakai --override kalau mau paksa.");
  } else {
    logger.log("Selesai. Serahkan batchId ke admin untuk commit (lihat DOC.md bagian 5).");
  }
};

// ---------------------------------------------------------------------------
// Mode server (REST API) — perilaku sama seperti app.js versi sebelumnya
// ---------------------------------------------------------------------------
const createApp = () => {
  const app = express();

  // Catat setiap request REST API (status + durasi) supaya kalau ada error dari
  // aplikasi pemanggil, jejaknya ada di log.
  app.use((req, res, next) => {
    const requestStartedAt = Date.now();

    res.on("finish", () => {
      const line =
        `[HTTP] ${req.method} ${req.originalUrl} -> ${res.statusCode} ` +
        `(${Date.now() - requestStartedAt} ms)`;

      if (res.statusCode >= 500) {
        logger.error(line);
      } else if (res.statusCode >= 400) {
        logger.warn(line);
      } else {
        logger.log(line);
      }
    });

    next();
  });

  app.use(cors());
  app.use(express.json());

  app.use("/api", apiRoutes);

  app.use((_req, res) => {
    res.status(404).json({ success: false, message: "Route not found" });
  });

  app.use(errorHandler);

  return app;
};

const startServer = () => {
  const server = createApp().listen(PORT, () => {
    logger.log(`[Server] SQL Server read-only API running on http://localhost:${PORT}`);
    logger.log(`[Test] http://localhost:${PORT}/api/GTL_GADING_SERPONG/check?startDate=2026-09-15&endDate=2026-09-16`);
  });

  server.on("error", (error) => {
    logger.error(
      error.code === "EADDRINUSE" ? `[Server] Port ${PORT} sudah dipakai` : `[Server] ${error.message}`
    );
    process.exitCode = 1;
  });

  return server;
};

const shutdown = (server, signal) => {
  logger.log(`[Server] ${signal} received, shutting down...`);
  server.close(async () => {
    await closePools();
    logger.log("[Server] Server ditutup.");
    process.exit(0);
  });
};

// ---------------------------------------------------------------------------
// Dispatcher: tanpa argumen = mode push interaktif (prioritas)
// ---------------------------------------------------------------------------
const main = async () => {
  const argv = process.argv.slice(2);
  const args = parseArgs(argv);

  if (hasAnyFlag(args, HELP_FLAGS)) {
    usage(0);
    return;
  }

  // Banner sesi: memudahkan mencari log proses tertentu (file per jam-menit start).
  logger.log(`=== app.js dijalankan ${formatStamp(new Date())} ===`);
  logger.log(`Log file : ${logger.filePath()}`);
  logger.log(`Argumen  : ${argv.length > 0 ? argv.join(" ") : "(tanpa argumen: mode push interaktif)"}`);

  const wantServer = hasAnyFlag(args, SERVER_FLAGS);
  const wantsPush =
    hasAnyFlag(args, ASK_FLAGS) ||
    hasAnyFlag(args, PUSH_OPTION_FLAGS) ||
    PUSH_ARG_KEYS.some((key) => args[key] !== undefined) ||
    (!wantServer && argv.length === 0);

  if (!wantsPush && !wantServer) {
    logger.error("Opsi tidak dikenali.");
    usage(1);
    return;
  }

  const server = wantServer ? startServer() : null;

  if (server) {
    process.on("SIGINT", () => shutdown(server, "SIGINT"));
    process.on("SIGTERM", () => shutdown(server, "SIGTERM"));
  } else {
    const cancel = (signal) => {
      logger.log(`\nDibatalkan (${signal}). Tidak ada data yang dikirim.`);
      process.exit(130);
    };

    process.on("SIGINT", () => cancel("SIGINT"));
    process.on("SIGTERM", () => cancel("SIGTERM"));
  }

  if (!wantsPush) {
    logger.log("[Mode] REST API aktif. Push tidak dijalankan (tidak ada --ask / argumen push).");
    return;
  }

  try {
    await runPushCli(args);
  } catch (error) {
    if (!server) {
      throw error;
    }

    logError("push-check failed", error);
  } finally {
    if (!server) {
      await closePools().catch(() => {});
    }
  }
};

if (require.main === module) {
  // Error yang lolos dari semua handler tetap dicatat dulu sebelum proses berhenti.
  process.on("uncaughtException", (error) => {
    logError("uncaughtException", error);
    process.exit(1);
  });

  process.on("unhandledRejection", (reason) => {
    logError("unhandledRejection", reason instanceof Error ? reason : new Error(String(reason)));
    process.exitCode = 1;
  });

  main().catch((error) => {
    logError("push-check failed", error);
    process.exitCode = 1;
  });
}

module.exports = { main, createApp, startServer, runPushCli };
