# @cometix/anthropic-cc

Claude Code restored for Node.js — extracted from official Bun SEA binaries and patched for Node.js runtime compatibility.

Starting from v2.1.113, Anthropic ships Claude Code as native Bun binaries instead of Node.js-runnable JavaScript. This project restores the npm package format so it can run under Node.js.

## Install

Requires **Node.js 24 or newer**. Recent Claude Code bundles use `using` and
`await using` declarations that Node.js 22 cannot parse. With nvm, run
`nvm install 24` and `nvm use 24` before installing.

Not published to npm — installs from this repo's GitHub Releases. One-shot installer (detects your platform, downloads the latest release, installs globally):

```bash
curl -fsSL https://raw.githubusercontent.com/y-cruce/claude-code/main/install.sh | bash
```

Or manually — the main package plus the package for your platform:

```bash
VERSION=$(gh release view --repo y-cruce/claude-code --json tagName --jq '.tagName | ltrimstr("v")')
PLATFORM=darwin-arm64  # or darwin-x64 / linux-{x64,arm64}[-musl] / win32-{x64,arm64} / android-arm64
gh release download "v$VERSION" --repo y-cruce/claude-code \
  -p "cometix-anthropic-cc-$VERSION.tgz" \
  -p "cometix-anthropic-cc-$PLATFORM-$VERSION.tgz"
npm install -g "./cometix-anthropic-cc-$VERSION.tgz" "./cometix-anthropic-cc-$PLATFORM-$VERSION.tgz"
```

The CLI installs as `anthropic-cc`. Postinstall copies the platform tree and its runtime dependencies into a per-user directory outside npm. If npm's allow-scripts gate skips it, the first launch completes that copy automatically. To install the tree manually:

```bash
cd "$(npm root -g)/@cometix/anthropic-cc" && node install.cjs
```

Start it from your project directory with `anthropic-cc`. On macOS, `Ctrl+V`
pastes an image directly from the clipboard. The image compatibility helper
bundles sharp's JavaScript dependencies, including `@img/colour`; only the
platform-specific `@img/sharp-*` native packages are installed separately.

## What it does

1. Downloads official Claude Code binaries from all 8 platforms (darwin/linux/win32 × arm64/x64)
2. Extracts the embedded JavaScript and native modules from Bun SEA format in a per-platform worker process (`scripts/extract-worker.mjs`) so native `node-lief` memory is reclaimed between platforms. Text assets that the module graph stores as UTF-16LE (14 `.md`/`.txt` prompt, skill and REPL files since 2.1.322) are written out as UTF-8, the encoding every reader expects
3. Patches the code for Node.js compatibility (hardcoded paths, Bun-only APIs, module loading); `scripts/bun-api-coverage.mjs` can statically audit `Bun.*` usage and zstd-framed assets against `templates/bun-polyfill.js`
4. Reassembles into a standard npm package with `vendor/` dependencies

## Bundle layouts

The official binary has changed shape twice, so the pipeline detects which one it is looking at before patching (`scripts/verify-node-compat.mjs`):

| Layout | Versions | Shape |
|--------|----------|-------|
| `single-cjs` | ≤ 2.1.241 | One ~28MB CommonJS bundle, patched as a single `cli.js` |
| `split-esm` | ≥ 2.1.242 | A ~19KB ESM entry plus ~1400 code-split modules (`chunk-*.js`, joined by `_N.js` names since 2.1.246) importing each other through Bun's virtual filesystem (`/$bunfs/root/`, or `B:/~BUN/root/` on Windows) |

Split builds are patched directory-wide by `scripts/esm-split-patch.mjs`:

| Rewrite | Description |
|---------|-------------|
| E1 | Import specifiers `"/$bunfs/root/chunk-x.js"` → relative `"./chunk-x.js"` (~110k per platform), so Node's ESM resolver finds the chunks shipped next to `cli.js` |
| E2 | The remaining virtual-filesystem literals (~258 at 2.1.242, ~424 at 2.1.246) are runtime paths, not specifiers: native modules resolve through `globalThis.__ccVendorNode()` to the package's `vendor/` copy; assets (mermaid, chart.js, highlight.js, the HTML payload template, and since 2.1.246 embedded `.md`/`.txt` prompt files) and the hooks worker resolve through `globalThis.__ccAsset()` |
| E3 | `import.meta.require` (Bun-only) → a `createRequire` wrapper that returns file *content* for `.md`/`.txt`/`.mjs` paths, matching Bun's text loader — since 2.1.246 chunks `require()` embedded prompt files (and since 2.1.302 embedded `.mjs` skill scripts) and would otherwise fail compiling them as JS |
| E4 | The P6 polyfill ships as `bun-polyfill.mjs`, imported first by `cli.js` and by the hooks worker so `globalThis.Bun` exists before any chunk body runs. It also enables V8's compile cache under `anthropic-cc/node-compile-cache` and installs a `Module.registerHooks` fast path for package-internal `chunk-*.js` / `_[0-9]*.js` relative imports |
| E5 | Since 2.1.250 chunks `import.meta.require()` **sibling chunks**, often at top level and inside import cycles, which Bun tolerates by re-entering evaluation but Node's `require(esm)` rejects (`ERR_REQUIRE_CYCLE_MODULE`). Three-layer emulation: top-level chunk requires get a hoisted bare `import` so the target is usually already evaluated (a plain cache hit); a require that still lands mid-cycle returns a lazy namespace proxy (with cycle-safe reflection traps) that re-requires on first access; a property grabbed off that proxy while the cycle is *still* evaluating (`var X=require(chunk).Prop`) returns a callable/constructible lazy value proxy (binding methods to the real target), cached per `(module, prop)` so every grabber sees the identical object and `===` still holds |
| E7 | `claude plugin test` children receive Node's VM Modules flags after environment filtering by wrapping any `env` expression (`env:{...(<expr>),NODE_OPTIONS:...}`), so the testing kit can load `SourceTextModule` without a global `NODE_OPTIONS` setting; a file containing the marker with zero matches fails the build |
| E8 | Since 2.1.321 the `node:vm` context guard trusts a build-time "is Bun" flag that is always true in the bundle, so on Node every plugin hooks module failed to load (`Refusing to make a node:vm context`). The guard now asks the real runtime (`process.versions.bun`) and stays in force on Bun |
| E9 | Headless/background plugin reloads register channel handlers when the MCP clients change, so replacement connections can confirm their startup probes without waiting for another user message. AST anchors derive the minified identifiers; a missing or ambiguous anchor fails the build |
| E10 | Background sessions merge `CC_FORK_CHANNELS` into the normal `--channels` list, removing duplicates in order. AST anchors derive the channel bindings; missing, ambiguous or non-`let` bindings fail the build |
| E11 | `CLAUDE_CODE_NODE_UNSAFE_CODE_MODE=1` lets Node pass the Code Mode admission (`"runtime"`, E11a) and engine (`"not_bun"`, E11b) guards. As of 2.1.334 it also covers the three Bun checks for mode availability, engine priming, and the mode-switch notice. The build requires exactly one match for each applicable AST anchor. The P6 polyfill's `Bun.Transpiler({replMode:true})` produces the REPL envelope the tool expects. See [Code Mode on Node](#code-mode-on-node-unsafe) |
| E12 | AST-only specifier rewrite redirects `node-fetch` imports/`require()` to the bundled `node-fetch-compat.mjs` shim (backed by `globalThis.fetch`, without touching string literals). AST rewriting also maps `import.meta.dir` → `dirname` and `import.meta.path` → `filename`, and a tree-wide guard fails the build if any unknown Bun-only `import.meta.*` property remains |
| E13 | Restores Dynamic Workflows on Node by allowing it through the four Workflow-specific runtime checks in 2.1.334+. Each AST anchor must match exactly once and resolve to the same Bun detector. |

Set `CC_FORK_CHANNELS` in the `env` object of `~/.claude/settings.json`, for example `"env": { "CC_FORK_CHANNELS": "plugin:my-notifier@my-marketplace" }`, to enable default channels only for background sessions.
Entries use the same format as `--channels`, separated by commas or whitespace; the existing channel policy and plugin allowlist checks still apply.

The patches below still apply to split builds. Only the few chunks carrying their marker strings are AST-walked — parsing all 1385 modules would cost minutes per platform.

## Compatibility patches

Applied by `scripts/node-compat-patch.mjs` — to the extracted `cli.js` (~27MB) on `single-cjs` builds, and to the matching chunks on `split-esm` builds. Each patch degrades gracefully: a pattern that no longer matches logs a warning instead of aborting, and the result is AST-validated before packaging.

| Patch | Description |
|-------|-------------|
| P1 | Hardcoded CI build paths baked in at compile time (`fileURLToPath("file:///home/runner/...")` / `createRequire("file:///home/runner/...")`) → runtime `__filename` / `require` |
| P2 | `if (typeof Bun > "u") throw Error("Bun required")` guard around `Bun.Transpiler` → graceful `null` return. Not present since recent versions — the P6 polyfill covers it |
| P3 | `require("/$bunfs/root/*.node")` — Bun SEA's virtual filesystem paths for native modules → resolved from the package's `vendor/` directory |
| P5 | `EMBEDDED_SEARCH_TOOLS` guard restored (P5a: env var check, P5b: binary availability check) — enables Grep/Glob Tool by default; set `EMBEDDED_SEARCH_TOOLS=true` to switch to bfs/ugrep Bash shadow mode (falls back to Tool mode if binaries are missing) |
| P6 | Global `Bun` polyfill shim injected at the top of the file. Implements `Bun.spawn` (Subprocess-like interface), `Bun.file`, `Bun.listen`/`Bun.connect` (TCP server/client), `Bun.serve` (HTTP/S), `Bun.hash` (incl. `xxHash64`), `Bun.semver` (propagating invalid-version errors), lazy `Bun.Image`, `Bun.deepEquals`, `Bun.stdin`, `Bun.zstdDecompress`/`zstdDecompressSync` (embedded text assets ship zstd-compressed `*.md.zst` since 2.1.251; backed by `node:zlib`'s zstd, Node ≥ 22.15); `Bun.JSONL.parseChunk` is intentionally `null` so business code takes its own fallback path; `Bun.SQL` throws a clear not-implemented error; `Bun.Terminal`/`Bun.WebView`/heap-snapshot APIs are guarded no-ops. Skipped when the code contains ≥10 `typeof Bun` guards (dual-runtime fallbacks already present) |
| P7 | Bundled `HttpsProxyAgent` exposed as `globalThis.__HttpsProxyAgent` — Node's `ws` needs an explicit agent to honor HTTP(S) proxies, unlike the Bun runtime |
| P8 | In embedded search mode, the generated `find` and `grep` shell functions call `bfs` and `ugrep` from PATH. The wrappers preserve the leading arguments and options passed by the shell snapshot generator |
| P9 | Package name rebranded: all `@anthropic-ai/claude-code` references (~250 occurrences) → `@cometix/anthropic-cc`, so the built-in auto-updater installs this package instead of the official Bun build |
| P10 | CONNECT tunneling for HTTPS requests that axios forwards in absolute form through an HTTP proxy when only `ALL_PROXY` is set or axios is given an explicit `proxy` configuration. The P6 polyfill intercepts `http.request` calls whose `path` is an absolute `https://` URL and reissues them through a CONNECT tunnel. Remote Control uses its own CONNECT tunnel since 2.1.326 (see the [upstream issue](https://github.com/anthropics/claude-code/issues/71781)) |
| P11 | Translate Bun's per-request `fetch` proxy option to an Undici dispatcher on Node. Model requests use the proxy selected by Claude Code, including proxies read from `settings.json`. Release verification checks the packaged CLI against a local HTTPS server and distinct settings and shell proxies. |

Outside the patcher, the package also ships `bun-ink-compat.cjs` (precompiled ansi-regex/strip-ansi/string-width/ansi-styles/wrap-ansi for terminal text handling, with NFC `.normalize()` removed in `wrapAnsi` so wide emoji placeholders like `U+2FA1D` are not decomposed) and `install.cjs` (postinstall: detects platform incl. musl/Android and installs an isolated runtime tree).

## Code Mode on Node (unsafe)

Code Mode replaces the ordinary tools with a REPL tool: the model writes JavaScript that runs in a persistent `node:vm` context, with Read, Bash, MCP and the other tools bridged in as script functions. The official build runs it on Bun; this fork keeps it off unless you set `CLAUDE_CODE_NODE_UNSAFE_CODE_MODE=1`.

**Node's `vm` is not a security boundary.** With the switch on, a REPL script can escape the context and run arbitrary code as the Claude Code process, bypassing permission rules and hooks. Turn it on only when you trust the model's output.

- The Node opt-in covers admission, mode availability for new and resumed sessions, engine priming, and the mode-switch notice. Code Mode also requires `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE`, a supported model, the server-side feature flag, and first-run confirmation.
- It needs an interactive session; `-p` and other non-interactive entrypoints stay refused, as upstream decides.
- Since 2.1.327, Code Mode can start with installed mods that hook tool calls, subject to managed settings.

```bash
CLAUDE_CODE_NODE_UNSAFE_CODE_MODE=1 CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1 anthropic-cc
```

## Dynamic Workflows on Node

Node supports Dynamic Workflows by default, subject to the account rollout and plan defaults. `enableWorkflows`, `disableWorkflows`, `CLAUDE_CODE_DISABLE_WORKFLOWS`, organization policy, and per-run approval still apply. Node's `vm` is not a security boundary. Review Workflow scripts before approving them.

## Search tools

Claude Code has two search paths, controlled by the `EMBEDDED_SEARCH_TOOLS` environment variable:

| Mode | Env setting | Search method | Requirements |
|------|------------|---------------|-------------|
| **Tool mode** (default) | unset | Grep/Glob Tool → ripgrep (bundled) | None |
| **Shadow mode** | `=true` | Bash `find` → bfs, `grep` → ugrep | bfs + ugrep installed |

In Tool mode, the model uses the built-in Grep and Glob tools powered by bundled ripgrep. In Shadow mode, `find`/`grep` commands in the Bash tool are redirected to bfs/ugrep for enhanced search.

If `EMBEDDED_SEARCH_TOOLS=true` is set but bfs/ugrep are not installed, it automatically falls back to Tool mode.

```bash
# Tool mode (default, recommended)
claude

# Shadow mode (requires: brew install bfs ugrep)
EMBEDDED_SEARCH_TOOLS=true claude
```

## Package contents

The npm main package contains a small `cli.js` launcher, `install.cjs`,
`runtime.mjs`, `bun-ink-compat.cjs` and SDK types. The launcher selects exactly
its package version. Runtime trees live under
`${XDG_DATA_HOME:-~/.local/share}/anthropic-cc/versions/<version>/build-<id>/`
on macOS/Linux, or `%LOCALAPPDATA%/anthropic-cc/versions/` on Windows
(falling back to `~/AppData/Local`). Set `ANTHROPIC_CC_DATA_DIR` to override
the `anthropic-cc` data directory, including for temporary installs.

The build entry enables VM Modules in the main Node process when needed.
Claude Code 2.1.327 uses `vm.SourceTextModule` to check plugin declarations
before starting the hooks worker.

Each build contains its own `node_modules/`, assets and binaries. Installation
copies into a temporary sibling directory, renames the complete tree into
place, then atomically replaces the version's `current.json` pointer. A
same-version rebuild gets a new build directory. Running sessions and their
background CLI processes keep their original paths; each runtime entry records
its PID before loading Claude Code. Install-time pruning checks those PIDs,
keeps all live builds plus the current and previous installed versions, and
removes unused older trees. PID reuse can conservatively retain an unused tree.
The main package carries a build ID, so a skipped postinstall for a same-version
re-release still activates that build on the next launch.
The first upgrade from the old in-package layout still requires restarting
sessions launched before this isolation support was installed.

Within each runtime tree:

```
cli.js              PID registration and runtime entry
runtime-entry.js    Original Node.js entry point
node_modules/       Private runtime dependencies (including transitive deps)
vendor/
├── ripgrep/         Code search (6 platforms)
├── audio-capture/   Voice input (6 platforms)
└── seccomp/         Linux sandbox (arm64 + x64)
```

On `split-esm` builds (2.1.242+) the entry is joined by the rest of the module tree:

```
runtime-entry.js      Original ESM entry point
bun-polyfill.mjs      Bun API shim, imported first
node-fetch-compat.mjs WHATWG fetch shim for node-fetch imports
chunk-*.js, _*.js     ~1400 code-split modules
*.md, *.txt           Embedded prompt texts (since 2.1.246)
mermaid.min.js        Assets loaded at runtime
chart.umd.min.js
hljsBundle.generated.min.js
payload.template.html.asset
src/plugins/functionHooks/hooks-worker/hooks-worker.js
```

## Releases (this fork)

This fork does **not** publish to npm — builds produce GitHub Release artifacts only (see [Install](#install)). Releases start only by hand: check a new upstream version in a local session first, then run:

```bash
gh workflow run release.yml -f version=<x.y.z>
```

Fork changes on top of upstream:

- Support the flattened Bun SEA layout introduced in v2.1.229 (`cli.js` moved from `src/entrypoints/` to the extract root) — this is what stalls upstream builds from v2.1.229 on
- Support the split-ESM layout introduced in v2.1.242 (one CJS bundle replaced by an ESM entry plus ~1385 chunks) — see [Bundle layouts](#bundle-layouts)
- Bun text-loader semantics for `require()` of embedded `.md`/`.txt` prompt assets — without this, ≥ 2.1.246 crashes at startup (see E3)
- Release workflow runs only on manual dispatch; an empty `version` auto-detects new upstream versions
- CI verify step fails on startup crashes (`pipefail` — a crash behind `| head` used to pass) and smoke-tests `mcp list`
- Retry binary downloads on transient CDN errors (`curl --retry`)
- npm publish job removed from the release workflow

## License

This project redistributes Claude Code under [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance). Vendored dependencies retain their original licenses (ripgrep: Unlicense/MIT, seccomp: Apache-2.0).
