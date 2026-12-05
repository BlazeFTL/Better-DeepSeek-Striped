import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const override = (process.argv[2] || "").trim().replace(/^v/i, "");
const dryRun = process.argv.includes("--dry-run");

const read = (p) => readFileSync(resolve(root, p), "utf8");
const write = (p, s) => !dryRun && writeFileSync(resolve(root, p), s);

function bump(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!m) throw new Error(`Invalid version: ${version}`);
  let [major, minor, patch] = m.slice(1).map(Number);
  patch += 1;
  if (patch > 9) {
    patch = 0;
    minor += 1;
  }
  if (minor > 9) {
    minor = 0;
    major += 1;
  }
  return `${major}.${minor}.${patch}`;
}

function editJson(path, edit) {
  const raw = read(path);
  const data = JSON.parse(raw);
  edit(data);
  write(path, JSON.stringify(data, null, 2) + (raw.endsWith("\n") ? "\n" : ""));
}

const pkg = JSON.parse(read("package.json"));
let next;
if (override) {
  if (!/^\d+\.\d+\.\d+$/.test(override)) {
    throw new Error(`Invalid version override: ${override}`);
  }
  next = override;
} else {
  next = bump(pkg.version);
}

editJson("package.json", (d) => {
  d.version = next;
});
editJson("package-lock.json", (d) => {
  d.version = next;
  if (d.packages?.[""]) d.packages[""].version = next;
});
editJson("static/manifest.json", (d) => {
  d.version = next;
});

const gradlePath = "android/app/build.gradle.kts";
let gradle = read(gradlePath);
const codeMatch = /versionCode\s*=\s*(\d+)/.exec(gradle);
if (!codeMatch || !/versionName\s*=\s*"[^"]*"/.test(gradle)) {
  throw new Error("versionCode/versionName not found in build.gradle.kts");
}
gradle = gradle
  .replace(/versionCode\s*=\s*\d+/, `versionCode = ${Number(codeMatch[1]) + 1}`)
  .replace(/versionName\s*=\s*"[^"]*"/, `versionName = "${next}"`);
write(gradlePath, gradle);

process.stdout.write(next + "\n");
