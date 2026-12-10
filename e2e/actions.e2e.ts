// The app actions (acde.config.jsonc "actions", answered by src/page/actions.ts), called as an agent calls them
// (acde.action, what `acdev action` and the system agent use), each checked by its effect in the window or through
// Misskey's API. Runs on the shared data directory of e2e/core.e2e.ts (fileHome('core')); names are unique per run.
// With MISSKEY_E2E_HOME set (scripts/quality-check.sh) the two files share it: run them one at a time (--workers 1).
import { expect, test } from 'acdev/test';
import {
  ADMIN, afterReload, api, createUser, ensureAdmin, fileHome, goHome, noteWith, pageErrors, RUN, signedIn, unhandled, withApp,
} from './helpers';

const TIMEOUT = 300_000;
const home = fileHome('core');

type Answer = { ok?: true; output?: any; approved?: boolean; error?: { code: string; message: string } };

test('the actions work on the signed-in account and show in the window', async () => {
  await withApp(home, async session => {
    const { acde, app } = session;
    const act = (name: string, args: Record<string, unknown> = {}) => acde.action('misskey', name, args) as Promise<Answer>;
    const admin = await ensureAdmin(app);
    await goHome(app);

    // Nobody signed in (the stored sign-in taken away for a moment; the window itself stays as it is): refused cleanly.
    const stored = await app.evaluate<string>("localStorage.getItem('account')");
    await app.evaluate("localStorage.removeItem('account'); true");
    const anon = await act('get_me');
    await app.evaluate(`localStorage.setItem('account', ${JSON.stringify(stored)}); true`);
    expect(anon.error?.code).toBe('not_signed_in');
    expect(anon.error?.message).toContain('sign in');

    // get_me: the signed-in account.
    const me = await act('get_me');
    expect(me).toMatchObject({ ok: true, output: { id: admin.id, username: `@${ADMIN}`, isAdmin: true } });

    // Wrong arguments and unknown actions are refused without a call to Misskey.
    expect((await act('post_note', { text: '' })).error?.code).toBe('bad_request');
    expect((await act('get_timeline', { limit: 500 })).error?.code).toBe('bad_request');
    expect((await act('no_such_action')).error?.code).toBe('no_action');

    // post_note: shows in the home timeline of the open window at once (streaming), no reload.
    await app.evaluate('window.__notReloaded = true');
    const text = `Posted by an agent ${RUN}`;
    const posted = await act('post_note', { text });
    expect(posted).toMatchObject({ ok: true, output: { text, user: `@${ADMIN}`, visibility: 'public' } });
    const noteId = posted.output.id as string;
    const note = noteWith(app, text).first();
    await expect(note).toBeVisible({ timeout: 20_000 });
    expect(await app.evaluate<boolean>('window.__notReloaded === true')).toBe(true);
    // With a content warning and followers-only.
    const hidden = `Behind a warning ${RUN}`;
    const cw = await act('post_note', { text: hidden, cw: `CW ${RUN}`, visibility: 'followers' });
    expect(cw).toMatchObject({ ok: true, output: { cw: `CW ${RUN}`, visibility: 'followers' } });
    await expect(app.getByText(`CW ${RUN}`).first()).toBeVisible({ timeout: 20_000 });

    // get_timeline: the new notes, newest first.
    const tl = await act('get_timeline', { timeline: 'home', limit: 5 });
    expect(tl.ok).toBe(true);
    expect(tl.output.notes.map((n: { id: string }) => n.id).slice(0, 2)).toEqual([cw.output.id, noteId]);
    expect((await act('get_timeline', { timeline: 'local', limit: 5 })).output.notes.some((n: { id: string }) => n.id === noteId)).toBe(true);

    // react_to_note: the reaction shows on the note in the window; another one replaces it (one per note and account),
    // the same one again is refused.
    expect(await act('react_to_note', { noteId, reaction: '👍' })).toMatchObject({ ok: true, output: { noteId, reaction: '👍' } });
    const reacted = (emoji: string) => note.getByRole('button', { name: '1', exact: true }).filter({ has: app.getByRole('img', { name: emoji }) });
    await expect(reacted('👍')).toBeVisible({ timeout: 20_000 });
    expect((await act('react_to_note', { noteId, reaction: '🎉' })).ok).toBe(true);
    await expect(reacted('🎉')).toBeVisible({ timeout: 20_000 });
    await expect(reacted('👍')).toHaveCount(0, { timeout: 20_000 });
    expect((await act('react_to_note', { noteId, reaction: '🎉' })).error?.code).toBe('already_reacted');
    expect((await act('react_to_note', { noteId: '0000000000', reaction: '🎉' })).error?.code).toBe('not_found');

    // search_notes: off by default for every role ("Can search notes"); on, it finds the note.
    await api(app, 'admin/roles/update-default-policies', { policies: { canSearchNotes: true } }, admin.token);
    await expect.poll(async () => {
      const found = await act('search_notes', { query: `agent ${RUN}` });
      return found.ok ? found.output.notes.map((n: { id: string }) => n.id) : found.error?.code;
    }, { timeout: 15_000 }).toEqual([noteId]);

    // search_users, follow_user, unfollow_user: another account, by its username.
    const other = await createUser(app, admin, 'act');
    const users = await act('search_users', { query: other.username });
    expect(users.output.users.map((u: { id: string; username: string }) => [u.id, u.username])).toEqual([[other.id, `@${other.username}`]]);
    const relation = async () => {
      const r = await api<{ isFollowing: boolean } | { isFollowing: boolean }[]>(app, 'users/relation', { userId: other.id }, admin.token);
      return (Array.isArray(r) ? r[0] : r).isFollowing;
    };
    expect(await act('follow_user', { username: `@${other.username}` })).toMatchObject({ ok: true, output: { following: true, changed: true } });
    expect(await relation()).toBe(true);
    expect((await act('follow_user', { userId: other.id })).output).toMatchObject({ following: true, changed: false });
    expect(await act('unfollow_user', { username: other.username })).toMatchObject({ ok: true, output: { following: false, changed: true } });
    expect(await relation()).toBe(false);
    expect((await act('unfollow_user', { username: other.username })).output).toMatchObject({ changed: false });
    expect((await act('follow_user', { username: 'nobody_here_at_all' })).error?.code).toBe('not_found');

    // get_notifications: the other account reacts to the agent's note; it is listed with who, what and which note.
    // (The action does not mark notifications read; the open window does that itself when they arrive, so "still
    // unread" cannot be told apart here and is not checked.)
    await api(app, 'notes/reactions/create', { noteId, reaction: '❤' }, other.token);
    let listed: any;
    await expect.poll(async () => {
      listed = (await act('get_notifications', { limit: 10 })).output?.notifications?.find((n: { type: string; user?: string; note?: { id: string } }) =>
        n.type === 'reaction' && n.user === `@${other.username}` && n.note?.id === noteId);
      return !!listed;
    }, { timeout: 15_000 }).toBe(true);
    expect(listed).toMatchObject({ type: 'reaction', user: `@${other.username}`, note: { id: noteId, url: `/notes/${noteId}` } });

    // No window open: the action starts the app, and its page answers once Misskey is up.
    await app.close();
    await expect.poll(() => acde.windows().then(ws => ws.filter(w => w.app === 'misskey').length), { timeout: 15_000 }).toBe(0);
    const cold = await act('get_me');
    expect(cold).toMatchObject({ ok: true, output: { username: `@${ADMIN}` } });
    const reopened = acde.window({ app: 'misskey' });
    await afterReload(() => expect(signedIn(reopened)).toBeVisible({ timeout: 90_000 }), 120_000);

    expect(unhandled(session)).toEqual([]);
    expect(pageErrors(session)).toEqual([]);
  });
}, TIMEOUT);
