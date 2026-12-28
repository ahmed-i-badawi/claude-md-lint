# claude-md-lint

Zero-dependency Node 24 CLI and GitHub Action that lints `CLAUDE.md` and `AGENTS.md` files for dead backtick file paths, missing `package.json` scripts, and token-budget bloat.

```text
$ claude-md-lint
FAIL CLAUDE.md (312 est. tokens)
  7:12 [dead-path] Backtick path "src/legacy/auth.ts" does not exist
  11:5 [broken-script] Script "typecheck" referenced via "npm run typecheck" is missing from package.json
FAIL packages/api/AGENTS.md (2840 est. tokens)
  1:1 [token-budget] Estimated 2840 tokens exceeds budget of 2500 tokens

Summary: 2 file(s) checked, 3 error(s)
```

## Checks

- `dead-path`: inspects inline backtick spans outside fenced code blocks for relative file and directory references (`src/app.ts`, `./scripts/build.sh`, `docs/`) and verifies they exist relative to the instruction file or `--root`. URLs, globs, MIME types, and domain names are ignored.
- `broken-script`: inspects inline code and shell code fences for `npm`, `pnpm`, `yarn`, and `bun run` script invocations and verifies each script exists in the nearest `package.json`.
- `token-budget`: estimates token count (`Math.ceil(chars / 4)`) and fails when a file exceeds `--max-tokens` (default `2500`, `0` disables).

## Install

Requires Node.js 24+.

Run directly from a local clone:

```sh
node ./bin/claude-md-lint.mjs
```

Or link globally:

```sh
npm install -g .
claude-md-lint
```

## CLI options

| Flag | Default | Description |
| --- | --- | --- |
| `--root <dir>` | `.` | Repository root directory to scan |
| `--max-tokens <n>` | `2500` | Maximum estimated tokens per file (`0` disables) |
| `--ignore-path <glob>` | `[]` | Ignore files or backtick paths matching a prefix or glob (repeatable) |
| `--format <fmt>` | `text` | Output format: `text`, `json`, or `github` (emits `::error` / `::warning` annotations) |
| `-h, --help` | `false` | Print help and exit |
| `-v, --version` | `false` | Print version and exit |

Pass explicit file paths as positional arguments to lint specific files instead of scanning `--root`.

Exit codes: `0` when all checks pass, `1` when lint errors are found, and `2` on invalid flags or missing positional files.

## GitHub Action

Add `.github/workflows/claude-md.yml` to run `claude-md-lint` on pull requests with inline annotations:

```yaml
name: Lint Agent Instructions

on:
  pull_request:

jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: ahmed-i-badawi/claude-md-lint@main
        with:
          max-tokens: "2500"
          format: github
```

## Development

```sh
node --test
```

## License

MIT. See [LICENSE](LICENSE).
