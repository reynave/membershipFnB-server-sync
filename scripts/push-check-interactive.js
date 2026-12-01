/**
 * Shortcut interaktif untuk push check EpixPOS.
 *
 * DEPRECATED: mode tanya sekarang ada di app.js — jalankan "node app.js"
 * (atau "npm run push:ask"). Script ini dibiarkan tetap jalan untuk kompatibilitas.
 *
 * Tanya nama database + tanggal mulai + tanggal akhir, lalu otomatis
 * memanggil service yang sama dengan scripts/push-check.js
 * (POST {MEMBERSHIP_BASE_URL}/api/v1/pos/checks).
 *
 * Script ini tidak mengubah code yang sudah ada; semua logika push tetap di
 * src/services/membershipSync.service.js.
 *
 * Usage:
 *   node scripts/push-check-interactive.js
 *   node scripts/push-check-interactive.js --db=GTL_GADING_SERPONG
 *   node scripts/push-check-interactive.js --db=GTL_GADING_SERPONG --start=2026-09-15 --end=2026-09-16 --dry-run
 */
// Lihat epicExport/BUILD-EXE.md: .env dibaca dari process.cwd() lewat src/config/loadEnv.js.
require("../src/config/loadEnv");

const readline = require("readline");
const syncConfig = require("../src/config/sync");
const { pushChecks } = require("../src/services/membershipSync.service");

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ENDPOINT = `${syncConfig.baseUrl}${syncConfig.checkPath}`;
const QUIT_WORDS = ["q", "quit", "exit", "batal"];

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

const isFlag = (value) =>
  ["1", "true", "yes", "on"].includes(String(value || "").toLowerCase());

const usage = () => {
  console.error(
    [
      "Usage: node scripts/push-check-interactive.js [options]",
      "",
      "Tanpa opsi: ditanya database, tanggal mulai, dan tanggal akhir.",
      "Kalau --db / --start / --end diisi, pertanyaan itu dilewati.",
      "",
      "Options:",
      "  --db=<database>    nama database EpicPOS (kalau diisi, tidak ditanya)",
      "  --start=<tanggal>  tanggal mulai YYYY-MM-DD (kalau diisi, tidak ditanya)",
      "  --end=<tanggal>    tanggal akhir YYYY-MM-DD (kalau diisi, tidak ditanya)",
      "  --outlet=<code>    outletCode (default: SYNC_OUTLET_CODE atau nama database)",
      "  --batch-size=<n>   baris per request (default: SYNC_BATCH_SIZE / 200)",
      "  --dry-run          hanya tampilkan payload contoh, tanpa request HTTP",
      "  --auto-commit      langsung commit ke transaction setelah staging",
      "  --override         paksa buat batch baru walau bill sama sudah pernah dikirim"
    ].join("\n")
  );
};

const pad2 = (value) => String(value).padStart(2, "0");

const todayIso = () => {
  const now = new Date();
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
};

// Menerima 2026/09/15 juga; selain YYYY-MM-DD ditolak.
const normalizeDateInput = (value) => String(value || "").trim().replace(/\//g, "-");

const isRealDate = (value) => {
  if (!DATE_PATTERN.test(value)) {
    return false;
  }

  const [year, month, day] = value.split("-").map(Number);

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

const isDatabaseName = (value) => /^[A-Za-z0-9_.-]{1,64}$/.test(value);

const createPrompter = () => {
  const interactive = Boolean(process.stdin.isTTY);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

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
  console.log("");
  console.log("--- Rencana push ---------------------------------");
  console.log(`Database   : ${database}`);
  console.log(`Outlet     : ${outletCode || database}`);
  console.log(`Rentang    : ${startDate} s/d ${endDate}`);
  console.log(`Tujuan     : POST ${ENDPOINT}`);
  console.log(`Dry run    : ${options.dryRun ? "ya (tidak ada request HTTP)" : "tidak"}`);
  console.log(`Auto commit: ${options.autoCommit ? "ya" : "tidak (admin yang commit)"}`);
  if (options.override) {
    console.log("Override   : ya (buat batch baru walau duplikat)");
  }
  if (options.batchSize) {
    console.log(`Batch size : ${options.batchSize}`);
  }
  console.log("--------------------------------------------------");
};

const main = async () => {
  const args = parseArgs(process.argv.slice(2));

  const options = {
    outletCode: args.outlet || args.outletCode,
    batchSize: args["batch-size"] || args.batchSize,
    dryRun: isFlag(args["dry-run"] || args.dryRun),
    autoCommit: isFlag(args["auto-commit"] || args.autoCommit),
    override: isFlag(args.override)
  };

  let database = String(args.db || args.database || "").trim();
  let startDate = normalizeDateInput(args.start || args.startDate);
  let endDate = normalizeDateInput(args.end || args.endDate);

  const needsPrompt = !database || !startDate || !endDate;

  if (!needsPrompt) {
    if (!isDatabaseName(database) || !isRealDate(startDate) || !isRealDate(endDate)) {
      console.error("Argumen tidak valid. --db tidak boleh kosong, tanggal harus YYYY-MM-DD.");
      usage();
      process.exitCode = 1;
      return;
    }

    if (startDate > endDate) {
      console.error(`--start (${startDate}) tidak boleh lebih besar dari --end (${endDate}).`);
      process.exitCode = 1;
      return;
    }
  }

  if (needsPrompt) {
    console.log("=== Push check EpixPOS ke staging membership ===");
    console.log(`Tujuan: POST ${ENDPOINT}`);
    console.log("Tekan Enter untuk memakai nilai dalam [ ], ketik q untuk batal.");
    console.log("");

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
        console.log(`  Tanggal akhir (${endDate}) lebih kecil dari tanggal mulai (${startDate}).`);
        // eslint-disable-next-line no-await-in-loop
        endDate = await prompter.askDate("Tanggal akhir", startDate);
      }
    } finally {
      prompter.close();
    }

    if (!database || !startDate || !endDate) {
      console.log("Dibatalkan. Tidak ada data yang dikirim.");
      return;
    }
  }

  printPlan({ database, outletCode: options.outletCode, startDate, endDate, options });

  const result = await pushChecks({
    database,
    startDate,
    endDate,
    outletCode: options.outletCode,
    dryRun: options.dryRun,
    autoCommit: options.autoCommit,
    override: options.override,
    batchSize: options.batchSize
  });

  console.log(JSON.stringify(result, null, 2));

  if (options.dryRun) {
    console.log("");
    console.log("Dry run selesai: tidak ada request HTTP. Jalankan tanpa --dry-run untuk mengirim.");
  } else if (Array.isArray(result.batches) && result.batches.some((batch) => batch.duplicate)) {
    console.log("");
    console.log("Ada batch duplikat (data sama sudah pernah dikirim). Pakai --override kalau mau paksa.");
  } else {
    console.log("");
    console.log("Selesai. Serahkan batchId ke admin untuk commit (lihat DOC.md bagian 5).");
  }
};

process.on("SIGINT", () => {
  console.log("\nDibatalkan.");
  process.exit(130);
});

main().catch((error) => {
  console.error(`push-check failed: ${error.message}`);
  process.exitCode = 1;
});

