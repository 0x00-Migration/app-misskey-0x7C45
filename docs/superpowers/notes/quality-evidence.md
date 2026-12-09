# Quality evidence: the 「优秀」 checks (Task 6)

Run on 2026-12-09, Kali Linux x86_64 (glibc host, 8 cores, another app's test sessions running at the same time, load
8–10), acdev 1.2.3 (page runtime `acde/1.1.1`), Bun 1.4.5. Package and app code at `8b16b45`, tests at `2c9ac27`. Dopame OS guest: not run (see the end).

| Criterion | Checked by | Result |
|---|---|---|
| 核心功能 (the four core features) | `e2e/core.e2e.ts`, by role and accessible name in the real page runtime | pass |
| 一次装好 (installs in one go) | `scripts/test-build.sh` (fresh clone without submodules, `bun install --frozen-lockfile`, `acdev build`), then `acdev install` of that clone into its own `XDG_DATA_HOME` and `quality/installed.e2e.ts` | pass |
| 数据不丢 (data not lost) | `quality/stability.e2e.ts` test 1 (note, image, reaction, follow, profile name across a full quit), e2e "data survives a full restart", the installed package, the SIGKILL test | pass |
| 跑得稳 (stable over two passes) | `scripts/quality-check.sh`: e2e twice on the same data, backend logs and page errors of every session, no service left running | pass |
| README 说实话 | Task 7 | — |

## scripts/quality-check.sh

Final run (about 13 minutes), verbatim (long lines cut at 200 characters, the scratch path shortened):

```
quality-check: logs, data and screenshots in <scratch>/mk6-qc5
PASS  pass 1: acdev test: 5 tests in 1 file: 5 passed, 0 failed (289 s)
PASS  pass 1: no unhandled/uncaught/Error:/ERROR: line in the backend logs of 6 app sessions
PASS  pass 1: no page error in the logs of 6 app sessions
PASS  pass 1: initdb ran 2 time(s) (the new data directory of 'first account becomes admin', and the shared one)
PASS  pass 1: no PostgreSQL/Valkey process of the e2e data directories left
PASS  pass 2: acdev test: 5 tests in 1 file: 5 passed, 0 failed (269 s)
PASS  pass 2: no unhandled/uncaught/Error:/ERROR: line in the backend logs of 6 app sessions
PASS  pass 2: no page error in the logs of 6 app sessions
PASS  pass 2: initdb ran 1 time(s) (the new data directory of 'first account becomes admin'; the shared one was reused)
PASS  pass 2: no PostgreSQL/Valkey process of the e2e data directories left
PASS  stability: acdev test: 2 tests in 1 file: 2 passed, 0 failed (185 s)
      changed: note "Kept across a quit g45r34oz" with quit-g45r34oz.png, reaction 👍, follow @eg45r34ozq, name "Quality g45r34oz"
      after the full quit: no postgres or valkey process of the data directory
      PostgreSQL on reopen: database system was shut down at 2026-12-09 20:38:57 CST
      after a full quit and reopen: still signed in; note, image, reaction, follow and name are there
      screenshot data-after-reopen.png
      closed the last window: closed w1 (the windows changed)
      backend after the last window closed (no postgres/valkey of the data directory left):
          11443.384 I acde-child-out acde::host::child: [misskey#backend] [misskey] SIGTERM: shutting down
          11521.271 I acde-child-out acde::host::child: [misskey#backend] [postgres] 2026-12-09 20:39:25.921 CST [438790] LOG:  background worker "logical replication launcher" (PID 438807) exited ...
          11521.514 I acde-child-out acde::host::child: [misskey#backend] [postgres] 2026-12-09 20:39:25.921 CST [438801] LOG:  shutting down
          11539.323 I acde-child-out acde::host::child: [misskey#backend] [postgres] 2026-12-09 20:39:25.931 CST [438790] LOG:  database system is shut down
          11589.756 I acde-child-out acde::host::child: [misskey#backend] [services] stopped
          11589.796 I acde-child-out acde::host::child: [misskey#backend] [misskey] shut down cleanly
      reopened after closing the last window: signed in, the note shown (backend starts: 2)
      backend pid 440672; its services:
      after SIGKILL of 440672: 10 postgres/valkey processes of the data directory left running
      after the session ended: 10 postgres/valkey processes of the data directory still running
      PostgreSQL on the next start: database system was shut down at 2026-12-09 20:40:46 CST
      next start recovered:
          833.290 I acde-child-out acde::host::child: [misskey#backend] [services] ending processes left by an earlier backend: postgres 440730,440735,440736,440737,440738,440739,440742,440743,4407...
      the note from before the SIGKILL is there, and a new one can be posted
      screenshot after-sigkill.png
      after the final quit: no postgres or valkey process of the data directory
PASS  stability: no unhandled/uncaught/Error:/ERROR: line in the backend logs
PASS  stability: no page error
PASS  stability: no PostgreSQL/Valkey process of its data directories left
PASS  installed: acdev test: 1 test in 1 file: 1 passed, 0 failed
      backend: /home/kali/.bun/bin/bun --preload <scratch>/mk6-inst/xdg/acde/packages/misskey/backend/src/acde-listen.js <scratch>/...
      setup page shown, administrator created
      posted "From the installed package g49q8ces" with an image (shown)
      after the quit: no postgres or valkey process of the data directory
      after quit and reopen: signed in, the note and its image are there
quality-check: PASS
```

## Fresh clone, build, install

`scripts/test-build.sh` on the clone of `8b16b45` (every check PASS; cold `bun install` 149 s, second run 0 s,
`acdev build` 11 s). The new `vendor/public` checks:

```
PASS  (k) vendor/public/vite: 2183 files, as upstream/built/_frontend_vite_
PASS  (k) vendor/public/embed_vite: 35 files, as upstream/built/_frontend_embed_vite_
PASS  (k) the boot loader's entry vendor/public/vite/scripts/oktbJYg4V-DxzsX_GW.js exists
PASS  (k) package web/: 2218 files (vendor/public: 2218)
test-build: PASS
```

Then, in that clone, `XDG_DATA_HOME=<scratch>/mk6-inst/xdg acdev install` (package 202 MB), and
`quality/installed.e2e.ts` against it (the "installed" lines above): setup page, administrator, note with an image,
quit, reopen, still there; no PostgreSQL/Valkey left after either quit. The clone was deleted afterwards.

Screenshots (`quality-evidence/`): `starting-page.png` (a new data directory's first second), `data-after-reopen.png`
(note, image and 👍 after a full quit; the follow and the display name "Quality …" too), `after-sigkill.png` (the
next start after the SIGKILL), `installed-reopened.png` (the installed package after quit and reopen).

## The tests

`e2e/` (run by `acdev test e2e/`, about 4 minutes):

- `first account becomes admin`: a new data directory every time. Misskey's setup page (`meta.requireSetup` true),
  the administrator made through it and the setup wizard (instance name), the account is `isAdmin`, Control Panel >
  Dashboard and > Users open; `requireSetup` is false afterwards.
- `posts with an image, replies and reacts`: post form, "Attach files (Upload)" with the file picker answered in
  advance (`acde.chooseFiles`, what a person's pick gives the page), the image shown and loaded (`naturalWidth > 0`,
  served by the backend from `$ACDE_APP_DATA/files`), a reply with Ctrl+Enter, 🎉 from the emoji picker; the note's
  reaction button shows 1; the API agrees (1 file, `{🎉: 1}`, 1 reply).
- `timeline updates live in a second window`: a second window of the app (opened by the desktop as Dopame OS does,
  same backend and web storage) signed in as another account that follows the administrator; the administrator posts
  in the first window; the note appears in the second window's home timeline through streaming, without a reload (a
  marker set in the page survives).
- `follow notifies the other account`: another account, in the second window, opens the administrator's profile from
  a note in the Local timeline, Follow, confirms; the administrator's first window shows "followed you" live (no
  reload), and Notifications lists it.
- `data survives a full restart`: a note with an image and a follow; every window closed and the runtime quit; the app
  started again on the same data: still signed in, the note, its image (loaded) and the follow are there.

The tests other than the first share one data directory per run (`MISSKEY_E2E_HOME`): on a new one the first of them
makes the administrator through the setup page, on the data of an earlier pass they sign in as it. Test setup that is
not what a test checks (the second account, a token) uses Misskey's API from the page; everything checked goes through
the page. See `e2e/helpers.ts` for why the tests start their own sessions (web storage that survives a reload and a
restart, a second window, a full quit).

`quality/stability.e2e.ts` (`MISSKEY_QUALITY=1`, run by the script):

1. Change things through the page (note with an image, 👍 reaction, a follow (Follow on another account's profile), Settings
   > Profile > Name), full quit, reopen: still signed in, all five there, PostgreSQL reports a clean previous shutdown
   ("database system was shut down at …"). Then close the last window: the backend logs `SIGTERM: shutting down`,
   PostgreSQL `database system is shut down`, `[services] stopped`, `[misskey] shut down cleanly`, and no PostgreSQL
   or Valkey process of the data directory is left; opening the app again works (signed in, note shown).
2. SIGKILL of the backend while it runs (what the runtime does to a backend that misses its 3 s, or a crash): its
   PostgreSQL (9 processes) and Valkey stay running, in their own process group. The next start logs
   `[services] ending processes left by an earlier backend: postgres …, valkey …`, ends them (fast shutdown through
   the postmaster), starts its own, and the note from before the kill is there; a new one can be posted. After the
   final quit nothing of the data directory runs.

`quality/installed.e2e.ts` (`MISSKEY_INSTALLED_XDG`): the installed copy, in a session that runs no project (the
backend's command line is `bun --preload …/xdg/acde/packages/misskey/backend/src/acde-listen.js …/server.js`): setup
page, administrator, note with an image (loaded), quit, reopen: signed in, note and image there.

## Findings

- **First start could end on "Failed to fetch" (fixed: `src/backend/starting.ts`).** The runtime opens the window as
  soon as the backend starts and fails the page load if the backend has not listened within about 10 s; Misskey's first
  start (initdb, 351 migrations, Nest boot) took 8–9 s alone and 11.5 s under load, and the window stayed on
  "http://acde.local/: Failed to fetch" (seen in the first quality-check runs). The backend now listens at once with a
  small bilingual "Misskey is starting…" page (503) that polls `/api/meta` and reloads once Misskey answers; Misskey
  takes over the socket when it calls `listen()`. A first version reloaded every second and could land on the runtime's
  error page in the moment the socket changed hands (seen once under load); polling first fixed that. Fresh start now:
  starting page at 1 s, setup page at 8 s (`acdev dev`, unloaded). Unit tests: `test/starting.test.ts`.

- **Duplicate-key ERROR from the system-account race (Task 5 concern): fixed in patch 0015.** Source:
  `SystemAccountService.fetch()` kept its in-flight creations per service instance, but Misskey runs the server and the
  job queue as two Nest application contexts in one process, each with its own instance, and both fetch the system
  accounts on `metaUpdated`; a creation that finished between the other's DB lookup and its map check also let a second
  insert through. The map is now per process (module level) and keeps a successful creation, so no second insert
  happens inside the process (the catch-and-reuse fallback stays for another process). The race is timing-dependent:
  the Task 5 repro (admin created, five parallel `admin/update-meta`) did not trigger it in 3 runs before or 2 runs
  after the change today; every e2e and quality session logged 0 `ERROR:` lines.
- **Workers cut off by a reload during start-up.** Reloading a window within about a second of its first load (the
  tests did this when switching a new second window to another account) logs
  `[misskey#2/worker-N] unhandled rejection: null` for Misskey's blurhash workers: the runtime reports the worker
  scripts whose loading the page teardown interrupted. Reproduced with `acdev dev` (immediate reloads of new windows:
  yes; reloads of settled windows, a worker started and terminated, drawing a blurhash: no). Not Misskey code and not
  a person's normal flow; the helpers wait until a new window has loaded (plus 2 s) before switching accounts.
- The driver's `reload()` did not see Misskey's page load in this runtime (timed out after 60 s while the page had
  reloaded); the helpers reload with `location.reload()` and wait until a marker set in the old page is gone.
- `acde.close()` returns before the backend has finished stopping its services (up to ~1.5 s): the checks poll for
  the PostgreSQL/Valkey processes to be gone, and the clean stop of a full quit is checked on the next start
  (PostgreSQL "was shut down at", not "interrupted"), since the backend's own lines after the quit are not captured.
- Harmless lines left in the backend log: Valkey's `WARNING Memory overcommit must be enabled!` (host sysctl), and one
  `DeprecationWarning: Calling client.query() when the client is already executing a query` from `pg` at start.
- Test robustness found under load (fixed in the helpers, not app bugs): a click landing while a dialog closes can be
  lost (`clickUntil` clicks again, as a person would); Misskey's boot may reload once after the starting page
  (reload-tolerant first waits); the windows share web storage, and a signed-in window writes its account back into
  it (a second window's account is checked through the page, not the storage). Editing project files while a test
  session runs makes `acdev dev` rebuild the backend under it (one run saw `ENOENT … built/lib-*.js`): the checks are
  run hands-off.

## Not done

- **Dopame OS VM**: the image downloaded, but `acdev vm start` fails here (no permission on `/dev/vhost-vsock`; it
  needs the user to grant it). Not attempted further; the guest checks (`ldd --version`, PostgreSQL/Valkey running in
  the guest, the package opening there) are left to the coordinator.
- Large or non-image uploads (Review Focus) were not tested here; Misskey stores any file type as a drive file and its
  size limit is the role's drive capacity.
