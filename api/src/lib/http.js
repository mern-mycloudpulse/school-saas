const express = require("express");
const prisma = require("../config/prisma");
const { audit } = require("./audit");
const { toCsv, fail } = require("./util");

/** Router whose handlers can simply return the answer. */
function router() {
  const r = express.Router();
  for (const method of ["get", "post", "put", "patch", "delete"]) {
    const original = r[method].bind(r);
    r[method] = (path, ...fns) => {
      const last = fns.pop();
      return original(path, ...fns, async (req, res) => {
        const out = await last(req, res);
        if (!res.headersSent) res.json(out ?? { ok: true });
      });
    };
  }
  return r;
}

/** Sends rows as a CSV file (opens in Excel) and records the export. */
async function sendCsv(req, res, name, rows) {
  if (!req.actor.can("reports.export") && !req.actor.can("billing.manage")) fail(403, "You cannot export data");
  const { format, page, size, ...filters } = req.query;
  await prisma.exportLog.create({ data: { name, filters, rows: rows.length, user: req.actor.name, userId: req.actor.id } });
  await audit(req.actor, { action: "export", entity: name, after: { filters, rows: rows.length } });
  res.set({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.csv"` }).send(toCsv(rows));
}

module.exports = { router, sendCsv };
