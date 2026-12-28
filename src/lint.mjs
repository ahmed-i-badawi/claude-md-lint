import fs from "node:fs";
import path from "node:path";

export const DEFAULT_MAX_TOKENS = 2500;

const TARGET_FILENAMES = new Set(["CLAUDE.md", "AGENTS.md", "CLAUDE.local.md"]);
const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".next",
  "vendor",
  "target",
]);

const KNOWN_EXTENSIONS = new Set([
  ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".mts", ".cts",
  ".json", ".jsonc", ".yaml", ".yml", ".toml", ".ini", ".conf",
  ".md", ".mdx", ".txt", ".rst",
  ".go", ".py", ".rs", ".rb", ".java", ".kt", ".cs", ".cpp", ".c", ".h",
  ".sh", ".bash", ".zsh", ".fish", ".ps1",
  ".sql", ".prisma", ".graphql", ".gql",
  ".html", ".css", ".scss", ".sass", ".less", ".svg",
  ".env", ".example", ".lock", ".mod", ".sum", ".xml", ".csv",
  ".tf", ".tfvars", ".hcl", ".proto", ".dockerfile",
]);

const KNOWN_ROOT_FILES = new Set([
  "Makefile",
  "Dockerfile",
  "Procfile",
  "Justfile",
  "Jenkinsfile",
  "Vagrantfile",
  "package.json",
  "tsconfig.json",
  "go.mod",
  "go.sum",
  "Cargo.toml",
  "pyproject.toml",
  "requirements.txt",
  ".gitignore",
  ".env",
  ".env.example",
  "CLAUDE.md",
  "AGENTS.md",
]);

const DOMAIN_TLDS = new Set([
  ".com", ".org", ".net", ".io", ".dev", ".ai", ".app", ".xyz", ".co", ".edu", ".gov",
]);

const MIME_PREFIXES = ["application/", "text/", "image/", "audio/", "video/", "font/", "multipart/"];

const PACKAGE_MANAGER_BUILTINS = new Set([
  "install", "i", "ci", "add", "remove", "rm", "uninstall", "update", "up", "upgrade",
  "dlx", "exec", "create", "init", "publish", "pack", "link", "unlink", "store",
  "env", "config", "why", "list", "ls", "outdated", "audit", "licenses", "patch",
  "patch-commit", "import", "deploy", "doctor", "fetch", "prune", "rebuild", "server",
  "setup", "self-update", "cache", "login", "logout", "whoami", "info", "view",
  "run", "run-script", "help", "workspaces", "workspace", "set", "node", "bin",
  "version", "fund", "explain", "search", "dedupe", "pkg", "completion",
]);

const SHELL_FENCE_LANGS = new Set(["", "sh", "bash", "zsh", "shell", "console", "terminal"]);

export function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

function normalizeRelPath(p) {
  return String(p || "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "");
}

function globToRegExp(glob) {
  let regex = "^";
  let i = 0;
  while (i < glob.length) {
    const ch = glob[i];
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        if (glob[i + 2] === "/") {
          regex += "(?:.*/)?";
          i += 3;
        } else {
          regex += ".*";
          i += 2;
        }
      } else {
        regex += "[^/]*";
        i += 1;
      }
    } else if (ch === "?") {
      regex += "[^/]";
      i += 1;
    } else if ("\\.^$+{}()|[]".includes(ch)) {
      regex += `\\${ch}`;
      i += 1;
    } else {
      regex += ch;
      i += 1;
    }
  }
  regex += "$";
  return new RegExp(regex);
}

export function isPathIgnored(targetPath, ignorePaths = []) {
  if (!ignorePaths || ignorePaths.length === 0) return false;
  const target = normalizeRelPath(targetPath);
  if (!target) return false;

  for (const rawPattern of ignorePaths) {
    const pattern = normalizeRelPath(rawPattern);
    if (!pattern) continue;

    if (/[*?]/.test(pattern)) {
      if (globToRegExp(pattern).test(target)) {
        return true;
      }
    } else if (target === pattern || target.startsWith(`${pattern}/`)) {
      return true;
    }
  }
  return false;
}

export function findInstructionFiles(rootDir, ignorePaths = []) {
  const resolvedRoot = path.resolve(rootDir);
  const results = [];

  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relPath = path.relative(resolvedRoot, fullPath);
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name) || isPathIgnored(relPath, ignorePaths)) continue;
        walk(fullPath);
      } else if (
        entry.isFile() &&
        TARGET_FILENAMES.has(entry.name) &&
        !isPathIgnored(relPath, ignorePaths)
      ) {
        results.push(fullPath);
      }
    }
  }

  walk(resolvedRoot);
  return results.sort((a, b) => a.localeCompare(b));
}

function stripLocationSuffix(token) {
  let clean = token.trim();
  const hashIdx = clean.indexOf("#");
  if (hashIdx > 0) {
    clean = clean.slice(0, hashIdx);
  }
  clean = clean.replace(/:\d+(?::\d+)?$/, "");
  return clean;
}

export function isLikelyPath(rawToken) {
  if (!rawToken || typeof rawToken !== "string") return false;
  const trimmed = rawToken.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;

  if (/^(https?|wss?|ftp|ssh|file|mailto):\/\//i.test(trimmed) || trimmed.startsWith("mailto:")) {
    return false;
  }
  if (trimmed.startsWith("-") || trimmed.startsWith("@") || trimmed.startsWith("$")) {
    return false;
  }
  if (/[*?{}[\]<>|&;()$`!]/.test(trimmed)) {
    return false;
  }
  if (MIME_PREFIXES.some((prefix) => trimmed.toLowerCase().startsWith(prefix))) {
    return false;
  }

  const candidate = stripLocationSuffix(trimmed);
  if (!candidate || candidate === "." || candidate === "..") return false;
  if (candidate.startsWith("/")) return false;

  if (candidate.startsWith("./") || candidate.startsWith("../")) {
    return true;
  }

  if (KNOWN_ROOT_FILES.has(candidate)) {
    return true;
  }

  const ext = path.posix.extname(candidate).toLowerCase();
  if (!candidate.includes("/") && DOMAIN_TLDS.has(ext)) {
    return false;
  }

  if (ext && KNOWN_EXTENSIONS.has(ext)) {
    return true;
  }

  if (candidate.endsWith("/") && candidate.length > 1) {
    return /^[a-zA-Z0-9._/-]+$/.test(candidate);
  }

  const segments = candidate.split("/").filter(Boolean);
  if (segments.length >= 2) {
    if (segments.every((seg) => /^[A-Z0-9_]+$/.test(seg))) {
      return false;
    }
    return segments.every((seg) => /^[a-zA-Z0-9._-]+$/.test(seg));
  }

  return false;
}

function extractInlineBackticks(line) {
  const spans = [];
  const regex = /`([^`\n]+)`/g;
  let match;
  while ((match = regex.exec(line)) !== null) {
    spans.push({
      text: match[1],
      column: match.index + 1,
    });
  }
  return spans;
}

export function extractScriptReferences(text) {
  const refs = [];
  const commandRegex = /(?:^|[\s;&|`(])(npm|pnpm|yarn|bun)\s+([a-zA-Z0-9:._-]+)(?:\s+([a-zA-Z0-9:._-]+))?/g;
  let match;
  while ((match = commandRegex.exec(text)) !== null) {
    const pm = match[1];
    const first = match[2];
    const second = match[3];

    if (first.startsWith("-")) continue;

    let scriptName = null;
    if (first === "run" || first === "run-script") {
      if (second && !second.startsWith("-")) {
        scriptName = second;
      }
    } else if (pm === "npm" && (first === "test" || first === "t" || first === "start")) {
      scriptName = first === "t" ? "test" : first;
    } else if ((pm === "pnpm" || pm === "yarn") && !PACKAGE_MANAGER_BUILTINS.has(first)) {
      scriptName = first;
    }

    if (scriptName) {
      refs.push({
        packageManager: pm,
        scriptName,
        raw: second && (first === "run" || first === "run-script")
          ? `${pm} ${first} ${scriptName}`
          : `${pm} ${first}`,
      });
    }
  }
  return refs;
}

function findNearestPackageJson(startDir, rootDir) {
  let current = path.resolve(startDir);
  const root = path.resolve(rootDir);

  while (true) {
    const pkgPath = path.join(current, "package.json");
    if (fs.existsSync(pkgPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
        return { path: pkgPath, scripts: parsed.scripts || {} };
      } catch {
        return { path: pkgPath, scripts: {}, parseError: true };
      }
    }

    if (current === root) break;
    const parent = path.dirname(current);
    if (parent === current) break;
    if (!current.startsWith(root)) break;
    current = parent;
  }

  return null;
}

function pathExistsFrom(candidate, fileDir, rootDir) {
  const clean = stripLocationSuffix(candidate);
  const fromFile = path.resolve(fileDir, clean);
  if (fs.existsSync(fromFile)) return true;
  const fromRoot = path.resolve(rootDir, clean);
  return fs.existsSync(fromRoot);
}

export function lintFile(filePath, options = {}) {
  const rootDir = path.resolve(options.rootDir || process.cwd());
  const maxTokens = options.maxTokens ?? DEFAULT_MAX_TOKENS;
  const ignorePaths = options.ignorePaths || [];
  const absFile = path.resolve(filePath);
  const fileDir = path.dirname(absFile);
  const content = fs.readFileSync(absFile, "utf8");
  const lines = content.split(/\r?\n/);
  const issues = [];

  const tokens = estimateTokens(content);
  if (maxTokens > 0 && tokens > maxTokens) {
    issues.push({
      rule: "token-budget",
      severity: "error",
      line: 1,
      column: 1,
      message: `Estimated ${tokens} tokens exceeds budget of ${maxTokens} tokens`,
    });
  }

  const pkg = findNearestPackageJson(fileDir, rootDir);
  let inFence = false;
  let fenceMarker = "";
  let fenceLang = "";

  for (let i = 0; i < lines.length; i += 1) {
    const lineNum = i + 1;
    const line = lines[i];

    const fenceMatch = line.match(/^\s*(```+|~~~+)\s*([a-zA-Z0-9_-]*)/);
    if (fenceMatch) {
      const markerChar = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceMarker = markerChar;
        fenceLang = fenceMatch[2].toLowerCase();
      } else if (markerChar === fenceMarker) {
        inFence = false;
        fenceMarker = "";
        fenceLang = "";
      }
      continue;
    }

    if (inFence) {
      if (pkg && !pkg.parseError && SHELL_FENCE_LANGS.has(fenceLang)) {
        for (const ref of extractScriptReferences(line)) {
          if (!Object.hasOwn(pkg.scripts, ref.scriptName)) {
            issues.push({
              rule: "broken-script",
              severity: "error",
              line: lineNum,
              column: 1,
              message: `Script "${ref.scriptName}" referenced via "${ref.raw}" is missing from ${path.relative(rootDir, pkg.path) || "package.json"}`,
            });
          }
        }
      }
      continue;
    }

    for (const span of extractInlineBackticks(line)) {
      if (pkg && !pkg.parseError) {
        const scriptRefs = extractScriptReferences(span.text);
        if (scriptRefs.length > 0) {
          for (const ref of scriptRefs) {
            if (!Object.hasOwn(pkg.scripts, ref.scriptName)) {
              issues.push({
                rule: "broken-script",
                severity: "error",
                line: lineNum,
                column: span.column,
                message: `Script "${ref.scriptName}" referenced via "${ref.raw}" is missing from ${path.relative(rootDir, pkg.path) || "package.json"}`,
              });
            }
          }
          continue;
        }
      }

      if (isLikelyPath(span.text)) {
        const clean = stripLocationSuffix(span.text);
        const relFromRoot = path.relative(rootDir, path.resolve(fileDir, clean));
        const ignored =
          isPathIgnored(clean, ignorePaths) || isPathIgnored(relFromRoot, ignorePaths);
        if (!ignored && !pathExistsFrom(span.text, fileDir, rootDir)) {
          issues.push({
            rule: "dead-path",
            severity: "error",
            line: lineNum,
            column: span.column,
            message: `Backtick path "${span.text}" does not exist`,
          });
        }
      }
    }
  }

  return {
    file: path.relative(rootDir, absFile) || path.basename(absFile),
    absolutePath: absFile,
    tokens,
    issues,
  };
}

export function lintWorkspace(options = {}) {
  const rootDir = path.resolve(options.rootDir || process.cwd());
  const maxTokens = options.maxTokens ?? DEFAULT_MAX_TOKENS;
  const ignorePaths = options.ignorePaths || [];
  const files = options.files && options.files.length > 0
    ? options.files
        .map((f) => path.resolve(f))
        .filter((f) => !isPathIgnored(path.relative(rootDir, f), ignorePaths))
    : findInstructionFiles(rootDir, ignorePaths);

  const results = files.map((file) => lintFile(file, { rootDir, maxTokens, ignorePaths }));
  const totalErrors = results.reduce(
    (sum, item) => sum + item.issues.filter((issue) => issue.severity === "error").length,
    0,
  );

  return {
    root: rootDir,
    maxTokens,
    files: results,
    summary: {
      filesScanned: results.length,
      errors: totalErrors,
    },
  };
}

function escapeGithubData(value) {
  return String(value).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

function escapeGithubProp(value) {
  return escapeGithubData(value).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

export function formatReport(report, format = "text") {
  if (format === "json") {
    return JSON.stringify(report, null, 2);
  }

  if (format === "github") {
    const lines = [];
    for (const fileResult of report.files) {
      const fileProp = escapeGithubProp(fileResult.file);
      for (const issue of fileResult.issues) {
        const level = issue.severity === "warning" ? "warning" : "error";
        const msg = escapeGithubData(`[${issue.rule}] ${issue.message}`);
        lines.push(
          `::${level} file=${fileProp},line=${issue.line},col=${issue.column}::${msg}`,
        );
      }
    }
    return lines.join("\n");
  }

  if (report.files.length === 0) {
    return "No CLAUDE.md or AGENTS.md files found.";
  }

  const lines = [];
  for (const fileResult of report.files) {
    const status = fileResult.issues.length === 0 ? "PASS" : "FAIL";
    lines.push(`${status} ${fileResult.file} (${fileResult.tokens} est. tokens)`);
    for (const issue of fileResult.issues) {
      lines.push(`  ${issue.line}:${issue.column} [${issue.rule}] ${issue.message}`);
    }
  }
  lines.push(
    `\nSummary: ${report.summary.filesScanned} file(s) checked, ${report.summary.errors} error(s)`,
  );
  return lines.join("\n");
}
