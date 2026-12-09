# Misskey → Dopame OS Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Misskey 2026.11.1 runs as a Dopame OS app that meets the contest's 「优秀」 bar: the four core features work, it installs in one go, data survives quitting, it runs stably over two passes, and the README is honest.

**Architecture:** Same pattern as the finished Habitica migration (reference repo: `../app-habitica-0x7C45`, read its `scripts/build-upstream.sh`, `src/server.ts`, `src/backend/*`, `acde.config.jsonc`, `e2e/`, `quality/`, README). The root `postinstall` fetches the pinned `upstream/` submodule, applies `patches/`, installs and builds upstream with Bun, and builds Valkey from a pinned source tarball. A thin Bun backend `src/server.ts` starts bundled PostgreSQL 18 and Valkey on AF_UNIX sockets in `$ACDE_APP_SOCKETS`, writes Misskey's config into `$ACDE_APP_DATA`, runs migrations in-process, then dynamically imports upstream's own built entry in single-process mode. Upstream is never bundled by acdev; its build output and production node_modules ship through `backend.files`.

**Tech Stack:** Bun 1.4.5, acdev 1.2.3, Misskey 2026.11.1 (NestJS/fastify/TypeORM/BullMQ backend built by rolldown, Vue 3 frontend built by vite), `@embedded-postgres/linux-x64@18.7.0-beta.19`, Valkey 9.0.8 (source build).

**Spec:** the contest card (Misskey, A tier) and the spike findings, which stand in for a design doc (the user asked to go straight from the spikes to the plan):
- `docs/superpowers/notes/2026-12-09-spike.md` — Misskey on Bun: install/build/run findings, re2, file storage, external prefetch images, config.
- `docs/superpowers/notes/2026-12-09-bundled-services-spike.md` — PostgreSQL/Valkey/ffmpeg sources, run flags, stop signals, risks.
- Card core features: (1) 第一个账号成为管理员 (2) 发帖、带图、回复、表情回应 (3) 两个窗口里时间线实时更新 (4) 关注另一个账号，对方收到通知. Federation out of scope.
- 「优秀」: all core features work + 一次装好 + 数据不丢 (change things, quit fully, reopen, compare) + 跑得稳 (two full passes, no crash, white screen, ~10 s hang, error popup, unhandled backend error) + README 说实话.

## Global Constraints

- Never commit changes inside `upstream/`; every upstream change is `patches/NNNN-<name>.patch`, one change per patch (workflow: `patches/README.md`, `scripts/patches.sh`).
- Graders build `main` exactly as CI does: fresh clone without submodules, `bun install --frozen-lockfile`, `acdev build`. Only Bun and git (plus gcc/make for Valkey, present on `ubuntu-24.04`) at build time; no Node, no pnpm.
- Runtime writes only under `$ACDE_APP_DATA` (cwd). The install dir is read-only. `TMPDIR` points into the data dir.
- PostgreSQL and Valkey listen only on AF_UNIX sockets in `$ACDE_APP_SOCKETS` (filename ≤ 30 bytes), never TCP (`listen_addresses=''`, Valkey `--port 0`).
- PostgreSQL is stopped with SIGINT (fast shutdown); the runtime SIGKILLs the backend 3 s after SIGTERM, so the whole shutdown (Misskey → Valkey → PostgreSQL) must finish in < 2.7 s.
- Misskey `url` is `http://acde.local/` (page origin). Single process: `MK_DISABLE_CLUSTERING=1`.
- No external requests from the page at load (Dopame cross-origin loader hangs on keep-alive hosts — see `../app-habitica-0x7C45/docs/superpowers/notes/2026-12-04-runtime-compat.md`).
- Page runtime: no Service Worker, no WebRTC, no MediaSource, `confirm()` false, `prompt()` null, `display: contents` ignored, Enter keypress quirks; check each Habitica workaround patch (0015–0019) for an equivalent need here.
- Every commit: `bun test`, `acdev check`, `acdev build` pass. Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Logs and screenshots outside the repo (scratchpad); writing inside the project during `acdev dev` triggers rebuild loops.

## Review Focus

- Backend killed (SIGKILL) while PostgreSQL runs → next start must remove the stale `postmaster.pid`/kill the orphan and start cleanly, no data loss.
- First start on an empty data dir vs. second start → `initdb` and admin-less instance only once; second start reuses data (users, notes, uploaded files still there).
- Two windows open at once (desktop may give each its own backend) → second backend must not corrupt or double-start PostgreSQL/Valkey on the same data dir (lock file; second backend reuses or waits).
- Image upload of a large or non-image file → clear error, no crash.
- Network offline → app still loads fully (no external fetches at page load).

---

### Task 1: Build pipeline

**Files:**
- Create: `scripts/build-upstream.sh`, `scripts/upstream-commit`, `scripts/test-build.sh`, `scripts/valkey.sh` (download+verify+build Valkey into `vendor/valkey/bin/valkey-server`), `patches/0001-bun-lockfile.patch`, `patches/0002-re2-shim.patch`, `patches/0003-three-locales.patch`
- Modify: `package.json` (`postinstall`, dependency `@embedded-postgres/linux-x64` `18.7.0-beta.19`, `trustedDependencies`), `.gitignore` (`vendor/`), `.github/workflows/check.yml` (timeout ≥ 2× measured cold build, min 30)

**Interfaces:**
- Produces: after `bun install`: `upstream/built/` (frontend+embed+sw output), `upstream/packages/backend/built/` (rolldown backend incl. `entry.js` / `boot`), upstream production node_modules needed at run time, `vendor/valkey/bin/valkey-server` (stripped), `node_modules/@embedded-postgres/linux-x64/native/{bin,lib,share}` with its library symlinks.

- [ ] **Step 1:** Port Habitica's `build-upstream.sh` structure (submodule fetch for clone/zip/present cases with retries, `GIT_CONFIG_*` env only, stamp over inputs incl. patches + scripts, patch apply, `bun install --frozen-lockfile` in `upstream/`, build, prune, native addon allowlist scan). Build order from the spike §2 (`bun scripts/build-pre.mjs`, then `bun --bun run build` per package; skip `sw` only if unused).
- [ ] **Step 2:** Patch 0001: commit the Bun-migrated `upstream/bun.lock` + the `package.json` overrides Bun writes + `trustedDependencies: ["v-code-diff"]`, with integrity removed for the two `github:` deps (spike §1). `bun install --frozen-lockfile` must then succeed without migrating.
- [ ] **Step 3:** Patch 0002: `re2` → a `RegExp`-based shim aliased in the backend rolldown config (spike §3); document the lost linear-time guarantee in the patch message.
- [ ] **Step 4:** Patch 0003: the frontend locale inliner only emits `ja-JP`, `en-US`, `zh-CN` (spike §2 size fix); default language follows the browser, falls back to `en-US`.
- [ ] **Step 5:** `scripts/valkey.sh`: pinned Valkey 9.0.8 source URL + sha256 (from the services spike), retries, `make BUILD_TLS=no USE_SYSTEMD=no`, strip, idempotent.
- [ ] **Step 6:** Production prune: keep only what the built backend imports at run time (spike §2 externals list + `@misskey-dev/emoji-assets`, `typeorm` if migrations need it); measure size.
- [ ] **Step 7:** `scripts/test-build.sh` (fresh clone into a temp dir, `bun install --frozen-lockfile`, assert outputs exist, valkey-server runs `--version`, postgres binary runs `--version`, second `bun install` is a no-op, then `acdev build` OK). Run it once; record timing.
- [ ] **Step 8:** Commit.

### Task 2: Bundled services (PostgreSQL + Valkey)

**Files:**
- Create: `src/backend/paths.ts`, `src/backend/services.ts`, `test/services.test.ts`

**Interfaces:**
- Produces: `startServices(opts: { dataDir: string; socketDir: string; pgBin: string; valkeyBin: string }): Promise<Services>`; `Services = { pgSocketDir: string; pgPort: 5432; redisSocket: string; stop(): Promise<void> }`; `upstreamRoot(): string`, `dataDir(): string`, `pgBinDir(): string`, `valkeyBin(): string` in `paths.ts`.

- [ ] **Step 1: Tests** (`test/services.test.ts`, real binaries, temp dirs): `starts postgres and valkey on unix sockets only`; `second start reuses the cluster (initdb once)`; `recovers after the previous backend was SIGKILLed` (kill -9 the backend's children, start again); `stop finishes in under 2.7 s`; `valkey keeps data across restart` (SET, stop, start, GET); `refuses TCP` (no listening TCP port from these pids).
- [ ] **Step 2: Implement:** `initdb -D <data>/pg -U misskey --auth=trust -E UTF8 --locale=C` on first run; start `postgres -D … -k <socketDir> -c listen_addresses='' -c unix_socket_permissions=0700`; wait until the socket accepts (`pg` client `SELECT 1`), create database `misskey` if missing; stale `postmaster.pid` handling; Valkey with `--port 0 --unixsocket <socketDir>/redis.sock --unixsocketperm 700 --dir <data>/valkey --appendonly yes --save ''`; children's stderr into the backend log with a prefix; `stop()` = SIGINT postgres + SHUTDOWN/SIGTERM valkey, wait, SIGKILL fallback; a data-dir lock so a second backend on the same data dir waits for or reuses the first's services (choose and document; Review Focus line 3).
- [ ] **Step 3:** Tests pass; commit.

### Task 3: Upstream runtime patches

**Files:**
- Create: `patches/0004-files-dir-from-env.patch` (InternalStorageService: `MISSKEY_FILES_DIR` env → upload dir, mkdir -p), `patches/0005-local-error-images.patch` (no `https://xn--931a.moe` prefetch/defaults; use bundled local images), plus `patches/0006-redis-unix-socket.patch` only if Misskey's config cannot pass ioredis `path` through.

- [ ] **Step 1:** For each patch: a regression check (grep in built output or a unit-level check) recorded in the patch message; `scripts/patches.sh check` passes; rebuild via `bun install`.
- [ ] **Step 2:** Commit.

### Task 4: Thin backend and app config

**Files:**
- Create: `src/server.ts`, `src/backend/config.ts` (writes `$ACDE_APP_DATA/misskey.yml`), `src/backend/migrate.ts`, `src/backend/shutdown.ts` (port from Habitica), `src/backend/fatal.ts` (port), `test/config.test.ts`
- Modify: `acde.config.jsonc` (`entry: "/"`, `multiple: true`, size, icon, `backend: { entry, lifetime: "app", files: [...] }`, `capabilities: ["openFiles"]` for external links if needed), delete placeholder `index.html`, `src/main.js`, `src/i18n.js`, `src/locales/`

**Interfaces:**
- Consumes: Task 2 `startServices`, Task 1 build outputs.
- Produces: `writeConfig(o: { dataDir: string; pgSocketDir: string; redisSocket: string; port: number }): string` (returns yml path).

- [ ] **Step 1: Tests:** config yml contains `url: http://acde.local/`, db host = socket dir, redis path, `fulltextSearch.provider: sqlLike`, `clusterLimit: 1`, no secrets leaked into logs.
- [ ] **Step 2: Implement `server.ts`:** dirs → `startServices` → `writeConfig` → env (`MISSKEY_CONFIG_YML`, `MK_DISABLE_CLUSTERING=1`, `MISSKEY_FILES_DIR`, `TMPDIR`, `NODE_ENV=production`) → in-process migrations (TypeORM `DataSource.runMigrations()` from upstream's built postgres config) → dynamic import of upstream's built entry via a runtime-computed path → listen on `PORT` (verify how the acdev preload maps fastify's `listen`; Misskey's own `socket:` option is the alternative). Shutdown: stop accepting, close Misskey (its own shutdown hooks if any), then `services.stop()`, exit 0 within 2.7 s; log-and-continue handlers except exit(1) while nothing listens (Habitica `fatal.ts`).
- [ ] **Step 3:** `backend.files`: only what runs (built backend, `built/` frontend output, production node_modules, migrations if not bundled, emoji assets, `vendor/valkey/bin`, `node_modules/@embedded-postgres/linux-x64/native`); record sizes in `docs/superpowers/notes/2026-12-09-package.md`.
- [ ] **Step 4: Verify in `acdev dev --headless`:** first start creates the cluster, landing/setup page renders, `acdev console --level errors` empty, backend log has no unhandled/uncaught, reload keeps working, `acdev stop` → clean shutdown line and no orphan `postgres`/`valkey-server` processes (`pgrep`), second start reuses data.
- [ ] **Step 5:** `acdev check`, `acdev build`; commit.

### Task 5: Core features in the page runtime

**Files:**
- Create: `patches/0007-…` onward, one per cause, as found; `docs/superpowers/notes/2026-12-09-runtime-compat.md`

- [ ] **Step 1:** Drive each core feature in `acdev dev --headless` with `acdev inspect/query/act/shot/console`: create first account → admin (control panel visible); post with a local image, reply, add a reaction; two windows on home timeline, post in one → appears in the other without reload; second account, follow, notification shows. Also: settings change persists, logout/login.
- [ ] **Step 2:** For each failure: root cause (systematic debugging), fix as a one-change patch or thin-layer change, note it in the compat notes. Expected candidates: external links (`acde:open` via the `openFiles` capability, like Habitica 0010), `display: contents`, modals/popups visibility, Enter handling, image/emoji loading, streaming WebSocket through the acde.local proxy, Service Worker guards.
- [ ] **Step 3:** Add accessible names where icon-only buttons lack them, in one patch (groundwork for e2e by role/name).
- [ ] **Step 4:** `bun test`, `scripts/patches.sh check`, `acdev check`, `acdev build`; commit.

### Task 6: End-to-end tests and 「优秀」 checks

**Files:**
- Create: `e2e/helpers.ts`, `e2e/core.e2e.ts`, `quality/stability.e2e.ts`, `scripts/quality-check.sh`, `docs/superpowers/notes/quality-evidence.md`

- [ ] **Step 1: e2e tests** (roles/names, unique names per run): `first account becomes admin` (only on a fresh data dir — the helper starts its own session with a clean data dir), `posts with an image, replies and reacts`, `timeline updates live in a second window`, `follow notifies the other account`, `data survives a full restart` (note, image, follow still there).
- [ ] **Step 2: quality-check.sh** (port Habitica's): fresh data dir → e2e twice on the same data → backend log has 0 `unhandled|uncaught|Error:` lines → last-window close is clean (shutdown line, no orphan processes) → reopen works.
- [ ] **Step 3:** Fresh-clone build installed with `acdev install` into a separate `XDG_DATA_HOME`, open, register first account, post, quit, reopen; uninstall. If `acdev vm` is available (Dopame OS guest), also install and open there and record results (glibc compatibility of the CI-built Valkey: `ldd --version` in guest).
- [ ] **Step 4:** Evidence doc; commit.

### Task 7: README, CI, ship

**Files:**
- Modify: `README.md`, `.github/workflows/check.yml`, `LICENSE`/`COPYING` untouched

- [ ] **Step 1:** README per the contest template (same structure as Habitica's final README): 原项目, 改了什么 (every patch + thin layer pieces + build steps), 服务 (PostgreSQL 18 and Valkey 9.0.8 bundled, AF_UNIX, data dir layout), 核心功能怎么验 (matches e2e names), 安装与使用, 已知问题 (no federation, no push/Service Worker, no email, re2 trade-off, three UI languages, anything else found), AI 工具, 仓库结构. Every claim checked against code.
- [ ] **Step 2:** Push the feature branch; CI green; artifact present.
- [ ] **Step 3:** Commit.
