// The 「优秀」 checks that need a live session: data kept across a full quit, a clean shutdown when the last window
// closes (and reopening works), and a backend killed with SIGKILL (its PostgreSQL and Valkey left running) followed by
// a clean next start with the data intact. Run by scripts/quality-check.sh (MISSKEY_QUALITY=1); skipped otherwise,
// since the SIGKILL leaves processes behind on purpose for a moment. Screenshots go to $MISSKEY_QUALITY_OUT when set.
import { expect, test } from 'acdev/test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  afterReload, ADMIN, alive, api, backendLines, backendPids, createUser, dataDirOf, ensureAdmin, fileHome, goHome, goto, launchApp,
  makePng, noteWith, ownNote, pageErrors, postNote, processesOf, RUN, signedIn, storedAccount, unhandled, withApp,
  type AppSession,
} from '../e2e/helpers';

const ENABLED = process.env.MISSKEY_QUALITY === '1';
const OUT = process.env.MISSKEY_QUALITY_OUT;
const TIMEOUT = 400_000;

// One line per finding, collected by the script from the test output.
function note(text: string): void {
  for (const line of text.split('\n')) console.log(`quality: ${line}`);
}

async function shot(session: AppSession, name: string): Promise<void> {
  if (!OUT) return;
  mkdirSync(OUT, { recursive: true });
  await session.app.screenshot({ path: join(OUT, `${name}.png`) });
  note(`screenshot ${name}.png`);
}

// After a full quit (acde.close()) the backend still stops its services for up to ~1.5 s: wait for them to be gone.
async function expectNoServices(data: string): Promise<void> {
  await expect.poll(() => processesOf(data), { timeout: 8_000 }).toEqual([]);
}

// How PostgreSQL found its data directory on this start: "shut down" after a clean stop, "interrupted" (and a recovery)
// after a kill.
function pgStartState(session: AppSession): string {
  const line = backendLines(session).find(l => /database system was (shut down|interrupted|not properly shut down)/.test(l));
  return line ? line.replace(/.*LOG:\s*/, '').trim() : '(no line)';
}

function shutdownLines(session: AppSession): string[] {
  return backendLines(session).filter(l => /shutting down|shut down cleanly|\[services\] stopped|exited|database system is shut down/.test(l))
    .map(l => `    ${l.trim().slice(0, 200)}`);
}

test.if(ENABLED)('data is kept across a full quit; closing the last window shuts the backend down cleanly', async () => {
  const home = fileHome('quality-quit');
  const data = dataDirOf(home);
  const photo = makePng(join(home, `quit-${RUN}.png`), 400, 300);
  const text = `Kept across a quit ${RUN}`;
  const displayName = `Quality ${RUN}`;
  let friend = '';

  // 1. Change things: a note with an image, a reaction to it, a follow, and a server-side setting (Settings > Profile >
  //    Name), each through the page.
  await withApp(home, async session => {
    const { app } = session;
    const admin = await ensureAdmin(app);
    await goHome(app);
    await postNote(session, app, text, photo);
    const own = noteWith(app, text).first();
    await own.getByRole('button', { name: 'Add reaction' }).click();
    await app.getByRole('button', { name: '👍', exact: true }).first().click();
    await expect(own.getByRole('button', { name: 'Reactions' })).toBeVisible({ timeout: 15_000 });

    const other = await createUser(app, admin, 'q');
    friend = other.username;
    await goto(app, `/@${friend}`);
    await app.getByRole('button', { name: 'Follow', exact: true }).click({ timeout: 30_000 });
    await expect(app.getByText(`Are you sure that you want to follow ${friend}?`)).toBeVisible({ timeout: 15_000 });
    await app.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(app.getByRole('button', { name: 'Followed', exact: true })).toBeVisible({ timeout: 15_000 });

    await goto(app, '/settings/profile');
    const name = app.getByRole('textbox', { name: 'Name' });
    await name.fill(displayName, { timeout: 30_000 });
    await app.getByRole('button', { name: 'Save', exact: true }).first().click();
    await expect.poll(async () => (await api<{ name: string | null }>(app, 'i')).name, { timeout: 15_000 }).toBe(displayName);
    note(`changed: note "${text}" with ${photo.split('/').pop()}, reaction 👍, follow @${friend}, name "${displayName}"`);
    expect(unhandled(session)).toEqual([]);
  });
  // withApp closed the session: acdev runtime quit, so every window and the backend are gone (as `acdev stop`).
  await expectNoServices(data);
  note('after the full quit: no postgres or valkey process of the data directory');

  // 2. Reopen: still signed in, everything there. Then close the app's last window, and open it again.
  await withApp(home, async session => {
    const { app } = session;
    await afterReload(() => expect(signedIn(app)).toBeVisible({ timeout: 90_000 }), 120_000);
    // The full quit stopped PostgreSQL cleanly.
    expect(pgStartState(session)).toMatch(/^database system was shut down at/);
    note(`PostgreSQL on reopen: ${pgStartState(session)}`);
    expect((await storedAccount(app))?.username).toBe(ADMIN);
    await goHome(app);
    const own = noteWith(app, text).first();
    await expect(own).toBeVisible({ timeout: 30_000 });
    const img = own.getByRole('img', { name: `quit-${RUN}.png` });
    await expect.poll(() => img.evaluate(el => (el as HTMLImageElement).naturalWidth), { timeout: 30_000 })
      .toBeGreaterThan(0);
    expect((await ownNote(app, text))?.reactions).toEqual({ '👍': 1 });
    await expect(own.getByRole('button', { name: '1', exact: true })
      .filter({ has: app.getByRole('img', { name: '👍' }) })).toBeVisible();
    const me = await api<{ id: string; name: string }>(app, 'i');
    expect(me.name).toBe(displayName);
    const following = await api<{ followee: { username: string } }[]>(app, 'users/following', { userId: me.id, limit: 100 });
    expect(following.map(f => f.followee.username)).toContain(friend);
    await goto(app, `/@${friend}`);
    await expect(app.getByRole('button', { name: 'Followed', exact: true })).toBeVisible({ timeout: 30_000 });
    note('after a full quit and reopen: still signed in; note, image, reaction, follow and name are there');
    await goHome(app);
    await shot(session, 'data-after-reopen');

    const pids = backendPids(session);
    const closed = await session.app.close();
    note(`closed the last window: ${closed.text.split('\n')[0]}`);
    await expect.poll(() => backendLines(session).some(l => l.includes('[misskey] shut down cleanly')), { timeout: 15_000 })
      .toBe(true);
    await expect.poll(() => backendLines(session).some(l => l.includes('[services] stopped')), { timeout: 5_000 }).toBe(true);
    await expect.poll(() => processesOf(data), { timeout: 5_000 }).toEqual([]);
    for (const pid of pids) expect(alive(pid)).toBe(false);
    note(`backend after the last window closed (no postgres/valkey of the data directory left):\n${shutdownLines(session).join('\n')}`);

    const again = await session.acde.open('misskey', { timeout: 120_000 });
    await afterReload(() => expect(signedIn(again)).toBeVisible({ timeout: 90_000 }), 120_000);
    await goHome(again);
    await expect(noteWith(again, text).first()).toBeVisible({ timeout: 30_000 });
    note(`reopened after closing the last window: signed in, the note shown (backend starts: ${backendPids(session).length})`);
    expect(unhandled(session)).toEqual([]);
    expect(pageErrors(session)).toEqual([]);
  });
  await expectNoServices(data);
  if (!process.env.MISSKEY_E2E_HOME) rmSync(home, { recursive: true, force: true });
}, TIMEOUT);

test.if(ENABLED)('backend killed with SIGKILL: the next start ends the orphans and keeps the data', async () => {
  const home = fileHome('quality-kill');
  const data = dataDirOf(home);
  const text = `Before the SIGKILL ${RUN}`;

  const first = await launchApp(home);
  let orphans: string[] = [];
  try {
    const { app } = first;
    await ensureAdmin(app);
    await goHome(app);
    await postNote(first, app, text);
    const [pid] = backendPids(first);
    expect(pid).toBeGreaterThan(0);
    const services = processesOf(data);
    note(`backend pid ${pid}; its services:\n${services.map(s => `    ${s.slice(0, 120)}`).join('\n')}`);
    expect(services.length).toBeGreaterThanOrEqual(2);
    // The way the runtime ends a backend that does not stop in time, or a crash: no handler runs.
    process.kill(pid, 'SIGKILL');
    await expect.poll(() => alive(pid), { timeout: 10_000 }).toBe(false);
    orphans = processesOf(data);
    note(`after SIGKILL of ${pid}: ${orphans.length} postgres/valkey processes of the data directory left running`);
  } finally {
    await first.close();
  }
  // Whatever the runtime did meanwhile (it may have started the backend again on the next request), start the app anew
  // on the same data directory: it must come up with the data of before.
  const left = processesOf(data);
  note(`after the session ended: ${left.length} postgres/valkey processes of the data directory still running`);

  await withApp(home, async session => {
    const { app } = session;
    await afterReload(() => expect(signedIn(app)).toBeVisible({ timeout: 90_000 }), 120_000);
    note(`PostgreSQL on the next start: ${pgStartState(session)}`);
    await goHome(app);
    await expect(noteWith(app, text).first()).toBeVisible({ timeout: 30_000 });
    const after = `After the SIGKILL ${RUN}`;
    await postNote(session, app, after);
    const recovery = backendLines(session).filter(l => /ending processes left by an earlier backend|stale postmaster\.pid|database system was interrupted|automatic recovery|redo done/.test(l));
    note(`next start recovered:\n${recovery.map(l => `    ${l.trim().slice(0, 200)}`).join('\n') || '    (nothing left to end)'}`);
    // The services run detached, so the SIGKILL leaves them running: the scenario this test is about. The next start
    // must end them (and then find the data intact).
    expect(left.length).toBeGreaterThan(0);
    expect(recovery.some(l => /ending processes left by an earlier backend/.test(l))).toBe(true);
    note('the note from before the SIGKILL is there, and a new one can be posted');
    await shot(session, 'after-sigkill');
    expect(unhandled(session)).toEqual([]);
    expect(pageErrors(session)).toEqual([]);
  });
  await expectNoServices(data);
  note('after the final quit: no postgres or valkey process of the data directory');
  if (!process.env.MISSKEY_E2E_HOME) rmSync(home, { recursive: true, force: true });
}, TIMEOUT);
