#!/usr/bin/env node
// Builds the CLI tarball served at /cli/siro.tgz. The .tgz files are gitignored, so a deploy from a clean checkout
// would otherwise drop them. Runs first in `npm run deploy` and stops it if anything is missing.
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const at = (p) => new URL(`../${p}`, import.meta.url);
const run = (cmd) => execSync(cmd, { cwd: at("cli/"), stdio: "inherit" });

mkdirSync(at("public/cli/"), { recursive: true });
run("npm ci --no-audit --no-fund");
run("npm run pack:site");
const { version } = JSON.parse(readFileSync(at("public/cli/latest.json"), "utf8"));
copyFileSync(at(`public/cli/siroagent-${version}.tgz`), at("public/cli/siro.tgz"));
const sum = createHash("sha256").update(readFileSync(at("public/cli/siro.tgz"))).digest("hex");
writeFileSync(at("public/cli/siro.tgz.sha256"), `${sum}  siro.tgz\n`);
console.log(`packed CLI ${version}`);
