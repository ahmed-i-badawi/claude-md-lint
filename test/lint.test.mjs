import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  estimateTokens,
  extractScriptReferences,
  formatReport,
  isLikelyPath,
  lintFile,
  lintWorkspace,
} from "../src/lint.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.join(__dirname, "..", "bin", "claude-md-lint.mjs");

function withTempRepo(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-md-lint-"));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("isLikelyPath identifies repo files and skips URLs, globs, and MIME types", () => {
  assert.equal(isLikelyPath("src/index.ts"), true);
  assert.equal(isLikelyPath("./scripts/deploy.sh"), true);
  assert.equal(isLikelyPath("docs/"), true);
  assert.equal(isLikelyPath("package.json"), true);
  assert.equal(isLikelyPath("src/app.ts:42"), true);

  assert.equal(isLikelyPath("https://example.com/docs"), false);
  assert.equal(isLikelyPath("application/json"), false);
  assert.equal(isLikelyPath("src/*.ts"), false);
  assert.equal(isLikelyPath("CI/CD"), false);
  assert.equal(isLikelyPath("example.com"), false);
  assert.equal(isLikelyPath("@acme/pkg"), false);
});

test("extractScriptReferences parses npm, pnpm, yarn, and bun commands", () => {
  assert.deepEqual(
    extractScriptReferences("npm run lint && npm test && pnpm typecheck && yarn build && bun run dev"),
    [
      { packageManager: "npm", scriptName: "lint", raw: "npm run lint" },
      { packageManager: "npm", scriptName: "test", raw: "npm test" },
      { packageManager: "pnpm", scriptName: "typecheck", raw: "pnpm typecheck" },
      { packageManager: "yarn", scriptName: "build", raw: "yarn build" },
      { packageManager: "bun", scriptName: "dev", raw: "bun run dev" },
    ],
  );
  assert.deepEqual(extractScriptReferences("pnpm install --frozen-lockfile"), []);
});

test("lintFile passes when all paths and scripts exist within token budget", () => {
  withTempRepo((dir) => {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "app.js"), "export {};\n");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ scripts: { test: "node --test", lint: "eslint ." } }),
    );
    const mdPath = path.join(dir, "CLAUDE.md");
    fs.writeFileSync(
      mdPath,
      "# Project\n\nEdit `src/app.js`.\n\nRun `npm test` and `npm run lint`.\n",
    );

    const res = lintFile(mdPath, { rootDir: dir, maxTokens: 500 });
    assert.equal(res.issues.length, 0);
    assert.ok(res.tokens > 0);
  });
});

test("lintFile flags dead backtick paths outside fenced blocks", () => {
  withTempRepo((dir) => {
    const mdPath = path.join(dir, "AGENTS.md");
    fs.writeFileSync(
      mdPath,
      [
        "See `src/missing.ts` and `./scripts/nope.sh`.",
        "```bash",
        "echo `ignored/inside/fence.ts`",
        "```",
      ].join("\n"),
    );

    const res = lintFile(mdPath, { rootDir: dir });
    assert.equal(res.issues.length, 2);
    assert.equal(res.issues[0].rule, "dead-path");
    assert.match(res.issues[0].message, /src\/missing\.ts/);
    assert.equal(res.issues[1].rule, "dead-path");
    assert.match(res.issues[1].message, /\.\/scripts\/nope\.sh/);
  });
});

test("lintFile flags broken package.json scripts in inline code and shell fences", () => {
  withTempRepo((dir) => {
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ scripts: { test: "node --test" } }),
    );
    const mdPath = path.join(dir, "CLAUDE.md");
    fs.writeFileSync(
      mdPath,
      [
        "Run `npm run typecheck` before pushing.",
        "```sh",
        "pnpm build",
        "npm test",
        "```",
      ].join("\n"),
    );

    const res = lintFile(mdPath, { rootDir: dir });
    assert.equal(res.issues.length, 2);
    assert.equal(res.issues[0].rule, "broken-script");
    assert.match(res.issues[0].message, /typecheck/);
    assert.equal(res.issues[1].rule, "broken-script");
    assert.match(res.issues[1].message, /build/);
  });
});

test("lintFile enforces max-tokens budget", () => {
  withTempRepo((dir) => {
    const mdPath = path.join(dir, "CLAUDE.md");
    const content = "a".repeat(800);
    fs.writeFileSync(mdPath, content);

    assert.equal(estimateTokens(content), 200);
    const failing = lintFile(mdPath, { rootDir: dir, maxTokens: 100 });
    assert.equal(failing.issues.length, 1);
    assert.equal(failing.issues[0].rule, "token-budget");

    const disabled = lintFile(mdPath, { rootDir: dir, maxTokens: 0 });
    assert.equal(disabled.issues.length, 0);
  });
});

test("lintWorkspace discovers nested instruction files and skips node_modules", () => {
  withTempRepo((dir) => {
    fs.mkdirSync(path.join(dir, "packages", "api"), { recursive: true });
    fs.mkdirSync(path.join(dir, "node_modules", "pkg"), { recursive: true });
    fs.writeFileSync(path.join(dir, "CLAUDE.md"), "# Root\n");
    fs.writeFileSync(path.join(dir, "packages", "api", "AGENTS.md"), "# API\n");
    fs.writeFileSync(path.join(dir, "node_modules", "pkg", "CLAUDE.md"), "Dead `nope.js`\n");

    const report = lintWorkspace({ rootDir: dir });
    assert.equal(report.summary.filesScanned, 2);
    assert.equal(report.summary.errors, 0);

    const gh = formatReport(report, "github");
    assert.equal(gh, "");
  });
});

test("CLI exits 1 on lint error and emits github annotations", () => {
  withTempRepo((dir) => {
    fs.writeFileSync(path.join(dir, "CLAUDE.md"), "Check `missing/file.go`.\n");
    let failed = false;
    try {
      execFileSync(process.execPath, [BIN_PATH, "--root", dir, "--format=github"], {
        encoding: "utf8",
      });
    } catch (err) {
      failed = true;
      assert.equal(err.status, 1);
      assert.match(err.stdout, /::error file=CLAUDE\.md,line=1,col=7::\[dead-path\]/);
    }
    assert.equal(failed, true);
  });
});

test("formatReport emits ::error and ::warning annotations for github format", () => {
  const sampleReport = {
    files: [
      {
        file: "docs/AGENTS.md",
        tokens: 120,
        issues: [
          {
            rule: "dead-path",
            severity: "error",
            line: 3,
            column: 5,
            message: 'Backtick path "src/missing.ts" does not exist',
          },
          {
            rule: "custom-check",
            severity: "warning",
            line: 8,
            column: 1,
            message: "Line 1\nLine 2 (100%)",
          },
        ],
      },
    ],
    summary: { filesScanned: 1, errors: 1 },
  };

  const out = formatReport(sampleReport, "github");
  assert.equal(
    out,
    [
      '::error file=docs/AGENTS.md,line=3,col=5::[dead-path] Backtick path "src/missing.ts" does not exist',
      "::warning file=docs/AGENTS.md,line=8,col=1::[custom-check] Line 1%0ALine 2 (100%25)",
    ].join("\n"),
  );
});

test("CLI --ignore-path excludes matching prefixes and globs", () => {
  withTempRepo((dir) => {
    fs.mkdirSync(path.join(dir, "packages", "legacy"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "CLAUDE.md"),
      "Ignore `tmp/generated.json` and `docs/examples/demo.ts`.\n",
    );
    fs.writeFileSync(
      path.join(dir, "packages", "legacy", "AGENTS.md"),
      "Broken `dead/legacy.ts`.\n",
    );

    const out = execFileSync(
      process.execPath,
      [
        BIN_PATH,
        "--root",
        dir,
        "--ignore-path",
        "packages/legacy/",
        "--ignore-path=tmp/*.json",
        "--ignore-path",
        "docs/examples",
        "--format=json",
      ],
      { encoding: "utf8" },
    );
    const report = JSON.parse(out);
    assert.equal(report.summary.filesScanned, 1);
    assert.equal(report.summary.errors, 0);
  });
});
