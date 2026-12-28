#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_MAX_TOKENS, formatReport, lintWorkspace } from "../src/lint.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));

function printHelp() {
  console.log(`claude-md-lint v${pkg.version}

Lint CLAUDE.md and AGENTS.md files for dead backtick paths, missing package.json scripts, and token bloat.

Usage:
  claude-md-lint [options] [files...]

Options:
  --root <dir>          Repository root to scan (default: current directory)
  --max-tokens <n>      Max estimated tokens per file, 0 disables (default: ${DEFAULT_MAX_TOKENS})
  --ignore-path <glob>  Ignore files or paths matching prefix or glob (repeatable)
  --format <fmt>        Output format: text, json, github (default: text)
  -h, --help            Show help
  -v, --version         Show version

Exit codes:
  0  No errors found
  1  Lint errors found
  2  Invalid flags or missing file`);
}

function parseArgs(argv) {
  const opts = {
    rootDir: process.cwd(),
    maxTokens: DEFAULT_MAX_TOKENS,
    ignorePaths: [],
    format: "text",
    files: [],
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "-v" || arg === "--version") {
      opts.version = true;
    } else if (arg === "--root" || arg.startsWith("--root=")) {
      const value = arg.includes("=") ? arg.split("=").slice(1).join("=") : argv[++i];
      if (!value) throw new Error("--root requires a directory path");
      opts.rootDir = value;
    } else if (arg === "--max-tokens" || arg.startsWith("--max-tokens=")) {
      const value = arg.includes("=") ? arg.split("=").slice(1).join("=") : argv[++i];
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 0) {
        throw new Error(`--max-tokens must be a non-negative integer, got "${value}"`);
      }
      opts.maxTokens = parsed;
    } else if (arg === "--ignore-path" || arg.startsWith("--ignore-path=")) {
      const value = arg.includes("=") ? arg.split("=").slice(1).join("=") : argv[++i];
      if (!value) throw new Error("--ignore-path requires a prefix or glob pattern");
      opts.ignorePaths.push(value);
    } else if (arg === "--format" || arg.startsWith("--format=")) {
      const value = arg.includes("=") ? arg.split("=").slice(1).join("=") : argv[++i];
      if (!["text", "json", "github"].includes(value)) {
        throw new Error(`--format must be one of text, json, github; got "${value}"`);
      }
      opts.format = value;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      opts.files.push(arg);
    }
  }

  return opts;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(2);
  }

  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  if (opts.version) {
    console.log(pkg.version);
    process.exit(0);
  }

  for (const file of opts.files) {
    if (!fs.existsSync(file)) {
      console.error(`Error: File not found: ${file}`);
      process.exit(2);
    }
  }

  const report = lintWorkspace(opts);
  const output = formatReport(report, opts.format);
  if (output) {
    console.log(output);
  }

  process.exit(report.summary.errors > 0 ? 1 : 0);
}

main();
