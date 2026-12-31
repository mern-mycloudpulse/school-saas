const path = require("node:path");
const fs = require("node:fs/promises");
const crypto = require("node:crypto");
const express = require("express");
const { fail } = require("./util");
const { getSettings } = require("./settings");

const DIR = path.resolve(__dirname, "../../uploads");
const TYPES = [
  { mime: "application/pdf", ext: ".pdf", test: (b) => b.subarray(0, 5).toString() === "%PDF-" },
  { mime: "image/png", ext: ".png", test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: "image/jpeg", ext: ".jpg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
];

const rawFile = express.raw({ type: () => true, limit: "25mb" });

/** Saves an uploaded PDF, PNG or JPG. The type is read from the content, not the name. */
async function saveFile(req) {
  const { support } = await getSettings();
  const body = req.body;
  if (!Buffer.isBuffer(body) || !body.length) fail(400, "Choose a file first");
  if (body.length > support.attachmentMb * 1024 * 1024) fail(400, `The file is larger than ${support.attachmentMb} MB`);
  const type = TYPES.find((t) => t.test(body));
  if (!type) fail(400, "Only PDF, PNG and JPG files are allowed");
  const storedName = `${crypto.randomUUID()}${type.ext}`;
  await fs.mkdir(DIR, { recursive: true });
  await fs.writeFile(path.join(DIR, storedName), body);
  return { storedName, mime: type.mime, size: body.length, fileName: String(req.query.name ?? "file").replace(/[^\p{L}\p{N}. _-]/gu, "_").slice(0, 120) };
}

function sendFile(res, storedName, fileName) {
  if (!/^[0-9a-f-]{36}\.(pdf|png|jpg)$/.test(storedName ?? "")) fail(404, "File not found");
  res.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  return new Promise((resolve, reject) => {
    res.sendFile(path.join(DIR, storedName), { headers: { "Content-Disposition": `inline; filename="${encodeURIComponent(fileName ?? storedName)}"` } }, (e) => (e ? reject(e) : resolve()));
  });
}

module.exports = { rawFile, saveFile, sendFile };
