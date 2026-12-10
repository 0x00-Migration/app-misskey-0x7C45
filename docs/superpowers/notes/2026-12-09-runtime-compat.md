# Runtime compatibility (Task 5)

Found while driving the four core features in `acdev dev --headless` (acdev 1.2.3, page runtime `acde/1.1.1`), first as
a single app, then in a minimal desktop (`acdev dev . --desktop <dir>`, a desktop with no apps of its own) so that a
second window of the app could be opened with `open('misskey', null, { newWindow: true })` from `acde:open`. Each
problem was reproduced in the running page with `acdev eval` (a few injected elements or style changes) before the fix
and checked again after it. Logs and screenshots were kept in the session scratch directory, never in the project.

Patches 0006–0015. Runtime problems are worked around in Misskey's own CSS or markup, as narrowly as the repro allows;
upstream bugs are fixed where they are.

## Runtime differences

### 1. clip-path does not limit hit-testing (patch 0010)

Every `MkMenu` has a guard element over its items (`position: absolute`, the menu's size) that is made invisible to
the pointer with `clip-path` (`polygon(0 0, 0 0, 0 0)` when off, a cone towards an open submenu when on). The runtime
hit-tests the element's whole box: `document.elementFromPoint` at "Add account" in the account menu returned the guard,
`acdev act` refused the click ("covered by another element: <div>"), and a click did nothing. Every menu was affected.
Fix: the guard has `pointer-events: none` (the submenu prediction cone goes with it). After: Add account opens its
submenu, Existing account opens the sign-in dialog; the account switch and the second-account flow work.

### 2. z-indexed descendants escape a scroll container's clip (patch 0011)

Repro: a 100 px `overflow: auto` box with eight 30 px `position: relative; z-index: 1` (or `sticky`) children draws all
eight; with `z-index: auto`, or with the box itself a stacking context (`isolation: isolate`, or `position: relative;
z-index: 0`), only what fits is drawn. The emoji picker's list has sticky section headers with `z-index: 1`: the
headers of the collapsed sections were drawn below the picker, over the note and over the picker's search box. Fix: the
list is `isolation: isolate`.

### 3. A positioned inline box is painted with the in-flow content (patch 0012)

Repro: a button with an absolutely positioned `::before` background and `<span style="position: relative">TEXT</span>`
shows no text (browsers paint the span in the positioned layer, after the `::before`); with `display: inline-block` it
shows. The wide navigation bar's Note button showed only its pencil icon. Fix: its label is an inline-block.

### 4. A flexible grid row ignores the grid's max-height (patch 0013)

A note with one image shows it in a one-row grid (`grid-template-rows: 1fr`, `max-height: clamp(64px, 50cqh, min(360px,
50vh))`). Browsers resolve the `1fr` row again against the max-height when the content would make the grid taller; the
runtime keeps the content height: grid 360 px, row 410 px for a 1440×900 image in a 656 px column. The image overflowed
and the note's footer buttons were drawn over its lower part. Fix: the grid item has `max-height: inherit`. Checked
with a style change in the page first (row 360 px, image letterboxed as in a browser), then in the build.

### 5. No SMIL animation (patch 0006)

The setup page's header waves are `<path d="">` animated with `<animate attributeName="d">`; the runtime does not run
SMIL, so the band above "Welcome to Misskey!" was empty (task-34 report, open item 4). Fix: each path starts with its
first keyframe as `d`; browsers still animate it.

### What did not need a change

- **External links.** `window.open(url)` and a click on `<a target="_blank" href="https://…">` are handed to the
  system by the runtime (the session log shows `window.openUrl: … (https://example.org/)`; in the bare test desktop it
  adds "no app opens https: links", as that desktop has no browser). `window.open` returns `null`, and no Misskey code
  uses its return value (`grep "= window.open\|window.open(…)\."` finds none). No equivalent of Habitica's 0010.
- **Streaming.** `ws://acde.local/streaming` stays open; new notes, reactions and notifications arrive without reload in
  both windows.
- **Modals, popups, tooltips, toasts** (`MkModal`, `MkPopup`, `v-tooltip`, the notification toast) are drawn and take
  clicks; nothing like Habitica's 0015/0016 was needed.
- **Enter.** Enter submits the sign-in username and password steps and the `os.inputText` dialogs; Ctrl+Enter posts
  from the post form. Misskey listens to `keydown`, not `keypress`, so the missing Enter `keypress` (Habitica 0017)
  does not matter here; no form showed the implicit-submission difference (Habitica 0018).
- **Logout.** Sign Out (Settings) shows the entrance page; signing in again works (no redirect is involved, unlike
  Habitica 0019).
- **`display: contents`**: not used by the screens visited.
- **File upload.** The post form's "Attach files (Upload)" creates an `<input type=file>` and clicks it. A headless
  session has no picker dialog; `acdev choose open <file>` (MCP `choose_files`, `acde.chooseFiles()` in tests) answers
  the next picker beforehand, and the page gets the file as from a real picker (`photo.png`, `image/png`, 176 KB,
  uploaded with the note, served from `$ACDE_APP_DATA/files`).

### 9. Dopame OS: one backend per window, restarted on every full page load (front door, services takeover)

Found on the real Dopame OS guest (`acdev vm`, image dopameos-20261209, acdev 1.2.3-ces.7), never in `acdev dev`/`test`,
which keep one backend for the whole session. The manifest docs say `backend.lifetime: "app"` is for host sessions
only: on Dopame OS each window runs in a sandbox of its own (`acdes-run-app::misskey:*.scope`, with its own pid,
network and `/run` namespaces; the backend is pid 20 in it, `ACDE_APP_SOCKETS` is `/run/acde/acde/2/misskey` in every
one) with a backend of its own, and every full page load is a `windowclose` + `windowopen`: the runtime SIGTERMs the
backend, waits for it to exit, and starts a new one (journal: `[misskey#backend] stopped` / `started (pid …)` ~10 ms
apart).

- **Reload loop.** The old design served the starting page on the runtime's socket until Misskey listened. In the guest:
  starting page → Misskey answers the probe (warm start ~2.5 s) → `location.reload()` → backend restarted → starting
  page → … forever. Fix: the front door (`src/backend/front-door.ts`) owns the runtime's socket for the life of the
  process (raw `net.Server`, bytes piped both ways); Misskey listens on `$ACDE_APP_SOCKETS/mk-<pid>.sock` (the listen
  call is rewritten in `capturingListen`; acde-listen's preload passes a `{ path }` through unchanged, checked in its
  source), the starting page on `st-<pid>.sock`. A connection is held until Misskey listens, and goes to the starting
  page only after `HOLD_MS` (8 s). The runtime does not time out a held page load: the first open (initdb + 351
  migrations, ~12 s in the guest) waited 9.4 s for its first frame and got the starting page; another agent's probe app
  saw a request held 65 s answered normally. Measured in the guest: warm start (SIGTERM of the old backend → Misskey
  listening) 3.5–5 s; the reloaded window shows Misskey directly.
- **Two postmasters on one cluster.** The owner lock was an abstract Unix socket and the orphan check used `/proc`:
  neither crosses sandboxes. A second window's backend found no lock and no running postgres, removed the "stale"
  `postmaster.pid` and started a second postmaster and Valkey on the same files (PostgreSQL ran crash recovery; the
  first postmaster shut itself down a minute later when it found its pid file replaced). Fix (`services.ts`): the lock
  is `flock()` on `<dataDir>/services.lock` (bun:ffi), the sockets and the owner channel live in `<dataDir>/run/`, and a
  postgres/valkey that still answers there but cannot be seen is waited for (up to 10 s) and otherwise fails the start,
  instead of being started twice. Stopping kills every postgres/valkey process of the data directory still running
  after the SIGKILL fallback (the postmaster's children run in sessions of their own) before the lock is released.
- **Closing the owner's window.** The reuser used to exit (code 1) and be restarted by the runtime; its page lost the
  streaming connection and Misskey showed its sticky "disconnected from server" panel. Now the reuser takes the services
  over in-process (same socket paths; Misskey's pg/ioredis clients reconnect): 0.45 s in the guest, no restart, no
  panel, the next note posts normally.
- **Not ours:** after each full page load the compositor's first ping to the window goes unanswered ("client … left a
  ping unanswered for 5s"), and the desktop may show "… 没有响应 / 强制关闭" for a moment. A trivial probe app shows the
  same after a reload.

## Upstream bugs

### 6. File server images from a directory that does not exist (patch 0008)

`FileServerService` looks for `dummy.png` and the other fallback images in `packages/backend/src/server/file/assets`;
they are in `packages/backend/src/server/assets` (task-34 report, concern 3). `/files/app-default.jpg` answered 500,
`?fallback` requests 404. Fix: the path, and `acde.config.jsonc` ships `upstream/packages/backend/src/server/assets`
(44 KB). After: `/files/app-default.jpg` 200.

### 7. Retention heatmap on a new server (patch 0009)

Control Panel > Dashboard logged `TypeError: Cannot read properties of undefined (reading 'v')` (an unhandled
rejection and an error) on every visit of a new server. The live chart instances (taken from the page's chart.js
module) showed one matrix chart with 0 data and 0 elements: the retention endpoint has no records yet, and chart.js
still resolves element 0's style when it builds the legend. Fix: `backgroundColor` returns transparent without a data
point. Not a runtime difference.

### 8. System accounts created twice (patch 0015)

A scripted first start (setup, then "Apply these settings" at once) left one `[misskey] unhandled rejection: … duplicate
key value violates unique constraint … Key (username)=(system.actor) already exists` in the backend log. The wizard
renames the instance; the `metaUpdated` handler fetches every system account, which creates it if missing, while other
callers do the same: no lock. Misskey runs the server and the job queue as two Nest application contexts in one
process, each with its own `SystemAccountService` handling the event. Repro on a fresh data directory: create the admin
(`admin/accounts/create`), then five `admin/update-meta` calls in parallel: 8 unhandled rejections. Fix: concurrent
`fetch()` calls share one creation, and a creation that loses to another one returns the account that won. After: 0
unhandled rejections; PostgreSQL still logs the losing insert once as `ERROR: duplicate key …` (handled).

## App choices

- **No "Initial password for setup" field (patch 0007).** It is only for operators who wrote `setupPassword` into the
  configuration; the app writes that file itself and never sets one, so only an empty field is accepted (task-34
  report, open item 4).
- **Accessible names (patch 0014)**, groundwork for role/name tests: `v-tooltip` gives an icon-only `<button>` or `<a>`
  (no visible text, `innerText`) the tooltip as `aria-label` (collapsed navigation bar, post form tools, page header
  actions, window buttons); page header tabs are labelled with their title; note footer buttons are Reply, Renote,
  Add reaction (Reactions once reacted), Clip, Menu; close buttons are Close; the navigation's More! and an image's
  Menu/Hide buttons are labelled; `MkInput` and `MkTextarea` are `aria-labelledby` their label slot (setup form:
  textbox "Username", "Password"; settings: textbox "Name").

## Left as is

- The post form's file list shows the type as "image/" (the "png" after the slash is not drawn). A copy of the same
  markup and styles elsewhere on the page draws "image/png"; not reduced further. Cosmetic.
- The sign-in dialog offers "Sign in with Passkey"; WebAuthn was not tried in the runtime.
- Dialog text inputs (`os.inputText`, e.g. Control Panel > Users > Add a user) have no name: the dialog title is not
  passed to the field. Tests find them as the dialog's only textbox.

## Verification (final build, all patches)

Fresh data directory, minimal desktop, `scratchpad/mk5/flow.sh` (by role and name through `acdev inspect`/`act`):
setup → admin → Control Panel; post with `photo.png` (picker answered with `acdev choose open`), reply (Ctrl+Enter),
reaction 🎉 (count 1); Add a user alice; second window, Add account → Existing account → alice, switch; Local → admin →
Follow → the admin window shows "alice followed you" without reload; admin posts → the second window's timeline shows
it without reload (a marker set in the page survives). Then Sign Out / Sign In as alice, theme Mi Persimmon Dark and
display name changed, `acdev stop`, new session on the same data: theme, name, notes, reply, image and follow still
there; PostgreSQL "database system was shut down" (clean). `acdev console --level errors` empty on every screen
visited (timeline, notifications, drive, explore, search, announcements, channels, clips, settings pages, control panel
pages); backend log: 0 `unhandled`/`uncaught`. Page reload to the timeline: < 1 s.
