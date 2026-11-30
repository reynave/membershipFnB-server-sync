// Controller endpoint OP_MonthlyCheck.
const opMonthlyCheckService = require("../services/opMonthlyCheck.service");
const membershipSyncService = require("../services/membershipSync.service");
const { success } = require("../helpers/response");

const parseFlag = (value) => ["1", "true", "yes", "on"].includes(String(value || "").toLowerCase());

const list = async (req, res, next) => {
  try {
    const result = await opMonthlyCheckService.listRecent({
      database: req.params.db,
      startDate: req.query.startDate,
      endDate: req.query.endDate
    });

    return success(res, result);
  } catch (error) {
    return next(error);
  }
};

// Push check ke staging server membership (mitralink.com).
const push = async (req, res, next) => {
  try {
    const result = await membershipSyncService.pushChecks({
      database: req.params.db,
      startDate: req.query.startDate,
      endDate: req.query.endDate,
      outletCode: req.query.outlet,
      dryRun: parseFlag(req.query.dryRun),
      autoCommit: parseFlag(req.query.autoCommit),
      override: parseFlag(req.query.override),
      batchSize: req.query.batchSize
    });

    return success(res, result);
  } catch (error) {
    return next(error);
  }
};

module.exports = { list, push };

