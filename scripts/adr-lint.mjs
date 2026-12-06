import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const REGISTRY = JSON.parse(readFileSync(join(ROOT, "golden-paths.json"), "utf8"));

const failures = [];

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".git" || entry === "dist") continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const DISABLE_PATTERNS = [
  { re: /@ts-ignore\b/, name: "@ts-ignore" },
  { re: /@ts-nocheck\b/, name: "@ts-nocheck" },
  { re: /@ts-expect-error\b/, name: "@ts-expect-error" },
  { re: /eslint-disable\b/, name: "eslint-disable" },
  { re: /biome-ignore\b/, name: "biome-ignore" },
  { re: /oxlint-disable\b/, name: "oxlint-disable" },
  { re: /ast-grep-ignore\b/, name: "ast-grep-ignore" },
];

const SKIP_TEST_PATTERNS = [
  { re: /\b(?:test|it|describe)\.(?:skip|only)\s*\(/, name: ".skip() / .only()" },
  { re: /\{\s*(?:skip|only)\s*:\s*true\b/, name: "{ skip: true } / { only: true }" },
];

const CODE_EXT = /\.(?:ts|tsx|mts|js|mjs|svelte)$/;
const TEST_FILE = /\.test\.(?:ts|tsx|mjs|js)$/;

for (const dir of ["src", "verify"]) {
  for (const full of walk(join(ROOT, dir))) {
    const rel = relative(ROOT, full);
    if (!CODE_EXT.test(rel)) continue;
    if (rel.startsWith("src/spore/vendor/")) continue;
    const text = readFileSync(full, "utf8");
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const pat of DISABLE_PATTERNS) {
        if (pat.re.test(line)) {
          failures.push(
            `ADR-0004 [${rel}:${i + 1}]: Forbidden suppression directive (${pat.name}). Fix: resolve the underlying type or lint issue cleanly.`,
          );
        }
      }
      if (TEST_FILE.test(rel)) {
        for (const pat of SKIP_TEST_PATTERNS) {
          if (pat.re.test(line)) {
            failures.push(
              `ADR-0004 [${rel}:${i + 1}]: Forbidden skipped/focused test (${pat.name}). Fix: enable the test and make it pass.`,
            );
          }
        }
      }
    }
  }
}

const ciPath = join(ROOT, ".github/workflows/check.yml");
if (!existsSync(ciPath)) {
  failures.push("ADR-0004: .github/workflows/check.yml is missing. Fix: restore CI workflow.");
} else {
  const ci = readFileSync(ciPath, "utf8");
  const requiredCiSteps = [
    "verify:public",
    "verify:golden-paths",
    "npm run check",
    "verify:legacy-surface",
  ];
  for (const req of requiredCiSteps) {
    if (!ci.includes(req)) {
      failures.push(`ADR-0004 [.github/workflows/check.yml]: Missing required CI check "${req}". Fix: keep all mandatory checks enabled in CI.`);
    }
  }
  if (/--no-verify|--skip-checks/.test(ci)) {
    failures.push("ADR-0004 [.github/workflows/check.yml]: Forbidden bypass flag (--no-verify / --skip-checks). Fix: remove bypass flags.");
  }
  if (/verify:(?:golden-paths|public|tla)[^\n]*\|\|\s*true/.test(ci)) {
    failures.push("ADR-0004 [.github/workflows/check.yml]: Verification step swallowed with '|| true'. Fix: remove '|| true' so failures block merge.");
  }
}

const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
for (const [name, cmd] of Object.entries(pkg.scripts || {})) {
  if (/--no-verify/.test(String(cmd))) {
    failures.push(`ADR-0004 [package.json#scripts.${name}]: Forbidden --no-verify flag. Fix: remove --no-verify.`);
  }
}

const codeownersPath = join(ROOT, ".github/CODEOWNERS");
if (!existsSync(codeownersPath)) {
  failures.push("ADR-0004: .github/CODEOWNERS is missing. Fix: protect guard configs and workflows via CODEOWNERS.");
} else {
  const codeowners = readFileSync(codeownersPath, "utf8");
  for (const req of ["golden-paths.json", "scripts/adr-lint.mjs", ".github/workflows/check.yml", "verify/tla/"]) {
    if (!codeowners.includes(req)) {
      failures.push(`ADR-0004 [.github/CODEOWNERS]: Protected guard path "${req}" must be listed in CODEOWNERS.`);
    }
  }
}

for (const gp of REGISTRY.paths) {
  for (const f of [gp.spec, gp.mutant, gp.e2eTest, gp.fuzzTest, ...gp.specBindings, ...gp.unitTests]) {
    if (!existsSync(join(ROOT, f))) {
      failures.push(`ADR-0002 [golden-paths.json#${gp.id}]: Missing registered file "${f}". Fix: restore the file or update golden-paths.json with a verified replacement.`);
    }
  }
}

if (existsSync(join(ROOT, "src/ui/artifact-board.ts"))) {
  failures.push("ADR-0001: Legacy duplicate owner src/ui/artifact-board.ts reintroduced. Fix: use src/canvas-board.ts and src/ui/artifact-drawer-layout.ts.");
}

const sgCheck = spawnSync("ast-grep", ["--version"], { stdio: "ignore" });
if (sgCheck.status === 0) {
  const scan = spawnSync("ast-grep", ["scan", "-c", "ast-grep/sgconfig.yml"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  if (scan.status !== 0) {
    failures.push(`ADR-0004 [ast-grep]: Structural lint rule failed:\n${(scan.stdout || "") + (scan.stderr || "")}`.trim());
  }
} else {
  try {
    execFileSync("sg", ["--version"], { stdio: "ignore" });
    const scan = spawnSync("sg", ["scan", "-c", "ast-grep/sgconfig.yml"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    if (scan.status !== 0) {
      failures.push(`ADR-0004 [ast-grep]: Structural lint rule failed:\n${(scan.stdout || "") + (scan.stderr || "")}`.trim());
    }
  } catch {
    if (process.env.CI) {
      failures.push("ADR-0004 [CI]: ast-grep binary is missing in CI. Fix: install @ast-grep/cli in the CI workflow.");
    }
  }
}

if (failures.length > 0) {
  for (const msg of failures) console.error(`FAIL ${msg}`);
  process.exit(1);
}

console.log(`adr-lint: OK (${REGISTRY.paths.length} golden paths, AST rules, zero disables, zero skips, guards intact)`);
