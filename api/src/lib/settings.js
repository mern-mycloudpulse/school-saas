const prisma = require("../config/prisma");
const { SETTINGS } = require("../data/defaults");

let cache = { at: 0, values: null };

// Settings are read on almost every request, so they are kept for 30 seconds.
async function getSettings() {
  if (cache.values && Date.now() - cache.at < 30_000) return cache.values;
  const rows = await prisma.setting.findMany();
  const saved = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const values = {};
  for (const [key, value] of Object.entries(SETTINGS)) values[key] = { ...value, ...saved[key] };
  cache = { at: Date.now(), values };
  return values;
}
const clearSettings = () => { cache = { at: 0, values: null }; };

module.exports = { getSettings, clearSettings };
