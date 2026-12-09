// Helpers for the end-to-end tests (e2e/*.e2e.ts and quality/*.e2e.ts, run by `acdev test`).
//
// Why the tests start their own session instead of using the `app` fixture: the fixture's web storage lives in memory
// per page load and its data directory belongs to one test, while Misskey keeps its login in localStorage and the
// core flows build on each other (the admin made on the setup page posts, the second account follows it) and "data
// survives a full restart" needs a full quit and a new start on the same data. launchApp() starts the app inside a
// minimal desktop (which also lets a test open a second window of the app, sharing backend and storage as on Dopame
// OS) with HOME, XDG_DATA_HOME (so the backend's data directory, $ACDE_APP_DATA) and the web storage under one folder
// (fileHome()); calling it again on that folder after close() is a restart. The fixture's own session stays idle.
//
// Selectors are roles and accessible names (patch 0014 adds the names the icon-only buttons were missing). Test setup
// that is not what a test checks (a second account, its token) goes through Misskey's API, called from the page.
import { Acde, expect, type AppWindow, type Locator } from 'acdev/test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

export const PROJECT = resolve(import.meta.dir, '..');
export const APP = 'misskey';
// The first account (the administrator) of every data directory the tests use.
export const ADMIN = 'admin';
export const PASSWORD = 'dopame-e2e-pw1';

export interface AppSession {
  acde: Acde;
  app: AppWindow;
  home: string;
  // The backend's data directory ($ACDE_APP_DATA) of this session.
  dataDir: string;
  // Everything the session printed since it started.
  backendLog(): string;
  close(): Promise<void>;
}

// One folder per test file, shared by its tests: $MISSKEY_E2E_HOME/<name> when that is set (scripts/quality-check.sh
// runs the tests twice on the same folders), else a new temporary folder.
export function fileHome(name: string): string {
  const root = process.env.MISSKEY_E2E_HOME;
  if (!root) return mkdtempSync(join(tmpdir(), `mk-${name}-`));
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function dataDirOf(home: string): string {
  return join(home, 'xdg-data', 'acde', 'apps', APP);
}

// A desktop with nothing on it: it only hosts the app's windows.
function writeDesktop(dir: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'acde.config.jsonc'), JSON.stringify({
    type: 'desktop', id: 'e2edesktop', label: 'E2E desktop', entry: 'index.html', services: {}, apps: [],
  }));
  writeFileSync(join(dir, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"><title>E2E desktop</title></head><body></body></html>');
}

// Starts the app (backend and one window) with everything under `home`. `env` adds to the session's environment.
// `dirs`: the projects the session runs (default: this one; [] runs only what is installed under XDG_DATA_HOME).
export async function launchApp(home: string, env: Record<string, string> = {}, dirs: string[] = [PROJECT]):
  Promise<AppSession> {
  const desktop = join(home, 'e2e-desktop');
  const storage = join(home, 'e2e-storage');
  const xdg = join(home, 'xdg-data');
  writeDesktop(desktop);
  mkdirSync(storage, { recursive: true });
  const acde = await Acde.launch({
    dirs: [...dirs, desktop],
    desktop,
    headless: true,
    force: true,
    env: { HOME: home, ACDE_STORAGE: storage, XDG_DATA_HOME: xdg, ...env },
  });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await acde.close();
    saveLog(acde);
  };
  try {
    const app = await acde.open(APP, { timeout: 120_000 });
    await waitPastStarting(app);
    return {
      acde,
      app,
      home,
      dataDir: join(env.XDG_DATA_HOME ?? xdg, 'acde', 'apps', APP),
      backendLog: () => logText(acde),
      close,
    };
  } catch (error) {
    await close().catch(closing => console.error(`closing the failed session: ${closing}`));
    throw error;
  }
}

// The backend answers with a self-reloading "starting" page (src/backend/starting.ts) until Misskey listens: wait
// until the window shows Misskey's own page. Returns how long the starting page was shown (0: not at all).
export async function waitPastStarting(app: AppWindow, timeoutMs = 180_000): Promise<number> {
  const t0 = Date.now();
  let seen = false;
  await expect.poll(async () => {
    try {
      const starting = await app.evaluate<boolean>(`!!document.getElementById('acde-misskey-starting')`);
      if (starting) seen = true;
      // Misskey's own page: its client mounted (#misskey_app, made by boot/common.ts).
      return !starting && await app.evaluate<boolean>("!!document.getElementById('misskey_app')");
    } catch {
      return false;
    }
  }, { timeout: timeoutMs }).toBe(true);
  return seen ? Date.now() - t0 : 0;
}

// Runs `body` with a session on `home`; the session is closed even when the test fails, with evidence kept first.
export async function withApp(home: string, body: (session: AppSession) => Promise<void>,
  env: Record<string, string> = {}, dirs?: string[]): Promise<void> {
  const session = await launchApp(home, env, dirs);
  let failed = false;
  try {
    await body(session);
  } catch (error) {
    failed = true;
    await keepEvidence(session);
    throw error;
  } finally {
    // After a failure, a failing close (e.g. saveLog finding no log) is reported but must not replace the test's own
    // error; after a pass, it fails the test.
    if (failed) await session.close().catch(closing => console.error(`closing the failed session: ${closing}`));
    else await session.close();
  }
}

// The whole output of the session, written to $MISSKEY_E2E_LOGS (a folder) when it is set, once the session has
// ended (so the backend's shutdown lines are in it). scripts/quality-check.sh reads these.
function saveLog(acde: Acde): void {
  const root = process.env.MISSKEY_E2E_LOGS;
  if (!root) return;
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, `${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 6)}.log`), logText(acde));
}

// The session's output. Throws when it cannot be read or is empty: a check of the log must never pass on no log.
function logText(acde: Acde): string {
  const logs = (acde as unknown as { logs?: { tail?: (n: number) => { text: string } } }).logs;
  if (!logs?.tail) throw new Error('the session log is unavailable (acde.logs.tail is missing)');
  const text = logs.tail(1_000_000).text;
  if (!text?.trim()) throw new Error('the session log is empty');
  return text;
}

// On a failure, what the test's own session showed (acdev test keeps evidence of the fixture's session only). Written
// to $MISSKEY_E2E_EVIDENCE (a folder) when it is set.
export async function keepEvidence(session: AppSession): Promise<void> {
  const root = process.env.MISSKEY_E2E_EVIDENCE;
  if (!root) return;
  const dir = join(root, `${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  try {
    await session.acde.screen({ path: join(dir, 'screen.png') });
    writeFileSync(join(dir, 'snapshot.txt'), (await session.acde.snapshot()).text);
  } catch (error) {
    writeFileSync(join(dir, 'error.txt'), String(error));
  }
  writeFileSync(join(dir, 'output.log'), session.backendLog());
  console.log(`evidence of the app session: ${dir}`);
}

// The backend lines of the log (the runtime prefixes them with "[misskey#backend]").
export function backendLines(session: AppSession): string[] {
  return session.backendLog().split('\n').filter(line => line.includes(`${APP}#backend`));
}

// Unhandled rejections and uncaught exceptions: src/server.ts logs them as "[misskey] unhandled rejection:" and
// "[misskey] uncaught exception:".
export function unhandled(session: AppSession): string[] {
  return backendLines(session).filter(line => /unhandled rejection|uncaught exception/i.test(line));
}

// Uncaught errors and unhandled rejections of the pages.
export function pageErrors(session: AppSession): string[] {
  return session.backendLog().split('\n').filter(line => /page error|[Uu]nhandled rejection/.test(line))
    .filter(line => !line.includes(`${APP}#backend`));
}

// The backend's process ids, from the runtime's "[misskey#backend] started (pid N, …)" lines.
export function backendPids(session: AppSession): number[] {
  return [...session.backendLog().matchAll(new RegExp(`\\[${APP}#backend\\] started \\(pid (\\d+)`, 'g'))]
    .map(m => Number(m[1]));
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// PostgreSQL and Valkey processes of a data directory: they run with their working directory in it (pg/, valkey/).
export function processesOf(dataDir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name) || Number(name) === process.pid) continue;
    try {
      const cwd = readlinkSync(`/proc/${name}/cwd`);
      const cmd = readFileSync(`/proc/${name}/cmdline`, 'utf8').replaceAll('\0', ' ').trim();
      if (cwd.startsWith(dataDir) && /postgres|valkey/.test(cmd)) found.push(`${name} ${cmd.slice(0, 160)}`);
    } catch {
      // gone meanwhile, or not ours
    }
  }
  return found;
}

// Names: letters, digits and _ (Misskey usernames allow no more), at most 20 characters. One run id per test process.
export const RUN = Date.now().toString(36).slice(-6) + Math.random().toString(36).slice(2, 4);
export function uniqueName(suffix: string): string {
  return `e${RUN}${suffix}`.slice(0, 20);
}

// A PNG (an RGB gradient, `width` × `height`) written to `path`, for the image uploads.
export function makePng(path: string, width = 480, height = 320): string {
  if (existsSync(path)) return path;
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) {
      raw[row + 1 + x * 3] = Math.round((x / width) * 255);
      raw[row + 2 + x * 3] = Math.round((y / height) * 255);
      raw[row + 3 + x * 3] = 160;
    }
  }
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
  writeFileSync(path, png);
  return path;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// Misskey's API, called from the page (POST /api/<endpoint>, the token as `i`). `token` defaults to the window's
// signed-in account (localStorage "account"). Test setup only: what the tests check goes through the UI.
export async function api<T = unknown>(page: AppWindow, endpoint: string, body: Record<string, unknown> = {},
  token?: string | null): Promise<T> {
  const code = `(async () => {
    const stored = JSON.parse(localStorage.getItem('account') ?? 'null');
    const token = ${JSON.stringify(token === undefined ? '__stored__' : token)};
    const i = token === '__stored__' ? stored?.token : token;
    const body = Object.assign(${JSON.stringify(body)}, i ? { i } : {});
    const response = await fetch(${JSON.stringify(`/api/${endpoint}`)}, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(${JSON.stringify(endpoint)} + ': ' + response.status + ' ' + text.slice(0, 300));
    return text || 'null';
  })()`;
  let text = 'null';
  await afterReload(async () => { text = await page.evaluate<string>(code); });
  return JSON.parse(text) as T;
}

export interface Account { id: string; username: string; token: string }

// Signs in through the sign-in API (no page change) and returns the account's token.
export async function signInToken(page: AppWindow, username: string, password = PASSWORD): Promise<Account> {
  const code = `fetch('/api/signin-flow', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: ${JSON.stringify(username)}, password: ${JSON.stringify(password)} }) })
    .then(r => r.json()).then(j => { if (!j.finished) throw new Error('sign-in: ' + JSON.stringify(j)); return JSON.stringify(j); })`;
  let res!: { id: string; i: string };
  await afterReload(async () => { res = JSON.parse(await page.evaluate<string>(code)); });
  return { id: res.id, username, token: res.i };
}

// The account the window is signed in as (localStorage "account"), or null.
export async function storedAccount(page: AppWindow): Promise<{ id: string; username: string; token: string } | null> {
  let account = null;
  await afterReload(async () => { account = JSON.parse(await page.evaluate<string>("localStorage.getItem('account') ?? 'null'")); });
  return account;
}

// The page reloads (sign-in, account switch): a locator used during a reload fails with "the page went away"; that
// is retried until `check` passes, anything else is thrown.
export async function afterReload(check: () => Promise<unknown>, timeoutMs = 60_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      await check();
      return;
    } catch (error) {
      if (!/page went away|no longer|closed the connection|not open|navigat|no web /i.test(String(error))) throw error;
      if (Date.now() > end) throw error;
      await sleep(500);
    }
  }
}

// Reloads the page as location.reload() does, and waits until the new page runs (a marker set in the old one is
// gone). The driver's own reload() waits for a load signal Misskey's page does not give in this runtime (acdev 1.2.3).
export async function reloadPage(app: AppWindow, timeoutMs = 60_000): Promise<void> {
  await app.evaluate('window.__e2eOldPage = true; setTimeout(() => location.reload(), 50); true');
  await expect.poll(async () => {
    try {
      return await app.evaluate<boolean>('window.__e2eOldPage !== true');
    } catch {
      return false;
    }
  }, { timeout: timeoutMs }).toBe(true);
}

// Opens a path of the app in the window as a new page load (location.assign).
export async function goto(app: AppWindow, path: string, timeoutMs = 60_000): Promise<void> {
  await app.evaluate(`window.__e2eOldPage = true; setTimeout(() => location.assign(${JSON.stringify(path)}), 50); true`);
  await expect.poll(async () => {
    try {
      return await app.evaluate<boolean>('window.__e2eOldPage !== true');
    } catch {
      return false;
    }
  }, { timeout: timeoutMs }).toBe(true);
}

export function setupPage(app: AppWindow) {
  return app.getByText('Welcome to Misskey!');
}

// The home timeline of a signed-in account is shown (its navigation bar's Note button).
export function signedIn(app: AppWindow) {
  return app.getByRole('button', { name: 'Note', exact: true }).first();
}

// The first-start setup page: the administrator account, then the setup wizard (instance name), as a person does it.
export async function setUpAdmin(app: AppWindow, instanceName = 'Dopame Misskey'): Promise<void> {
  await afterReload(() => expect(setupPage(app)).toBeVisible({ timeout: 90_000 }), 120_000);
  await app.getByRole('textbox', { name: 'Username' }).fill(ADMIN);
  await app.getByRole('textbox', { name: 'Password' }).fill(PASSWORD);
  await app.getByRole('button', { name: 'Next' }).click();
  await expect(app.getByText('Administrator account has been created')).toBeVisible({ timeout: 30_000 });
  await app.getByRole('button', { name: 'Next' }).click();
  const name = app.getByRole('textbox', { name: 'Instance name' });
  await expect(name).toBeVisible({ timeout: 15_000 });
  await name.fill(instanceName);
  await app.getByRole('button', { name: 'Apply these settings' }).click();
  await app.getByRole('button', { name: 'Begin' }).click({ timeout: 15_000 });
  await afterReload(() => expect(signedIn(app)).toBeVisible({ timeout: 60_000 }));
  await dismissUserSetup(app);
}

// The "Profile setup" dialog a new account gets on its first visit: closed (Close, then OK to "set up later").
export async function dismissUserSetup(app: AppWindow, waitMs = 8_000): Promise<void> {
  const title = app.getByText('Profile setup', { exact: true });
  const end = Date.now() + waitMs;
  while (Date.now() < end && !(await title.isVisible().catch(() => false))) await sleep(300);
  if (!(await title.isVisible().catch(() => false))) return;
  await app.getByRole('button', { name: 'Close' }).first().click();
  const ok = app.getByRole('button', { name: 'OK', exact: true });
  await ok.click({ timeout: 5_000 }).catch(() => {});
  await expect(title).toHaveCount(0, { timeout: 10_000 });
}

// Puts the window's storage on `account` (as Misskey's own sign-in does: localStorage "account" with the token) and
// reloads; the window then shows that account's home timeline. The windows of the app share their storage, and a
// window that is signed in writes its own account back into it whenever its account changes (a new follower, say):
// so this is tried again when another window overwrote it while this one reloaded.
export async function useAccount(app: AppWindow, account: Account): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    await app.evaluate(`(async () => {
      const r = await fetch('/api/i', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ i: ${JSON.stringify(account.token)} }) });
      const me = await r.json();
      localStorage.setItem('account', JSON.stringify({ ...me, token: ${JSON.stringify(account.token)} }));
      return 'ok';
    })()`);
    await reloadPage(app);
    await afterReload(() => expect(signedIn(app)).toBeVisible({ timeout: 60_000 }));
    if ((await storedAccount(app))?.id === account.id) break;
    if (attempt === 3) throw new Error(`the window did not stay signed in as @${account.username}`);
  }
  await dismissUserSetup(app, 3_000);
}

// Makes sure the window is signed in as the administrator: on a new data directory through the setup page, otherwise
// (the data directory of an earlier test or pass) by signing in. Returns the administrator's account.
export async function ensureAdmin(app: AppWindow): Promise<Account> {
  // Whatever the page shows first: the setup page, a timeline, or the entrance page of a signed-out window.
  // (Misskey's boot loader may reload the page once more after the starting page.)
  await afterReload(() => expect(setupPage(app).or(signedIn(app)).or(app.getByRole('button', { name: 'Sign In' })).first())
    .toBeVisible({ timeout: 90_000 }), 120_000);
  if (await setupPage(app).isVisible()) await setUpAdmin(app);
  const admin = await signInToken(app, ADMIN);
  if ((await storedAccount(app))?.id !== admin.id) await useAccount(app, admin);
  else await dismissUserSetup(app, 3_000);
  return admin;
}

// A second account, made by the administrator (admin/accounts/create, what Control Panel > Users > "Add a user" calls).
export async function createUser(app: AppWindow, admin: Account, suffix: string): Promise<Account> {
  const username = uniqueName(suffix);
  const user = await api<{ id: string; token: string }>(app, 'admin/accounts/create', { username, password: PASSWORD },
    admin.token);
  // Its first-visit "Profile setup" dialog is marked done, as closing it does (the client's registry value).
  await api(app, 'i/registry/set', { scope: ['client', 'base'], key: 'accountSetupWizard', value: -1 }, user.token)
    .catch(() => {});
  return { id: user.id, username, token: user.token };
}

// Another window of the app, as the desktop opens it: same backend, same storage (so the same sign-in).
export async function openSecondWindow(session: AppSession): Promise<AppWindow> {
  const opened = await session.acde.evaluate<string>('desktop',
    `import('acde:open').then(m => m.open('${APP}', null, { newWindow: true })).then(r => JSON.stringify(r))`);
  const { window } = JSON.parse(opened) as { window: number };
  const second = session.acde.window({ app: APP, id: window });
  await second.waitFor({ state: 'open', timeout: 30_000 });
  // Loaded, and a moment more for the workers it starts (blurhash): a reload while a worker's script is still loading
  // makes the runtime log an unhandled rejection (null) for that worker (acdev 1.2.3).
  await afterReload(() => expect(signedIn(second).or(setupPage(second)).first()).toBeVisible({ timeout: 60_000 }));
  await sleep(2_000);
  return second;
}

// Clicks `target` until `shows` is visible (a click that lands while the page is still settling, e.g. a closing
// dialog, can be lost under load; a person clicks again).
export async function clickUntil(target: Locator, shows: Locator, attempts = 4, waitMs = 10_000): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    await target.click();
    try {
      await expect(shows).toBeVisible({ timeout: waitMs });
      return;
    } catch (error) {
      if (attempt >= attempts) throw error;
    }
  }
}

// The navigation bar's link to the home timeline, then the Home tab.
export async function goHome(app: AppWindow): Promise<void> {
  const home = app.getByRole('button', { name: 'Home', exact: true });
  await clickUntil(app.getByRole('link', { name: 'Timeline' }).first(), home);
  await home.click();
}

// A note in the timeline: the <article> whose text holds `text`.
export function noteWith(app: AppWindow, text: string) {
  return app.locator('article').filter({ hasText: text });
}

export interface NoteData { id: string; text: string | null; files: unknown[]; reactions: Record<string, number>;
  repliesCount: number }

// The signed-in account's own note with this text (its latest 50 notes; full-text search is off for normal roles).
export async function ownNote(app: AppWindow, text: string): Promise<NoteData | undefined> {
  const me = await api<{ id: string }>(app, 'i');
  const notes = await api<NoteData[]>(app, 'users/notes', { userId: me.id, limit: 50 });
  return notes.find(n => n.text === text);
}

// Writes and posts a note through the post form (the navigation bar's Note button), with an image when `image` is
// given (the file picker answered in advance with acde.chooseFiles, as the page's own <input type=file> asks).
export async function postNote(session: AppSession, app: AppWindow, text: string, image?: string): Promise<void> {
  // The post form is a modal: while it is open, the semantic tree holds only its controls.
  const box = app.getByTestId('post-form-text').last();
  await clickUntil(signedIn(app), box);
  await box.fill(text);
  if (image) {
    await session.acde.chooseFiles([image]);
    await app.getByRole('button', { name: 'Attach files (Upload)' }).click();
    const base = image.split('/').pop()!.replace(/\.[^.]*$/, '');
    await expect(app.getByText(base, { exact: false }).first()).toBeVisible({ timeout: 30_000 });
  }
  const post = app.getByRole('button', { name: 'Note', exact: true });
  await expect(post).toBeEnabled({ timeout: 30_000 });
  await post.click();
  await expect(box).toHaveCount(0, { timeout: 15_000 });
  await expect(noteWith(app, text).first()).toBeVisible({ timeout: 30_000 });
}
