// member.js
// Push member EpixPOS (SQL Server `Member`) ke server membership (mitralink.com).
//
// Tanpa staging: server hanya INSERT member yang belum ada (dicek per `id`),
// member yang sudah ada dilewati. Endpoint:
//   POST {MEMBERSHIP_BASE_URL}/api/admin/sync/epicPos/members   (x-api-key)
//
// Usage:
//   node member.js                                    tanya nama database, lalu push
//   node member.js --db=GTL_GADING_SERPONG            push seluruh member database itu
//   node member.js --db=GTL_GADING_SERPONG --dry-run  hanya tampilkan rencana + sample
//   node member.js --db=GTL_GADING_SERPONG --batch-size=100
//
// Logika push ada di src/services/memberSync.service.js (tidak diduplikasi).
// Lihat epicExport/BUILD-EXE.md: require("dotenv").config() langsung tidak dipakai,
// .env dibaca dari process.cwd() lewat src/config/loadEnv.js.
require("./src/config/loadEnv");

const readline = require("readline");
const syncConfig = require("./src/config/sync");
const { closePools } = require("./src/config/db");
const { pushMembers } = require("./src/services/memberSync.service");

const QUIT_WORDS = ["q", "quit", "exit", "batal"];
const HELP_FLAGS = ["help", "h", "usage"];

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
const isDatabaseName = (value) => /^[A-Za-z0-9_.-]{1,64}$/.test(String(value || ""));

const usage = (exitCode = 0) => {
  const lines = [
    "Usage:",
    "  node member.js                              tanya nama database, lalu push",
    "  node member.js --db=<database> [opsi]       push langsung (cron / Task Scheduler)",
    "",
    "Options:",
    "  --batch-size=<n>   baris per request (default: SYNC_MEMBER_BATCH_SIZE / 200, maks 500)",
    "  --dry-run          hanya tampilkan rencana + sample, tanpa request HTTP"
  ];

  (exitCode === 0 ? console.log : console.error)(lines.join("\n"));
  process.exitCode = exitCode;
};



// Prompt sederhana: Enter = pakai nilai [default], q = batal.
const askDatabase = (fallback) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const suffix = fallback ? ` [${fallback}]` : "";

  return new Promise((resolve) => {
    rl.question(`Nama database EpicPOS${suffix}: `, (answer) => {
      rl.close();

      const value = String(answer || "").trim() || fallback || "";

      if (QUIT_WORDS.includes(value.toLowerCase())) {
        resolve(null);
        return;
      }

      resolve(value);
    });
  });
};

const printPlan = ({ database, options }) => {
  console.log("");
  console.log("--- Rencana push member ---------------------------");
  console.log(`Database   : ${database}`);
  console.log(`Tujuan     : POST ${syncConfig.baseUrl}${syncConfig.memberPath}`);
  console.log(`Batch size : ${options.batchSize || syncConfig.memberBatchSize}`);
  console.log(`Dry run    : ${options.dryRun ? "ya (tidak ada request HTTP)" : "tidak"}`);
  console.log("--------------------------------------------------");
};

const main = async () => {
  const args = parseArgs(process.argv.slice(2));

  if (HELP_FLAGS.some((flag) => isFlag(args[flag]))) {
    usage(0);
    return;
  }

  const options = {
    batchSize: args["batch-size"] || args.batchSize,
    dryRun: isFlag(args["dry-run"] || args.dryRun)
  };

  let database = String(args.db || args.database || "").trim();

  if (database && !isDatabaseName(database)) {
    console.error("--db tidak valid (huruf/angka/underscore/titik/strip, tanpa spasi).");
    usage(1);
    return;
  }

  if (!database) {
    if (!process.stdin.isTTY) {
      console.error("--db wajib diisi saat dijalankan non-interaktif (cron / pipe).");
      usage(1);
      return;
    }

    console.log("=== Push member EpixPOS ke server membership ===");
    console.log(`Tujuan: POST ${syncConfig.baseUrl}${syncConfig.memberPath}`);
    console.log("Tekan Enter untuk memakai nilai dalam [ ], ketik q untuk batal.");
    console.log("");

    database = await askDatabase(syncConfig.outletCode);

    if (!database || !isDatabaseName(database)) {
      console.log("Dibatalkan. Tidak ada data yang dikirim.");
      return;
    }
  }

  printPlan({ database, options });

  try {
    const result = await pushMembers({
      database,
      batchSize: options.batchSize,
      dryRun: options.dryRun
    });

    console.log(JSON.stringify(result, null, 2));

    if (options.dryRun) {
      console.log("");
      console.log("Dry run selesai: tidak ada request HTTP. Jalankan tanpa --dry-run untuk mengirim.");
      return;
    }

    console.log("");
    console.log(
      `Selesai: ${result.totals.inserted} member baru, ` +
        `${result.totals.existing} sudah ada (dilewati), ` +
        `${result.totals.conflicted} bentrok, ${result.totals.invalid} tidak valid.`
    );
  } finally {
    await closePools().catch(() => {});
  }
};

process.on("SIGINT", () => {
  console.log("\nDibatalkan. Tidak ada data yang dikirim.");
  process.exit(130);
});

if (require.main === module) {
  main().catch((error) => {
    console.error(`push-member failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { main, parseArgs };
