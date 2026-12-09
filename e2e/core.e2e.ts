// The four core features of Misskey (README 「核心功能怎么验」) and data kept across a full restart, end to end in the
// real page runtime. See e2e/helpers.ts for why each test starts its own app session.
//
// "first account becomes admin" runs on a new data directory of its own every time. The other tests share one data
// directory (fileHome('core')): on a new one the first of them makes the administrator through the setup page, on the
// data directory of an earlier pass (scripts/quality-check.sh runs everything twice) they sign in as it. Names are
// unique per run (helpers.RUN).
import { expect, test, type AppWindow } from 'acdev/test';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  afterReload, ADMIN, api, clickUntil, createUser, ensureAdmin, fileHome, goHome, makePng, noteWith, openSecondWindow, ownNote, pageErrors, postNote,
  RUN, setUpAdmin, setupPage, signedIn, storedAccount, unhandled, useAccount, withApp,
} from './helpers';

const TIMEOUT = 300_000;
const home = fileHome('core');

async function clickReaction(app: AppWindow, note: ReturnType<typeof noteWith>, emoji: string): Promise<void> {
  await note.getByRole('button', { name: 'Add reaction' }).click();
  const picker = app.getByRole('button', { name: emoji, exact: true }).first();
  await expect(picker).toBeVisible({ timeout: 15_000 });
  await picker.click();
}

test('first account becomes admin', async () => {
  const fresh = mkdtempSync(join(tmpdir(), 'mk-fresh-'));
  try {
    await withApp(fresh, async session => {
      const { app } = session;
      // A new data directory: Misskey's setup page, no account yet.
      await afterReload(() => expect(setupPage(app)).toBeVisible({ timeout: 90_000 }), 120_000);
      expect((await api<{ requireSetup: boolean }>(app, 'meta', {}, null)).requireSetup).toBe(true);
      await setUpAdmin(app);

      // The first account is the administrator: the Control Panel is in its navigation, and opens.
      const me = await api<{ username: string; isAdmin: boolean }>(app, 'i');
      expect(me).toMatchObject({ username: ADMIN, isAdmin: true });
      await clickUntil(app.getByRole('link', { name: 'Control Panel' }), app.getByRole('link', { name: 'Dashboard' }));
      await clickUntil(app.getByRole('link', { name: 'Users' }), app.getByRole('button', { name: 'Add a user' }));
      // The setup is done once: the instance no longer asks for it.
      expect((await api<{ requireSetup: boolean }>(app, 'meta', {}, null)).requireSetup).toBe(false);
      expect(unhandled(session)).toEqual([]);
      expect(pageErrors(session)).toEqual([]);
    });
  } finally {
    rmSync(fresh, { recursive: true, force: true });
  }
}, TIMEOUT);

test('posts with an image, replies and reacts', async () => {
  const photo = makePng(join(home, `photo-${RUN}.png`));
  const text = `Hello with an image ${RUN}`;
  const reply = `A reply ${RUN}`;
  await withApp(home, async session => {
    const { app } = session;
    await ensureAdmin(app);
    await goHome(app);

    // A note with a local image (the file picker answered in advance).
    await postNote(session, app, text, photo);
    const note = noteWith(app, text).first();
    const img = note.getByRole('img', { name: `photo-${RUN}.png` });
    await expect(img).toBeVisible({ timeout: 30_000 });
    // The image is served by the backend from the data directory: it loads.
    await expect.poll(() => img.evaluate(el => (el as HTMLImageElement).naturalWidth), { timeout: 30_000 })
      .toBeGreaterThan(0);

    // A reply (Ctrl+Enter in the reply form).
    await note.getByRole('button', { name: 'Reply' }).click();
    const replyBox = app.getByRole('textbox', { name: /Reply to this note/ });
    await expect(replyBox).toBeVisible({ timeout: 15_000 });
    await replyBox.fill(reply);
    await replyBox.press('Control+Enter');
    await expect(noteWith(app, reply).first()).toBeVisible({ timeout: 30_000 });

    // A reaction from the emoji picker: the note shows it with count 1.
    await clickReaction(app, note, '🎉');
    await expect(note.getByRole('button', { name: 'Reactions' })).toBeVisible({ timeout: 15_000 });
    await expect(note.getByRole('button', { name: '1', exact: true })
      .filter({ has: app.getByRole('img', { name: '🎉' }) })).toBeVisible();

    const shown = (await ownNote(app, text))!;
    expect(shown.files).toHaveLength(1);
    expect(shown.reactions).toEqual({ '🎉': 1 });
    expect(shown.repliesCount).toBe(1);
    expect(unhandled(session)).toEqual([]);
    expect(pageErrors(session)).toEqual([]);
  });
}, TIMEOUT);

test('timeline updates live in a second window', async () => {
  await withApp(home, async session => {
    const { app } = session;
    const admin = await ensureAdmin(app);
    // Another account follows the administrator, so the administrator's notes are in its home timeline.
    const reader = await createUser(app, admin, 'r');
    await api(app, 'following/create', { userId: admin.id }, reader.token);
    // The administrator's window takes the follow in (and writes its account into the shared storage) first.
    await new Promise(resolve => setTimeout(resolve, 2_000));

    // The second window shows the reader's home timeline; the first stays the administrator's (it is not reloaded).
    const second = await openSecondWindow(session);
    await useAccount(second, reader);
    await goHome(second);
    // Not the administrator's view: no Control Panel in its navigation.
    await expect(second.getByRole('link', { name: 'Control Panel' })).toHaveCount(0);
    await second.evaluate('window.__notReloaded = true');

    const text = `Live to the other window ${RUN}`;
    await goHome(app);
    await postNote(session, app, text);
    // It appears in the second window by itself (streaming), no reload.
    await expect(noteWith(second, text).first()).toBeVisible({ timeout: 20_000 });
    expect(await second.evaluate<boolean>('window.__notReloaded === true')).toBe(true);
    // Still the other account's view (the stored account is the administrator's again: the windows share storage).
    await expect(second.getByRole('link', { name: 'Control Panel' })).toHaveCount(0);
    expect(unhandled(session)).toEqual([]);
    expect(pageErrors(session)).toEqual([]);
  });
}, TIMEOUT);

test('follow notifies the other account', async () => {
  await withApp(home, async session => {
    const { app } = session;
    const admin = await ensureAdmin(app);
    const fan = await createUser(app, admin, 'f');
    // Something of the administrator's to find in the local timeline.
    const text = `Follow me ${RUN}`;
    await api(app, 'notes/create', { text, visibility: 'public' });

    // The administrator waits on its timeline in the first window.
    await goHome(app);
    await app.evaluate('window.__notReloaded = true');

    // The other account, in a second window, opens the administrator's profile from the local timeline and follows.
    const second = await openSecondWindow(session);
    await useAccount(second, fan);
    const local = second.getByRole('button', { name: 'Local', exact: true });
    await clickUntil(second.getByRole('link', { name: 'Timeline' }).first(), local);
    const note = noteWith(second, text).first();
    await clickUntil(local, note);
    const follow = second.getByRole('button', { name: 'Follow', exact: true });
    await clickUntil(note.getByRole('link', { name: ADMIN, exact: true }).first(), follow);
    await follow.click();
    // Misskey asks to confirm ("Are you sure that you want to follow admin?"); then the button says Followed.
    await expect(second.getByText(`Are you sure that you want to follow ${ADMIN}?`)).toBeVisible({ timeout: 15_000 });
    await second.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(second.getByRole('button', { name: 'Followed', exact: true })).toBeVisible({ timeout: 15_000 });

    // The administrator's window gets the notification live (the notification toast), without a reload.
    await expect(app.getByText(/followed you/).first()).toBeVisible({ timeout: 20_000 });
    expect(await app.evaluate<boolean>('window.__notReloaded === true')).toBe(true);
    // And it is in the administrator's notifications (the windows share their storage, so the token is given: the
    // stored account is the other one's now).
    const notifications = await api<{ type: string; userId: string }[]>(app, 'i/notifications', { limit: 20 },
      admin.token);
    expect(notifications.some(n => n.type === 'follow' && n.userId === fan.id)).toBe(true);
    await app.getByRole('link', { name: 'Notifications' }).first().click();
    await expect(app.getByText(/followed you/).first()).toBeVisible({ timeout: 15_000 });
    await expect(app.getByText(fan.username).first()).toBeVisible();
    expect(unhandled(session)).toEqual([]);
    expect(pageErrors(session)).toEqual([]);
  });
}, TIMEOUT);

test('data survives a full restart', async () => {
  const photo = makePng(join(home, `kept-${RUN}.png`), 320, 240);
  const text = `Kept across a restart ${RUN}`;
  let followed = '';
  await withApp(home, async session => {
    const { app } = session;
    const admin = await ensureAdmin(app);
    await goHome(app);
    await postNote(session, app, text, photo);
    const friend = await createUser(app, admin, 'k');
    await api(app, 'following/create', { userId: friend.id });
    followed = friend.username;
  });

  // Every window closed and the backend stopped (PostgreSQL and Valkey with it), then the app started again.
  await withApp(home, async session => {
    const { app } = session;
    // Still signed in as the administrator, without signing in again.
    await afterReload(() => expect(signedIn(app)).toBeVisible({ timeout: 90_000 }), 120_000);
    expect((await storedAccount(app))?.username).toBe(ADMIN);
    await goHome(app);
    const note = noteWith(app, text).first();
    await expect(note).toBeVisible({ timeout: 30_000 });
    const img = note.getByRole('img', { name: `kept-${RUN}.png` });
    await expect(img).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => img.evaluate(el => (el as HTMLImageElement).naturalWidth), { timeout: 30_000 })
      .toBeGreaterThan(0);
    // The follow is still there: the followed account's profile offers Unfollow.
    const me = await api<{ id: string }>(app, 'i');
    const following = await api<{ followee: { username: string } }[]>(app, 'users/following', { userId: me.id, limit: 100 });
    expect(following.map(f => f.followee.username)).toContain(followed);
    expect(unhandled(session)).toEqual([]);
    expect(pageErrors(session)).toEqual([]);
  });
}, TIMEOUT);
