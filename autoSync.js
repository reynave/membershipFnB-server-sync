// autoSync.js
// Auto sync harian check EpixPOS ke server membership. Tanpa REST API.
//
// Alur:
//   1. user memasukkan nama database EpicPOS (sama seperti app.js)
//   2. user memasukkan jam sync harian HH:MM:SS (Enter = AUTO_SYNC_TIME di .env, 01:00:00)
//   3. aplikasi berjalan terus: setiap menit mencetak HH:MM di console, dan pada jam
//      yang dipilih otomatis push check ke server membership (staging, admin commit)
//   4. Ctrl+C (SIGINT/SIGTERM) = berhenti: semua koneksi database ditutup
//
// Usage:
//   node autoSync.js                                              tanya database + jam, lalu jalan terus
//   node autoSync.js --db=<database> --time=<HH:MM:SS> [opsi]     langsung jalan tanpa pertanyaan
//   node autoSync.js --db=<database> --time=20:00:00 --once       sync sekali lalu keluar (uji coba)
//   node autoSync.js --db=<database> --time=20:00:00 --now        sync sekarang, lalu lanjut sesuai jadwal
//
// Opsi push: --outlet=<kode> --batch-size=<n> --days-back=<n> --dry-run --auto-commit --override
//
// Tanggal sync dihitung OTOMATIS, tidak pernah ditanya: data yang dikirim adalah
// tanggal hari ini (hari ini s/d hari ini, waktu lokal komputer). Kalau butuh
// rentang lebih lebar, isi AUTO_SYNC_DAYS_BACK di .env atau pakai --days-back=<n>
// (0 = default = hari ini saja, 1 = kemarin + hari ini, dst).
// Logika push tetap di src/services/membershipSync.service.js (tidak diduplikasi).
// Lihat epicExport/BUILD-EXE.md: .env dibaca dari process.cwd() lewat src/config/loadEnv.js.
require("./src/config/loadEnv");

const readline = require("readline");

const { closePools } = require("./src/config/db");
const syncConfig = require("./src/config/sync");
const { createSyncLogger } = require("./src/helpers/syncLogger");
const { pushChecksPerDay } = require("./src/services/membershipSync.service");

// Semua proses auto sync ditulis ke logs/sync-YYYY-MM-DD.txt (folder dibuat
// otomatis). Console tetap tercetak seperti biasa.
const logger = createSyncLogger();

const ENDPOINT = `${syncConfig.baseUrl}${syncConfig.checkPath}`;
// Dipakai kalau AUTO_SYNC_TIME di .env kosong / formatnya tidak valid.
const FALLBACK_SYNC_TIME = "01:00:00";
// Menerima 20:00:00, 20:00, dan 20.00.00 (titik seperti penulisan di .env).
const TIME_PATTERN = /^([01]?\d|2[0-3])[:.]([0-5]?\d)(?:[:.]([0-5]?\d))?$/;
const QUIT_WORDS = ["q", "quit", "exit", "batal"];
const HELP_FLAGS = ["help", "h", "usage"];
const PUSH_OPTION_FLAGS = [
  "dry-run",
  "dryRun",
  "auto-commit",
  "autoCommit",
  "override",
  "once",
  "now",
  "run-now",
  "runNow"
];
const PUSH_ARG_KEYS = [
  "db",
  "database",
  "time",
  "sync-time",
  "syncTime",
  "jam",
  "days-back",
  "daysBack",
  "outlet",
  "outletCode",
  "batch-size",
  "batchSize"
];

// ---------------------------------------------------------------------------
// Argumen CLI (--kunci=nilai atau --kunci nilai) — sama seperti app.js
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
    "  node autoSync.js                                            tanya database + jam, lalu jalan terus",
    "  node autoSync.js --db=<database> --time=<HH:MM:SS> [opsi]   langsung jalan tanpa pertanyaan",
    "  node autoSync.js --db=<database> --time=20:00:00 --once     sync sekali lalu keluar (uji coba)",
    "  node autoSync.js --db=<database> --time=20:00:00 --now      sync sekarang, lalu lanjut sesuai jadwal",
    "",
    "Opsi:",
    "  --outlet=<code>    outletCode (default: SYNC_OUTLET_CODE atau nama database)",
    "  --batch-size=<n>   baris per request (default: SYNC_BATCH_SIZE / 200)",
    "  --days-back=<n>    rentang sync: n hari sebelum hari ini s/d hari ini",
    `                     (default: AUTO_SYNC_DAYS_BACK / ${syncConfig.autoSyncDaysBack} = hari ini saja)`,
    `                     rentang > 1 hari dikirim per tanggal, jeda SYNC_DAY_DELAY_MS (${syncConfig.dayDelayMs} ms)`,
    "  --dry-run          hanya tampilkan payload contoh, tanpa request HTTP",
    "  --auto-commit      langsung commit ke transaction setelah staging",
    "  --override         paksa buat batch baru walau bill sama sudah pernah dikirim",
    "",
    `Jam sync default dari AUTO_SYNC_TIME di .env (${syncConfig.autoSyncTime}),`,
    `kalau kosong / tidak valid dipakai ${FALLBACK_SYNC_TIME}.`,
    "Aplikasi berjalan terus dan sync otomatis setiap hari pada jam tersebut; Ctrl+C untuk keluar."
  ];

  (exitCode === 0 ? console.log : console.error)(lines.join("\n"));
  process.exitCode = exitCode;
};

// ---------------------------------------------------------------------------
// Tanggal & jam (pakai waktu lokal komputer, bukan UTC)
// ---------------------------------------------------------------------------
const pad2 = (value) => String(value).padStart(2, "0");

const isoDate = (date) =>
  `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;

const formatClock = (date) =>
  `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;

const formatStamp = (date) => `${isoDate(date)} ${formatClock(date)}`;

const normalizeTime = (value) => {
  const text = String(value || "").trim().replace(/\./g, ":");
  const match = text.match(TIME_PATTERN);

  if (!match) {
    return text;
  }

  return `${pad2(Number(match[1]))}:${pad2(Number(match[2]))}:${pad2(Number(match[3] || 0))}`;
};

const isTime = (value) => TIME_PATTERN.test(String(value || ""));

const defaultSyncTime = () => {
  const value = normalizeTime(syncConfig.autoSyncTime);

  return isTime(value) ? value : FALLBACK_SYNC_TIME;
};

const isDatabaseName = (value) => /^[A-Za-z0-9_.-]{1,64}$/.test(String(value || ""));

// --days-back / AUTO_SYNC_DAYS_BACK: null = nilai tidak valid.
const parseDaysBack = (raw, fallback) => {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return fallback;
  }

  const parsed = Number.parseInt(String(raw).trim(), 10);

  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};

// Rentang yang dikirim tiap sync: hari ini - daysBack s/d hari ini (inklusif).
const buildRange = (daysBack) => {
  const end = new Date();
  const start = new Date();

  start.setDate(start.getDate() - daysBack);

  return { startDate: isoDate(start), endDate: isoDate(end) };
};

// Jadwal sync berikutnya (hari ini kalau belum lewat, besok kalau sudah lewat).
const nextRunLabel = (syncTime) => {
  const [hours, minutes, seconds] = syncTime.split(":").map(Number);
  const now = new Date();
  const next = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    hours,
    minutes,
    seconds,
    0
  );

  if (next.getTime() <= now.getTime()) {
    next.setDate(next.getDate() + 1);
  }

  return formatStamp(next);
};


// ---------------------------------------------------------------------------
// Prompt interaktif (Enter = pakai nilai [default], q = batal)
// Sama seperti app.js: mode TTY dan mode pipe (input dikirim sekaligus) sama-sama jalan.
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

  return { askUntilValid, close: () => rl.close() };
};

const printPlan = ({ database, syncTime, options }) => {
  const { startDate, endDate } = buildRange(options.daysBack);
  const rangeNote =
    options.daysBack > 0 ? `hari ini + ${options.daysBack} hari sebelumnya` : "hari ini";

  logger.log("");
  logger.log("--- Rencana auto sync ----------------------------");
  logger.log(`Database    : ${database}`);
  logger.log(`Outlet      : ${options.outletCode || syncConfig.outletCode || database}`);
  logger.log(`Jam sync    : ${syncTime} setiap hari`);
  logger.log(`Rentang     : ${startDate} s/d ${endDate} (${rangeNote}, otomatis)`);
  logger.log(`Tujuan      : POST ${ENDPOINT}`);
  logger.log(`Dry run     : ${options.dryRun ? "ya (tidak ada request HTTP)" : "tidak"}`);
  logger.log(`Auto commit : ${options.autoCommit ? "ya" : "tidak (admin yang commit)"}`);
  if (options.override) {
    logger.log("Override    : ya (buat batch baru walau duplikat)");
  }
  if (options.batchSize) {
    logger.log(`Batch size  : ${options.batchSize}`);
  }
  if (options.once) {
    logger.log("Mode        : sekali jalan (--once)");
  } else if (options.runNow) {
    logger.log(`Sync berikut: sekarang, lalu ${nextRunLabel(syncTime)}`);
  } else {
    logger.log(`Sync berikut: ${nextRunLabel(syncTime)}`);
  }
  logger.log("--------------------------------------------------");
};

// ---------------------------------------------------------------------------
// Satu siklus sync: baca OP_MonthlyCheck lalu POST ke /api/v1/pos/checks.
// Logika push tetap di src/services/membershipSync.service.js.
// ---------------------------------------------------------------------------
const runSyncCycle = async ({ database, options, trigger }) => {
  const { startDate, endDate } = buildRange(options.daysBack);
  const startedAt = new Date();

  logger.log("");
  logger.log(`--- Sync ${formatStamp(startedAt)} (${trigger}) ---`);
  logger.log(`Database : ${database}`);
  logger.log(`Rentang  : ${startDate} s/d ${endDate}`);

  const result = await pushChecksPerDay({
    database,
    startDate,
    endDate,
    outletCode: options.outletCode,
    dryRun: options.dryRun,
    autoCommit: options.autoCommit,
    override: options.override,
    batchSize: options.batchSize,
    delayMs: syncConfig.dayDelayMs,
    // Rentang multi-hari dikirim per tanggal (jeda SYNC_DAY_DELAY_MS).
    onDay: (day, index, total) => {
      const prefix = `  [${index + 1}/${total}] ${day.date}`;

      if (day.empty) {
        logger.log(`${prefix} : tidak ada data, dilewati.`);
      } else if (!day.ok) {
        logger.log(`${prefix} : GAGAL - ${day.message}`);
      } else {
        logger.log(
          `${prefix} : ${day.rowCount} baris, ${day.batchCount} batch, ${day.durationMs} ms`
        );
      }
    }
  });

  logger.log(JSON.stringify(result, null, 2));

  if (options.dryRun) {
    logger.log("[AutoSync] Dry run: tidak ada request HTTP.");
    return result;
  }

  if (result.failedDays > 0) {
    const failedDates = result.days.filter((day) => !day.ok).map((day) => day.date);
    logger.error(`[AutoSync] ${result.failedDays} tanggal gagal: ${failedDates.join(", ")}.`);
  }

  logger.log(
    `[AutoSync] Selesai: ${result.rowCount} baris, ${result.batchCount} batch, ` +
      `${result.duplicateCount} duplikat, ${result.durationMs} ms.`
  );
  logger.log("Serahkan batchId ke admin untuk commit (lihat DOC.md bagian 5).");

  return result;
};

// ---------------------------------------------------------------------------
// Scheduler harian: tick tepat di awal tiap menit (mencetak HH:MM) dan push
// otomatis ketika HH:MM sama dengan jam yang dipilih user.
// ---------------------------------------------------------------------------
const startAutoSync = ({ database, syncTime, options }) => {
  const scheduleMinutes = syncTime.slice(0, 5);

  let timer = null;
  let closed = false;
  let running = false;
  let lastRunKey = "";
  let activeRun = null;

  const runOnce = (trigger) => {
    running = true;
    logger.log(`[AutoSync] Menjalankan sync (${trigger}).`);

    activeRun = runSyncCycle({ database, options, trigger })
      .catch((error) => {
        const message = error && error.message ? error.message : String(error);

        // Belum ada transaksi pada tanggal tersebut: bukan kegagalan aplikasi.
        if (error && error.statusCode === 404 && /Tidak ada baris check/i.test(message)) {
          logger.log(`[AutoSync] Tidak ada data check pada tanggal tersebut; sync dilewati.`);
          return;
        }

        logger.error(`[AutoSync] Sync gagal (${trigger}): ${message}`);
      })
      .finally(() => {
        running = false;
        activeRun = null;

        if (!closed) {
          logger.log(`[AutoSync] Menunggu jadwal berikutnya: ${nextRunLabel(syncTime)}.`);
        }
      });

    return activeRun;
  };

  const scheduleNextTick = () => {
    if (closed) {
      return;
    }

    // Selaraskan ke awal menit berikutnya supaya HH:MM yang dicetak tepat.
    const delay = 60000 - (Date.now() % 60000);
    timer = setTimeout(tick, delay);
  };

  const tick = () => {
    timer = null;

    if (closed) {
      return;
    }

    const now = new Date();
    const minutes = formatClock(now).slice(0, 5);
    const runKey = `${isoDate(now)} ${minutes}`;

    if (minutes === scheduleMinutes) {
      if (running) {
        logger.log(`[${minutes}] Sync sebelumnya masih berjalan; jadwal ${syncTime} dilewati.`);
      } else if (lastRunKey === runKey) {
        logger.log(`[${minutes}] Sync ${syncTime} hari ini sudah dijalankan.`);
      } else {
        lastRunKey = runKey;
        logger.log(`[${minutes}] Jadwal sync ${syncTime} tiba.`);
        runOnce(`jadwal ${syncTime}`);
      }
    } else {
      // Detak tiap menit: cukup di console, tidak ditulis ke file log supaya
      // log harian tidak dipenuhi 1.440 baris "menunggu jadwal".
      console.log(`[${minutes}] Menunggu jadwal sync ${syncTime} (Ctrl+C untuk keluar).`);
    }

    scheduleNextTick();
  };

  const stop = async (signal) => {
    if (closed) {
      return;
    }

    closed = true;

    if (timer) {
      clearTimeout(timer);
      timer = null;
    }

    logger.log("");
    logger.log(`[AutoSync] ${signal} diterima, menghentikan auto sync ...`);

    if (activeRun) {
      logger.log("[AutoSync] Menunggu sync yang sedang berjalan selesai ...");
      await activeRun.catch(() => {});
    }

    await closePools().catch(() => {});
    logger.log("[AutoSync] Semua koneksi database sudah ditutup. Selesai.");
  };

  logger.log("");
  logger.log(
    `[AutoSync] Aktif. Database ${database}, sync harian jam ${syncTime}, Ctrl+C untuk keluar.`
  );

  const now = new Date();
  const startMinutes = formatClock(now).slice(0, 5);

  if (options.runNow) {
    lastRunKey = `${isoDate(now)} ${startMinutes}`;
    runOnce("--now");
  } else if (startMinutes === scheduleMinutes) {
    // Aplikasi dinyalakan tepat pada menit jadwal: jangan tunggu sampai besok.
    lastRunKey = `${isoDate(now)} ${startMinutes}`;
    runOnce(`jadwal ${syncTime}`);
  }

  scheduleNextTick();

  return { stop };
};

// ---------------------------------------------------------------------------
// Entry point: prompt database + jam, lalu jalan terus (atau --once untuk uji coba)
// ---------------------------------------------------------------------------
const main = async () => {
  const argv = process.argv.slice(2);
  const args = parseArgs(argv);

  if (hasAnyFlag(args, HELP_FLAGS)) {
    usage(0);
    return;
  }

  const wantsAuto =
    hasAnyFlag(args, PUSH_OPTION_FLAGS) ||
    PUSH_ARG_KEYS.some((key) => args[key] !== undefined) ||
    argv.length === 0;

  if (!wantsAuto) {
    logger.error("Opsi tidak dikenali.");
    usage(1);
    return;
  }

  const daysBack = parseDaysBack(args["days-back"] || args.daysBack, syncConfig.autoSyncDaysBack);

  if (daysBack === null) {
    logger.error("--days-back harus angka 0 atau lebih besar (contoh --days-back=1).");
    usage(1);
    return;
  }

  const options = {
    outletCode: args.outlet || args.outletCode,
    batchSize: args["batch-size"] || args.batchSize,
    daysBack,
    dryRun: isFlag(args["dry-run"] || args.dryRun),
    autoCommit: isFlag(args["auto-commit"] || args.autoCommit),
    override: isFlag(args.override),
    once: isFlag(args.once),
    runNow: isFlag(args.now) || isFlag(args["run-now"]) || isFlag(args.runNow)
  };

  let database = String(args.db || args.database || "").trim();
  let syncTime = normalizeTime(
    args.time || args["sync-time"] || args.syncTime || args.jam || ""
  );

  if (database && !isDatabaseName(database)) {
    logger.error("--db tidak valid (huruf/angka/underscore/titik/strip, tanpa spasi).");
    usage(1);
    return;
  }

  if (syncTime && !isTime(syncTime)) {
    logger.error("--time tidak valid. Pakai HH:MM:SS, contoh 20:00:00.");
    usage(1);
    return;
  }

  // Sesi baru: tulis pembuka + lokasi file log supaya operator tahu tempatnya.
  logger.log(`=== Auto sync dijalankan ${formatStamp(new Date())} ===`);
  logger.log(`Log file : ${logger.filePath()}`);

  if (!database || !syncTime) {
    logger.log("=== Auto sync EpixPOS ke server membership ===");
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

      if (database && !syncTime) {
        syncTime = await prompter.askUntilValid({
          label: "Jam sync harian (HH:MM:SS)",
          example: "20:00:00",
          fallback: defaultSyncTime(),
          hint: "HH:MM:SS format 24 jam, contoh 20:00:00",
          normalize: normalizeTime,
          validate: isTime
        });
      }
    } finally {
      prompter.close();
    }

    if (!database || !syncTime) {
      logger.log("Dibatalkan. Auto sync tidak dijalankan.");
      return;
    }
  }

  printPlan({ database, syncTime, options });

  if (options.once) {
    try {
      await runSyncCycle({ database, options, trigger: "--once" });
    } catch (error) {
      const message = error && error.message ? error.message : String(error);

      // Hari ini belum ada transaksi: bukan kegagalan, cukup dilaporkan.
      if (error && error.statusCode === 404 && /Tidak ada baris check/i.test(message)) {
        logger.log("[AutoSync] Tidak ada data check pada tanggal tersebut; tidak ada yang dikirim.");
      } else {
        throw error;
      }
    } finally {
      await closePools().catch(() => {});
    }

    return;
  }

  const autoSync = startAutoSync({ database, syncTime, options });

  const shutdown = (signal) => {
    autoSync
      .stop(signal)
      .catch((error) => logger.error(`[AutoSync] ${error.message}`))
      .finally(() => process.exit(0));
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
};

if (require.main === module) {
  main().catch(async (error) => {
    logger.error(`auto-sync failed: ${error.message}`);
    await closePools().catch(() => {});
    process.exitCode = 1;
  });
}

module.exports = {
  main,
  startAutoSync,
  runSyncCycle,
  buildRange,
  nextRunLabel,
  normalizeTime,
  isTime
};
