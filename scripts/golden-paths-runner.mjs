import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const REGISTRY = JSON.parse(readFileSync(join(ROOT, "golden-paths.json"), "utf8"));

function matchPattern(filePath, pattern) {
  if (pattern.endsWith("/**")) {
    return filePath.startsWith(pattern.slice(0, -2));
  }
  if (pattern.includes("*")) {
    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*");
    return new RegExp(`^${escaped}$`).test(filePath);
  }
  return filePath === pattern;
}

export function resolveAffectedPaths(changedFiles, registry = REGISTRY) {
  const files = [...new Set(changedFiles.map((f) => f.trim()).filter(Boolean))];
  const coreTouched = files.some(
    (f) =>
      registry.coreFiles.some((p) => matchPattern(f, p)) ||
      registry.protectedGuardFiles.some((p) => matchPattern(f, p)),
  );
  if (coreTouched) {
    return {
      mode: "full",
      reason: "core-or-guard-change",
      paths: registry.paths,
      changedFiles: files,
    };
  }
  const matched = registry.paths.filter((gp) =>
    files.some(
      (f) =>
        gp.ownerFiles.some((p) => matchPattern(f, p)) ||
        gp.specBindings.some((p) => matchPattern(f, p)) ||
        f === gp.spec ||
        f === gp.mutant ||
        gp.unitTests.includes(f) ||
        f === gp.e2eTest ||
        f === gp.fuzzTest,
    ),
  );
  if (matched.length === 0) {
    return { mode: "none", reason: "no-golden-path-touched", paths: [], changedFiles: files };
  }
  return { mode: "selective", reason: "matched-paths", paths: matched, changedFiles: files };
}

function readChangedFilesFromGit(baseRef) {
  const args = baseRef ? ["diff", "--name-only", `${baseRef}...HEAD`] : ["status", "--porcelain"];
  const out = execFileSync("git", args, { cwd: ROOT, encoding: "utf8" });
  if (baseRef) {
    return out.split("\n").map((s) => s.trim()).filter(Boolean);
  }
  return out
    .split("\n")
    .filter((line) => line.length > 3)
    .map((line) => line.slice(3).trim().replace(/^.* -> /, ""));
}

function runCmd(cmd, args, label) {
  const res = spawnSync(cmd, args, { cwd: ROOT, stdio: "inherit" });
  if (res.status !== 0) {
    console.error(`FAIL [${label}]: ${cmd} ${args.join(" ")}`);
    process.exit(res.status ?? 1);
  }
}

function hasTlcRuntime() {
  const jar = process.env.TLA2TOOLS || join(process.env.HOME || "", "cloudflare/.context/tla/tla2tools.jar");
  const fallbackJar = "/tmp/tla2tools.jar";
  return existsSync(jar) || existsSync(fallbackJar);
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const runAll = process.argv.includes("--all");
  const planOnly = process.argv.includes("--plan");
  const baseIdx = process.argv.indexOf("--base");
  const baseRef = baseIdx >= 0 ? process.argv[baseIdx + 1] : null;
  const filesIdx = process.argv.indexOf("--files");
  const explicitFiles = filesIdx >= 0 ? (process.argv[filesIdx + 1] || "").split(",").filter(Boolean) : null;

  const plan = runAll
    ? { mode: "full", reason: "explicit-all", paths: REGISTRY.paths, changedFiles: [] }
    : resolveAffectedPaths(explicitFiles ?? readChangedFilesFromGit(baseRef));

  if (planOnly) {
    console.log(JSON.stringify({ mode: plan.mode, reason: plan.reason, pathIds: plan.paths.map((p) => p.id) }, null, 2));
    process.exit(0);
  }

  console.log(`[golden-paths] mode=${plan.mode} reason=${plan.reason} paths=${plan.paths.map((p) => p.id).join(",") || "none"}`);

  runCmd("node", ["scripts/adr-lint.mjs"], "adr-lint");
  runCmd("node", ["scripts/verify-spec-drift.mjs"], "spec-drift");
  runCmd("node", ["scripts/fsm-audit.mjs"], "fsm-audit");
  runCmd("node", ["scripts/domain-coverage.mjs", "--strict"], "domain-coverage");

  if (plan.mode === "none") {
    console.log("[golden-paths] No golden paths touched; fast guard pass complete.");
    process.exit(0);
  }

  const unitTests = [...new Set(plan.paths.flatMap((gp) => gp.unitTests))].filter((f) => existsSync(join(ROOT, f)));
  if (unitTests.length > 0) {
    runCmd(
      "node",
      ["--import", "./scripts/cloudflare-test-loader.mjs", "--import", "tsx", "--test", ...unitTests],
      "golden-path-unit-tests",
    );
  }

  const e2eArgs =
    plan.mode === "full"
      ? ["src/golden-paths/golden-paths-e2e.test.ts"]
      : ["--test-name-pattern", plan.paths.map((p) => p.e2eFilter).join("|"), "src/golden-paths/golden-paths-e2e.test.ts"];
  runCmd("node", ["--import", "./scripts/cloudflare-test-loader.mjs", "--import", "tsx", "--test", ...e2eArgs], "golden-path-e2e");

  runCmd(
    "node",
    ["--import", "./scripts/cloudflare-test-loader.mjs", "--import", "tsx", "--test", "src/golden-paths/boundary-fuzz.test.ts"],
    "boundary-fuzz",
  );

  if (hasTlcRuntime()) {
    if (plan.mode === "full") {
      runCmd("sh", ["verify/tla/run.sh", "--all"], "tla-specs-and-mutants");
    } else {
      const specNames = plan.paths.map((gp) => gp.spec.replace(/^verify\/tla\//, "").replace(/\.tla$/, ""));
      runCmd("sh", ["verify/tla/run.sh", ...specNames], "tla-selective-specs");
    }
  } else {
    console.error("FAIL [tla]: tla2tools.jar not found. Set TLA2TOOLS or download tla2tools.jar to /tmp/tla2tools.jar.");
    process.exit(1);
  }

  console.log(`[golden-paths] PASS (${plan.paths.length} golden path(s) verified)`);
}
