// Kumpulan route yang di-mount di /api.
const express = require("express");
const opMonthlyCheckController = require("../controllers/opMonthlyCheck.controller");

const router = express.Router();

// GET /api
router.get("/", (_req, res) => {
  res.json({
    success: true,
    message: "SQL Server read-only API",
    endpoints: {
      check: "GET /api/{db_name}/check?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD",
      pushCheck:
        "POST /api/{db_name}/check/push?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD&outlet=OUTLET&dryRun=1"
    }
  });
});

// GET /api/:db/check?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
router.get("/:db/check", opMonthlyCheckController.list);

// POST /api/:db/check/push?startDate=&endDate=&outlet=&dryRun=&autoCommit=&override=
// Kirim check ke staging server membership (butuh MEMBERSHIP_SYNC_API_KEY).
router.post("/:db/check/push", opMonthlyCheckController.push);


module.exports = router;
