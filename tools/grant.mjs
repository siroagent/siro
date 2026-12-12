#!/usr/bin/env node
// Gives a wallet free runs on Siro, or shows what it has left. Writes to the live D1 through wrangler.
//   node tools/grant.mjs 0xADDRESS --call 10 --image 3 --video 1   (sets the totals; runs already used are kept)
//   node tools/grant.mjs 0xADDRESS                                 (shows the grant)
import { execFileSync } from "node:child_process";
const [addr, ...rest] = process.argv.slice(2);
if (!/^0x[0-9a-fA-F]{40}$/.test(addr ?? "")) { console.error("usage: node tools/grant.mjs 0xADDRESS [--call N] [--image N] [--video N]"); process.exit(1); }
const a = addr.toLowerCase();
const d1 = (sql) => JSON.parse(execFileSync("npx", ["wrangler", "d1", "execute", "siro", "--remote", "--json", "--command", sql], { encoding: "utf8" }))[0].results;
const now = Math.floor(Date.now() / 1000);
for (let i = 0; i < rest.length; i += 2) {
  const kind = rest[i].replace(/^--/, ""), n = Number(rest[i + 1]);
  if (!["call", "image", "video"].includes(kind) || !Number.isInteger(n) || n < 0 || n > 100) { console.error(`bad option ${rest[i]} ${rest[i + 1]}`); process.exit(1); }
  d1(`INSERT INTO grants (address, kind, total, used, created_at) VALUES ('${a}', '${kind}', ${n}, 0, ${now}) ON CONFLICT (address, kind) DO UPDATE SET total = ${n}`);
}
console.table(d1(`SELECT kind, total, used, total - used AS left FROM grants WHERE address = '${a}' ORDER BY kind`));
