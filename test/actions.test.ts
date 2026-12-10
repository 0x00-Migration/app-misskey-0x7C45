// The app actions without a page: argument checks, the Misskey API calls each action makes, the answers and error
// codes (src/page/actions-core.ts), and that the declarations in acde.config.jsonc match them.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	ACTION_NAMES, ActionError, MAX_LIMIT, MisskeyApiError, TIMELINES, VISIBILITIES, checkReaction, mapApiError, parseUsername,
	run, sameReaction, validate, type ActionName, type Args,
} from '../src/page/actions-core';

const ROOT = join(import.meta.dir, '..');

interface Declared { name: string; description: string; inputSchema: { type: string; properties: Record<string, { enum?: string[]; maximum?: number }>; required?: string[]; additionalProperties?: boolean }; outputSchema?: { type: string }; annotations?: { readOnly?: boolean; destructive?: boolean } }
function declared(): Declared[] {
	const text = readFileSync(join(ROOT, 'acde.config.jsonc'), 'utf8').split('\n').filter(l => !l.trim().startsWith('//')).join('\n');
	return JSON.parse(text).actions;
}

function refused(name: ActionName, args: unknown): string {
	try {
		validate(name, args as Args);
	} catch (error) {
		expect(error).toBeInstanceOf(ActionError);
		expect((error as ActionError).code).toBe('bad_request');
		return (error as ActionError).message;
	}
	throw new Error(`${name} accepted ${JSON.stringify(args)}`);
}

describe('declarations', () => {
	test('acde.config.jsonc declares exactly the actions the page answers', () => {
		expect(declared().map(a => a.name).sort()).toEqual([...ACTION_NAMES].sort());
	});

	test('each declaration is complete and its schema matches the checks', () => {
		for (const a of declared()) {
			expect(a.name).toMatch(/^[a-z][a-z0-9_-]{0,63}$/);
			expect(a.description.length).toBeGreaterThan(40);
			expect(a.inputSchema.type).toBe('object');
			expect(a.inputSchema.additionalProperties).toBe(false);
			expect(a.outputSchema?.type).toBe('object');
			// Every declared property is accepted (no unknown-argument refusal), every other one is refused.
			const props = Object.keys(a.inputSchema.properties);
			const msg = refused(a.name as ActionName, { nosuch: 1 });
			expect(msg).toContain('unknown argument nosuch');
			for (const p of props) expect(msg).not.toContain(`unknown argument ${p}`);
			if (a.inputSchema.properties.limit) expect(a.inputSchema.properties.limit.maximum).toBe(MAX_LIMIT);
		}
		const by = Object.fromEntries(declared().map(a => [a.name, a]));
		expect(by.post_note.inputSchema.properties.visibility.enum).toEqual([...VISIBILITIES]);
		expect(by.get_timeline.inputSchema.properties.timeline.enum).toEqual([...TIMELINES]);
	});

	test('annotations: reads are readOnly, unfollow is destructive, the rest change but delete nothing', () => {
		const by = Object.fromEntries(declared().map(a => [a.name, a.annotations ?? {}]));
		for (const n of ['get_me', 'get_timeline', 'search_notes', 'get_notifications', 'search_users']) {
			expect(by[n]).toEqual({ readOnly: true });
		}
		for (const n of ['post_note', 'follow_user', 'react_to_note']) expect(by[n]).toEqual({ readOnly: false, destructive: false });
		expect(by.unfollow_user).toEqual({ readOnly: false, destructive: true });
	});
});

describe('argument checks', () => {
	test('post_note', () => {
		expect(validate('post_note', { text: 'hi' })).toEqual({ text: 'hi', visibility: 'public', cw: undefined, localOnly: undefined, replyId: undefined });
		expect(validate('post_note', { text: 'hi', visibility: 'followers', cw: 'spoiler', localOnly: true, replyId: 'abcd1234ef' }))
			.toMatchObject({ visibility: 'followers', cw: 'spoiler', localOnly: true, replyId: 'abcd1234ef' });
		expect(refused('post_note', {})).toBe('text is required');
		expect(refused('post_note', { text: '   ' })).toBe('text must not be empty');
		expect(refused('post_note', { text: 5 })).toBe('text must be a string');
		expect(refused('post_note', { text: 'x'.repeat(3001) })).toContain('at most 3000');
		expect(refused('post_note', { text: 'hi', visibility: 'specified' })).toContain('one of public, home, followers');
		expect(refused('post_note', { text: 'hi', cw: 'x'.repeat(101) })).toContain('at most 100');
		expect(refused('post_note', { text: 'hi', localOnly: 'yes' })).toBe('localOnly must be true or false');
		expect(refused('post_note', { text: 'hi', replyId: '../../i' })).toContain('not a Misskey id');
		expect(refused('post_note', null)).toBe('the arguments must be a JSON object');
		expect(refused('post_note', ['hi'])).toBe('the arguments must be a JSON object');
	});

	test('limits and timelines', () => {
		expect(validate('get_timeline', {})).toEqual({ timeline: 'home', limit: 10 });
		expect(validate('get_timeline', { timeline: 'global', limit: 50 })).toEqual({ timeline: 'global', limit: 50 });
		for (const limit of [0, 51, 2.5, '10']) expect(refused('get_timeline', { limit })).toContain('limit must be a whole number from 1 to 50');
		expect(refused('get_timeline', { timeline: 'federated' })).toContain('one of home, local, social, global');
		expect(validate('get_notifications', { limit: 3 })).toEqual({ limit: 3 });
		expect(validate('get_me', {})).toEqual({});
		expect(refused('get_me', { user: 'x' })).toContain('unknown argument user');
	});

	test('searches', () => {
		expect(validate('search_notes', { query: '  cats ' })).toEqual({ query: 'cats', limit: 10 });
		expect(validate('search_users', { query: 'ali', limit: 5 })).toEqual({ query: 'ali', limit: 5 });
		expect(refused('search_notes', {})).toBe('query is required');
		expect(refused('search_users', { query: 'x'.repeat(201) })).toContain('at most 200');
	});

	test('follow and unfollow take a username or an id', () => {
		expect(validate('follow_user', { username: '@alice' })).toEqual({ username: 'alice', host: null });
		expect(validate('unfollow_user', { username: 'bob@example.com' })).toEqual({ username: 'bob', host: 'example.com' });
		expect(validate('follow_user', { userId: 'a1b2c3d4e5' })).toEqual({ userId: 'a1b2c3d4e5' });
		expect(refused('follow_user', {})).toContain('either username');
		expect(refused('follow_user', { username: 'a', userId: 'a1b2c3d4e5' })).toContain('not both');
		expect(refused('follow_user', { username: 'not a name' })).toContain('not a Misskey username');
		expect(parseUsername('@a_b@host.example:3000')).toEqual({ username: 'a_b', host: 'host.example:3000' });
	});

	test('reactions', () => {
		expect(validate('react_to_note', { noteId: 'a1b2c3d4e5', reaction: '👍' })).toEqual({ noteId: 'a1b2c3d4e5', reaction: '👍' });
		expect(checkReaction('❤️')).toBe('❤️');
		expect(checkReaction(':blobcat:')).toBe(':blobcat:');
		expect(() => checkReaction('like')).toThrow(/one Unicode emoji/);
		expect(() => checkReaction('👍 👍')).toThrow(/one Unicode emoji/);
		expect(refused('react_to_note', { reaction: '👍' })).toBe('noteId is required');
		expect(refused('react_to_note', { noteId: 'a1b2c3d4e5' })).toBe('reaction is required');
	});
});

// A fake Misskey API: records the calls, answers from `answers` (a value or an error to throw).
function fakeApi(answers: Record<string, unknown>) {
	const calls: [string, Record<string, unknown>][] = [];
	const api = async (endpoint: string, body: Record<string, unknown>) => {
		calls.push([endpoint, body]);
		// A list answers its calls in turn (the last one again after that).
		const listed = answers[endpoint];
		const a = Array.isArray(listed) && listed.length && (listed as unknown[]).every(x => x && typeof x === 'object' && 'answer' in (x as object))
			? (listed as { answer: unknown }[])[Math.min(calls.filter(c => c[0] === endpoint).length - 1, listed.length - 1)].answer
			: listed;
		if (a instanceof Error) throw a;
		return a;
	};
	return { api, calls };
}

const NOTE = { id: 'n1n1n1n1n1', createdAt: '2026-12-10T00:00:00.000Z', user: { id: 'u1', username: 'admin', host: null, name: 'Admin' },
	text: 'hello', cw: null, visibility: 'public', reactions: { '👍': 1 }, repliesCount: 0, renoteCount: 0, files: [] };

describe('running', () => {
	test('post_note sends only what was given and answers the compact note', async () => {
		const { api, calls } = fakeApi({ 'notes/create': { createdNote: NOTE } });
		const out = await run('post_note', validate('post_note', { text: 'hello' }), api);
		expect(calls).toEqual([['notes/create', { text: 'hello', visibility: 'public' }]]);
		expect(out).toEqual({ id: 'n1n1n1n1n1', createdAt: NOTE.createdAt, user: '@admin', userName: 'Admin', text: 'hello', cw: null,
			visibility: 'public', reactions: { '👍': 1 }, repliesCount: 0, renoteCount: 0, files: 0, url: '/notes/n1n1n1n1n1' });
	});

	test('timelines map to their endpoints; notifications stay unread', async () => {
		const { api, calls } = fakeApi({ 'notes/local-timeline': [NOTE], 'i/notifications': [{ id: 'x', type: 'follow', createdAt: 't', user: { username: 'bob', host: 'h.example' } }] });
		const tl = await run('get_timeline', validate('get_timeline', { timeline: 'local', limit: 3 }), api);
		expect(tl).toMatchObject({ timeline: 'local', notes: [{ id: 'n1n1n1n1n1', user: '@admin' }] });
		const nf = await run('get_notifications', validate('get_notifications', {}), api);
		expect(nf).toEqual({ notifications: [{ id: 'x', type: 'follow', createdAt: 't', user: '@bob@h.example' }] });
		expect(calls).toEqual([['notes/local-timeline', { limit: 3 }], ['i/notifications', { limit: 10, markAsRead: false }]]);
	});

	test('follow resolves the username, is idempotent, and tells a follow request', async () => {
		const bob = { id: 'b0b0b0b0b0', username: 'bob', host: null, name: null, isLocked: false };
		let f = fakeApi({ 'users/show': bob, 'following/create': bob });
		expect(await run('follow_user', validate('follow_user', { username: '@bob' }), f.api))
			.toEqual({ id: 'b0b0b0b0b0', username: '@bob', name: null, url: '/@bob', following: true, changed: true });
		expect(f.calls).toEqual([['users/show', { username: 'bob', host: null }], ['following/create', { userId: 'b0b0b0b0b0' }]]);
		f = fakeApi({ 'users/show': bob, 'following/create': new MisskeyApiError(400, 'ALREADY_FOLLOWING', 'You are already following that user.') });
		expect(await run('follow_user', validate('follow_user', { userId: 'b0b0b0b0b0' }), f.api)).toMatchObject({ following: true, changed: false });
		f = fakeApi({ 'users/show': { ...bob, isLocked: true }, 'following/create': bob });
		expect(await run('follow_user', validate('follow_user', { username: 'bob' }), f.api)).toMatchObject({ following: false, requested: true });
		f = fakeApi({ 'users/show': bob, 'following/delete': new MisskeyApiError(400, 'NOT_FOLLOWING', 'You are not following that user.') });
		expect(await run('unfollow_user', validate('unfollow_user', { username: 'bob' }), f.api)).toMatchObject({ following: false, changed: false });
		f = fakeApi({ 'users/show': new MisskeyApiError(400, 'NO_SUCH_USER', 'No such user.') });
		await expect(run('unfollow_user', validate('unfollow_user', { username: 'ghost' }), f.api)).rejects.toBeInstanceOf(MisskeyApiError);
	});

	test('react_to_note and search', async () => {
		const { api, calls } = fakeApi({
			'notes/show': [{ answer: { ...NOTE, myReaction: null } }, { answer: { ...NOTE, myReaction: '👍' } }],
			'notes/reactions/create': null, 'users/search': [{ id: 'u2', username: 'carol', host: null, name: 'Carol' }],
		});
		expect(await run('react_to_note', validate('react_to_note', { noteId: 'n1n1n1n1n1', reaction: '👍' }), api))
			.toEqual({ noteId: 'n1n1n1n1n1', reaction: '👍', url: '/notes/n1n1n1n1n1' });
		expect(calls).toEqual([['notes/show', { noteId: 'n1n1n1n1n1' }], ['notes/reactions/create', { noteId: 'n1n1n1n1n1', reaction: '👍' }],
			['notes/show', { noteId: 'n1n1n1n1n1' }]]);
		expect(await run('search_users', validate('search_users', { query: 'car' }), api))
			.toEqual({ query: 'car', users: [{ id: 'u2', username: '@carol', name: 'Carol', url: '/@carol' }] });
		expect(calls[3]).toEqual(['users/search', { query: 'car', limit: 10, origin: 'combined' }]);
	});

	test('react_to_note never makes Misskey insert a reaction the account already has', async () => {
		const react = (reaction: string, mine: string | null, stored: string | null = reaction) => {
			const fake = fakeApi({
				'notes/show': [{ answer: { ...NOTE, myReaction: mine } }, { answer: { ...NOTE, myReaction: stored } }],
				'notes/reactions/delete': null, 'notes/reactions/create': null,
			});
			return { fake, done: run('react_to_note', validate('react_to_note', { noteId: 'n1n1n1n1n1', reaction }), fake.api) };
		};
		// Another reaction: the old one is taken off first, as Misskey's client does.
		const other = react('🎉', '👍');
		expect(await other.done).toEqual({ noteId: 'n1n1n1n1n1', reaction: '🎉', url: '/notes/n1n1n1n1n1' });
		expect(other.fake.calls.map(c => c[0])).toEqual(['notes/show', 'notes/reactions/delete', 'notes/reactions/create', 'notes/show']);
		// Misskey stored ❤ instead (a custom emoji it does not have, text that is no emoji): the answer says so.
		const substituted = react(':nosuch:', null, '\u2764');
		expect(await substituted.done).toEqual({ noteId: 'n1n1n1n1n1', reaction: '\u2764', requested: ':nosuch:', url: '/notes/n1n1n1n1n1' });
		// A local custom emoji is answered as it was asked (Misskey stores :name@.:).
		expect(await react(':blobcat:', null, ':blobcat@.:').done).toEqual({ noteId: 'n1n1n1n1n1', reaction: ':blobcat:', url: '/notes/n1n1n1n1n1' });
		// A like-only note takes ❤ alone: anything else is refused before a write.
		const likeOnly = fakeApi({ 'notes/show': { ...NOTE, myReaction: null, reactionAcceptance: 'likeOnly' } });
		await expect(run('react_to_note', validate('react_to_note', { noteId: 'n1n1n1n1n1', reaction: '👍' }), likeOnly.api)).rejects.toMatchObject({ code: 'bad_request' });
		expect(likeOnly.calls.map(c => c[0])).toEqual(['notes/show']);
		// The same one (as Misskey stores it: ❤️ = ❤, :blobcat: = :blobcat@.:): refused, nothing written.
		for (const [reaction, mine] of [['👍', '👍'], ['❤️', '❤'], [':blobcat:', ':blobcat@.:']]) {
			const same = react(reaction, mine);
			await expect(same.done).rejects.toMatchObject({ code: 'already_reacted' });
			expect(same.fake.calls.map(c => c[0])).toEqual(['notes/show']);
		}
		expect(sameReaction('👨\u200d👩\u200d👧', '👨\u200d👩\u200d👧')).toBe(true);
		expect(sameReaction(':blobcat:', ':blobdog@.:')).toBe(false);
		// No such note: notes/show answers NO_SUCH_NOTE, nothing else is called.
		const missing = fakeApi({ 'notes/show': new MisskeyApiError(400, 'NO_SUCH_NOTE', 'No such note.') });
		await expect(run('react_to_note', validate('react_to_note', { noteId: 'n1n1n1n1n1', reaction: '👍' }), missing.api)).rejects.toBeInstanceOf(MisskeyApiError);
		expect(missing.calls.map(c => c[0])).toEqual(['notes/show']);
	});

	test('Misskey errors become stable action error codes', () => {
		const code = (c: string, status = 400) => mapApiError(new MisskeyApiError(status, c, 'm')).code;
		expect(code('AUTHENTICATION_FAILED', 401)).toBe('not_signed_in');
		expect(code('UNAVAILABLE')).toBe('unavailable');
		expect(code('LTL_DISABLED')).toBe('unavailable');
		expect(code('NO_SUCH_NOTE')).toBe('not_found');
		expect(code('ALREADY_REACTED')).toBe('already_reacted');
		expect(code('RATE_LIMIT_EXCEEDED', 429)).toBe('rate_limited');
		expect(code('INTERNAL_ERROR', 500)).toBe('misskey_failed');
		expect(code('CONTAINS_PROHIBITED_WORDS')).toBe('misskey_refused');
		expect(mapApiError(new MisskeyApiError(400, 'NO_SUCH_NOTE', 'No such note.')).message).toContain('No such note. (NO_SUCH_NOTE, HTTP 400)');
	});
});
