import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = new URL("..", import.meta.url).pathname;
const REGISTRY_PATH = join(ROOT, "golden-paths.json");
const LOCK_PATH = join(ROOT, "verify/tla/spec-drift.lock.json");

function sha256File(relPath) {
  const full = join(ROOT, relPath);
  if (!existsSync(full)) return null;
  return createHash("sha256").update(readFileSync(full)).digest("hex");
}

function buildLock(registry) {
  const specs = {};
  for (const gp of registry.paths) {
    const bindings = {};
    for (const file of gp.specBindings) {
      const digest = sha256File(file);
      if (!digest) throw new Error(`Missing spec binding file: ${file} (path ${gp.id})`);
      bindings[file] = digest;
    }
    const specHash = sha256File(gp.spec);
    const mutantHash = sha256File(gp.mutant);
    if (!specHash) throw new Error(`Missing TLA+ spec: ${gp.spec} (path ${gp.id})`);
    if (!mutantHash) throw new Error(`Missing TLA+ mutant: ${gp.mutant} (path ${gp.id})`);
    specs[gp.id] = {
      spec: gp.spec,
      specSha256: specHash,
      mutant: gp.mutant,
      mutantSha256: mutantHash,
      bindings,
    };
  }
  return { version: 1, specs };
}

function changedFilesFromBase(baseRef) {
  try {
    const out = execFileSync("git", ["diff", "--name-only", `${baseRef}...HEAD`], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return new Set(out.split("\n").map((s) => s.trim()).filter(Boolean));
  } catch {
    return new Set();
  }
}

const registry = JSON.parse(readFileSync(REGISTRY_PATH, "utf8"));

if (process.argv.includes("--write")) {
  const lock = buildLock(registry);
  writeFileSync(LOCK_PATH, `${JSON.stringify(lock, null, 2)}\n`);
  console.log(`spec-drift: wrote lock for ${Object.keys(lock.specs).length} golden-path specs to verify/tla/spec-drift.lock.json`);
  process.exit(0);
}

if (!existsSync(LOCK_PATH)) {
  console.error("FAIL spec-drift: verify/tla/spec-drift.lock.json is missing. Fix: run `node scripts/verify-spec-drift.mjs --write` after verifying TLA+ specs.");
  process.exit(1);
}

const recorded = JSON.parse(readFileSync(LOCK_PATH, "utf8"));
const current = buildLock(registry);
const failures = [];

for (const gp of registry.paths) {
  const prev = recorded.specs?.[gp.id];
  const next = current.specs[gp.id];
  if (!prev) {
    failures.push(`Path "${gp.id}" is missing from verify/tla/spec-drift.lock.json. Fix: update ${gp.spec} and run \`node scripts/verify-spec-drift.mjs --write\`.`);
    continue;
  }
  if (prev.specSha256 !== next.specSha256) {
    failures.push(`Spec ${gp.spec} changed without updating verify/tla/spec-drift.lock.json. Fix: run \`npm run verify:tla && node scripts/verify-spec-drift.mjs --write\`.`);
  }
  if (prev.mutantSha256 !== next.mutantSha256) {
    failures.push(`Mutant ${gp.mutant} changed without updating verify/tla/spec-drift.lock.json. Fix: run \`npm run verify:tla && node scripts/verify-spec-drift.mjs --write\`.`);
  }
  for (const [file, digest] of Object.entries(next.bindings)) {
    if (prev.bindings?.[file] !== digest) {
      failures.push(`Drift lock tripped: ${file} changed while ${gp.spec} lock is stale. Fix: verify/update ${gp.spec}, run \`npm run verify:tla\`, then run \`node scripts/verify-spec-drift.mjs --write\`.`);
    }
  }
}

const baseIdx = process.argv.indexOf("--base");
if (baseIdx >= 0 && process.argv[baseIdx + 1]) {
  const changed = changedFilesFromBase(process.argv[baseIdx + 1]);
  for (const gp of registry.paths) {
    const touchedBindings = gp.specBindings.filter((f) => changed.has(f));
    if (touchedBindings.length > 0 && !changed.has(gp.spec)) {
      failures.push(
        `PR drift lock: ${touchedBindings.join(", ")} changed without a matching update to ${gp.spec}. Fix: review and update ${gp.spec} (or record spec parity) and re-run \`npm run verify:tla\`.`,
      );
    }
  }
}

if (failures.length > 0) {
  for (const msg of failures) console.error(`FAIL ${msg}`);
  process.exit(1);
}

console.log(`spec-drift: OK (${registry.paths.length} specs and ${Object.values(current.specs).reduce((n, s) => n + Object.keys(s.bindings).length, 0)} modeled source files match lock)`);
