/**
 * Push check EpixPOS (OP_MonthlyCheck) ke staging server membership tanpa
 * lewat HTTP API epicExport. Cocok untuk cron / Task Scheduler.
 *
 * DEPRECATED: logika ini sudah dipindah ke app.js. Pakai:
 *   node app.js --db=GTL_GADING_SERPONG --start=2026-09-15 --end=2026-09-15
 * Script ini dibiarkan tetap jalan untuk kompatibilitas.
 *
 * Usage:
 *   node scripts/push-check.js --db=GTL_GADING_SERPONG --start=2026-09-15 --end=2026-09-15
 *   node scripts/push-check.js --db=GTL_GADING_SERPONG --start=2026-09-15 --end=2026-09-15 --dry-run
 *   node scripts/push-check.js --db=GTL_GADING_SERPONG --start=2026-09-15 --end=2026-09-15 --auto-commit
 */
// Lihat epicExport/BUILD-EXE.md: .env dibaca dari process.cwd() lewat src/config/loadEnv.js.
require("../src/config/loadEnv");

const { pushChecks } = require("../src/services/membershipSync.service");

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

const usage = () => {
  console.error(
    [
      "Usage: node scripts/push-check.js --db=<database> --start=YYYY-MM-DD --end=YYYY-MM-DD [options]",
      "",
      "Options:",
      "  --outlet=<code>    outletCode (default: SYNC_OUTLET_CODE atau nama database)",
      "  --batch-size=<n>   baris per request (default: SYNC_BATCH_SIZE / 200)",
      "  --dry-run          hanya tampilkan payload contoh, tanpa request HTTP",
      "  --auto-commit      langsung commit ke transaction setelah staging",
      "  --override         paksa buat batch baru walau bill sama sudah pernah dikirim"
    ].join("\n")
  );
};

const main = async () => {
  const args = parseArgs(process.argv.slice(2));
  const database = args.db || args.database;
  const startDate = args.start || args.startDate;
  const endDate = args.end || args.endDate;

  if (!database || !startDate || !endDate) {
    usage();
    process.exitCode = 1;
    return;
  }

  const result = await pushChecks({
    database,
    startDate,
    endDate,
    outletCode: args.outlet || args.outletCode,
    dryRun: isFlag(args["dry-run"] || args.dryRun),
    autoCommit: isFlag(args["auto-commit"] || args.autoCommit),
    override: isFlag(args.override),
    batchSize: args["batch-size"] || args.batchSize
  });

  console.log(JSON.stringify(result, null, 2));
};

main().catch((error) => {
  console.error(`push-check failed: ${error.message}`);
  process.exitCode = 1;
});
