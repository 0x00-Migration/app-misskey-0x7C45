# Quality evidence: the 「优秀」 checks (Task 6, refreshed in the final fix wave)

Run on 2026-12-09, Kali Linux x86_64 (glibc host, 8 cores, another app's test sessions running at the same time, load
7–9), acdev 1.2.3 (page runtime `acde/1.1.1`), Bun 1.4.5. Package, app code and tests at `2dbb338` (final fix wave:
patches 0016 and 0017, per-phase startup deadline). Dopame OS guest: not run (see the end).

| Criterion | Checked by | Result |
|---|---|---|
| 核心功能 (the four core features) | `e2e/core.e2e.ts`, by role and accessible name in the real page runtime | pass |
| 一次装好 (installs in one go) | `scripts/test-build.sh` (fresh clone without submodules, `bun install --frozen-lockfile`, `acdev build`), then `acdev install` of that clone into its own `XDG_DATA_HOME` and `quality/installed.e2e.ts` | pass |
| 数据不丢 (data not lost) | `quality/stability.e2e.ts` test 1 (note, image, reaction, follow, profile name across a full quit), e2e "data survives a full restart", the installed package, the SIGKILL test | pass |
| 跑得稳 (stable over two passes) | `scripts/quality-check.sh`: e2e twice on the same data, backend logs and page errors of every session, no service left running | pass |
| README 说实话 | Task 7 | — |

## scripts/quality-check.sh

Final run at `2dbb338` (about 17 minutes, with `MISSKEY_INSTALLED_XDG` set to an `acdev install` of this commit), verbatim
(long lines cut at 200 characters, the scratch path shortened):

```
quality-check: logs, data and screenshots in <scratch>/qc
PASS  pass 1: acdev test: 5 tests in 1 file: 5 passed, 0 failed (224 s)
PASS  pass 1: 6 app session logs, each with "[misskey#backend] started"
PASS  pass 1: no unhandled/uncaught/Error:/ERROR: line in the backend logs
PASS  pass 1: no page error
PASS  pass 1: initdb ran 2 time(s) (the new data directory of 'first account becomes admin', and the shared one)
PASS  pass 1: no PostgreSQL/Valkey process of the e2e data directories left
PASS  pass 2: acdev test: 5 tests in 1 file: 5 passed, 0 failed (215 s)
PASS  pass 2: 6 app session logs, each with "[misskey#backend] started"
PASS  pass 2: no unhandled/uncaught/Error:/ERROR: line in the backend logs
PASS  pass 2: no page error
PASS  pass 2: initdb ran 1 time(s) (the new data directory of 'first account becomes admin'; the shared one was reused)
PASS  pass 2: no PostgreSQL/Valkey process of the e2e data directories left
PASS  stability: acdev test: 2 tests in 1 file: 2 passed, 0 failed (139 s)
      changed: note "Kept across a quit g6mn9slr" with quit-g6mn9slr.png, reaction 👍, follow @eg6mn9slrq, name "Quality g6mn9slr"
      after the full quit: no postgres or valkey process of the data directory
      PostgreSQL on reopen: database system was shut down at 2026-12-09 21:47:51 CST
      after a full quit and reopen: still signed in; note, image, reaction, follow and name are there
      screenshot data-after-reopen.png
      closed the last window: closed w1 (the windows changed)
      backend after the last window closed (no postgres/valkey of the data directory left):
          9151.242 I acde-child-out acde::host::child: [misskey#backend] [misskey] SIGTERM: shutting down
          9164.371 I acde-child-out acde::host::child: [misskey#backend] [postgres] 2026-12-09 21:48:12.013 CST [628692] LOG:  background worker "logical replication launcher" (PID 628701) exited with
          9167.489 I acde-child-out acde::host::child: [misskey#backend] [postgres] 2026-12-09 21:48:12.017 CST [628696] LOG:  shutting down
          9175.759 I acde-child-out acde::host::child: [misskey#backend] [postgres] 2026-12-09 21:48:12.026 CST [628692] LOG:  database system is shut down
          9175.775 I acde-child-out acde::host::child: [misskey#backend] [services] stopped
          9175.776 I acde-child-out acde::host::child: [misskey#backend] [misskey] shut down cleanly
      reopened after closing the last window: signed in, the note shown (backend starts: 2)
      backend pid 629807; its services:
      after SIGKILL of 629807: 10 postgres/valkey processes of the data directory left running
      after the session ended: 10 postgres/valkey processes of the data directory still running
      PostgreSQL on the next start: database system was shut down at 2026-12-09 21:49:11 CST
      next start recovered:
          659.736 I acde-child-out acde::host::child: [misskey#backend] [services] ending processes left by an earlier backend: postgres 629863,629864,629865,629866,629867,629868,629872,629873,629874,
      the note from before the SIGKILL is there, and a new one can be posted
      screenshot after-sigkill.png
      after the final quit: no postgres or valkey process of the data directory
PASS  stability: 4 app session logs, each with "[misskey#backend] started"
PASS  stability: no unhandled/uncaught/Error:/ERROR: line in the backend logs
PASS  stability: no page error
PASS  stability: no PostgreSQL/Valkey process of its data directories left
PASS  installed: acdev test: 1 test in 1 file: 1 passed, 0 failed
      backend: /home/kali/.bun/bin/bun --preload <scratch>/inst/xdg/acde/packages/misskey/backend/src/acde-listen.js <scratch>/inst/xdg/acde/packages/misskey/backend/src/server.js
      setup page shown, administrator created
      posted "From the installed package g6pnehyv" with an image (shown)
      after the quit: no postgres or valkey process of the data directory
      after quit and reopen: signed in, the note and its image are there
PASS  installed: 2 app session logs, each with "[misskey#backend] started"
PASS  installed: no unhandled/uncaught/Error:/ERROR: line in the backend logs
PASS  installed: no page error
quality-check: PASS
```

The run before it, at `00c1990`, failed once in `quality/stability.e2e.ts`: after Follow and OK the button stayed on
"Processing..." for more than 15 s although the follow had succeeded ("Follow request accepted" in the notifications).
Cause: an upstream race in `MkFollowButton` (the main stream's `follow` event arrived before the HTTP response, which
then set the pending flag again); fixed in patch 0017, then the whole check was run again (above).

## Fresh clone, build, install

`scripts/test-build.sh` on a clone of `00c1990` (every check PASS; cold `bun install` 140 s, second run 0 s,
`acdev build` 8.6 s; the clone was deleted afterwards):

```
PASS  (d) backend chunks and migrations load: loaded 416, failed 0
PASS  (k1) vendor/public/vite: 2183 files, as upstream/built/_frontend_vite_
PASS  (k1) vendor/public/embed_vite: 35 files, as upstream/built/_frontend_embed_vite_
PASS  (j) acdev build: acdev: built app misskey into .acde (8.6 s)
PASS  (k3) package web/: 2218 files (vendor/public: 2218)
test-build: PASS
```

`acdev install` of that clone into its own `XDG_DATA_HOME` shipped
`backend/node_modules/@embedded-postgres/linux-x64/LICENSE.md`. `2dbb338` only adds patch 0017 (one frontend line);
the quality run's "installed" lines are from an `acdev install` of `2dbb338` from the working tree.

Screenshots (`quality-evidence/`, all from the final fix wave): `starting-page.png` (a new data directory, during the
migrations phase), `data-after-reopen.png`
(note, image and 👍 after a full quit; the follow and the display name "Quality …" too), `after-sigkill.png` (the
next start after the SIGKILL), `installed-reopened.png` (the installed package after quit and reopen).

## The tests

`e2e/` (run by `acdev test e2e/`, about 4.5–5 minutes; 215–224 s in the final run):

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

## Dopame OS guest

`acdev vm` (image dopameos-20261209, KVM), acdev 1.2.3-ces.7, the package pushed with `acdev push --session vm`, the
user `tester` logged in, driven with `acdev inspect/act/screen/eval --session vm`, the guest journal read with
`acdev vm run -- journalctl -b`. The app's data directory was moved aside first, so the first open was a real first
start. Findings and fixes: runtime-compat notes §9.

| Check | Result |
|---|---|
| First open (initdb, 351 migrations) | the held page load got the starting page after 8 s (first frame 9.4 s), then Misskey's setup page; no loop |
| Create the admin, finish the wizard ("开始": Misskey's own full reload) | timeline after ~3.5 s, no starting page |
| Post a note | shown in the timeline |
| `location.reload()` | backend restarted (journal: SIGTERM, stopped, started); Misskey back in 4.5–6 s, note still there, no starting page |
| Second window (`open('misskey', null, { newWindow: true })` from the desktop: instance 2, its own sandbox) | its backend reused the first one's services through `<dataDir>/run/`; a note posted in window 1 appeared in window 2 without reload |
| Close the first window (the owner) | window 2's backend took the services over in 0.45 s, no restart, no "disconnected" panel; a new note posts |
| Quit all, reopen | no misskey postgres/valkey left; reopened in ~4 s with every note |
| Journal (misskey lines since the fix) | no `unhandled`, `uncaught`, `Error:` or PostgreSQL `ERROR:` |

![setup page after the first start](quality-evidence/guest-1-setup.png)
![timeline after the wizard's reload](quality-evidence/guest-2-timeline.png)
![two windows, live update](quality-evidence/guest-3-two-windows.png)
![window 2 after the first window closed](quality-evidence/guest-4-after-takeover.png)

## Not done

- **Dopame OS VM, automated:** the guest checks above were driven by hand (acdev commands), not by `acdev test`.
- Large or non-image uploads (Review Focus) were not tested here; Misskey stores any file type as a drive file and its
  size limit is the role's drive capacity.
