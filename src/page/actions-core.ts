// The app actions (acde.config.jsonc "actions"): what the Dopame system agent and other agents can ask of Misskey.
// This file is the part without the page: argument checks, which Misskey API call each action makes, and the
// compact answers. src/page/actions.ts registers the handlers in the page (acde:actions) and makes the calls with the
// signed-in account's token. Every action is one or two calls of Misskey's own web API (POST /api/<endpoint>), the
// same ones its client makes: no new way in, nothing the signed-in user could not do in the window.

export type Args = { readonly [key: string]: unknown };

export class ActionError extends Error {
	constructor(readonly code: string, message: string) {
		super(message);
	}
}

// One call of Misskey's API.
export type Api = (endpoint: string, body: Record<string, unknown>) => Promise<unknown>;

// An error answer of Misskey's API ({error: {code, message}}), as src/page/actions.ts throws it.
export class MisskeyApiError extends Error {
	constructor(readonly status: number, readonly misskeyCode: string, message: string) {
		super(message);
	}
}

export const ACTION_NAMES = [
	'get_me',
	'post_note',
	'get_timeline',
	'search_notes',
	'get_notifications',
	'search_users',
	'follow_user',
	'unfollow_user',
	'react_to_note',
] as const;
export type ActionName = (typeof ACTION_NAMES)[number];

export const VISIBILITIES = ['public', 'home', 'followers'] as const;
export const TIMELINES = ['home', 'local', 'social', 'global'] as const;
const TIMELINE_ENDPOINT: Record<(typeof TIMELINES)[number], string> = {
	home: 'notes/timeline',
	local: 'notes/local-timeline',
	social: 'notes/hybrid-timeline',
	global: 'notes/global-timeline',
};
export const MAX_TEXT = 3000;
export const MAX_CW = 100;
export const MAX_LIMIT = 50;
export const DEFAULT_LIMIT = 10;
export const MAX_QUERY = 200;

// --- argument checks -------------------------------------------------------------------------------------------

const bad = (message: string) => new ActionError('bad_request', message);

function onlyKeys(args: Args, keys: readonly string[]): void {
	if (args === null || typeof args !== 'object' || Array.isArray(args)) throw bad('the arguments must be a JSON object');
	const extra = Object.keys(args).filter(k => !keys.includes(k));
	if (extra.length) throw bad(`unknown argument${extra.length > 1 ? 's' : ''} ${extra.join(', ')} (allowed: ${keys.join(', ') || 'none'})`);
}

function str(args: Args, key: string, opts: { required?: boolean; min?: number; max: number }): string | undefined {
	const v = args[key];
	if (v === undefined || v === null) {
		if (opts.required) throw bad(`${key} is required`);
		return undefined;
	}
	if (typeof v !== 'string') throw bad(`${key} must be a string`);
	const min = opts.min ?? 1;
	if (v.trim().length < min) throw bad(`${key} must not be empty`);
	if (v.length > opts.max) throw bad(`${key} is ${v.length} characters long; at most ${opts.max}`);
	return v;
}

function oneOf<T extends string>(args: Args, key: string, values: readonly T[], fallback: T): T {
	const v = args[key];
	if (v === undefined || v === null) return fallback;
	if (typeof v !== 'string' || !values.includes(v as T)) throw bad(`${key} must be one of ${values.join(', ')}`);
	return v as T;
}

function limit(args: Args): number {
	const v = args.limit;
	if (v === undefined || v === null) return DEFAULT_LIMIT;
	if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > MAX_LIMIT) throw bad(`limit must be a whole number from 1 to ${MAX_LIMIT}`);
	return v;
}

function bool(args: Args, key: string): boolean | undefined {
	const v = args[key];
	if (v === undefined || v === null) return undefined;
	if (typeof v !== 'boolean') throw bad(`${key} must be true or false`);
	return v;
}

// Misskey ids: aid/aidx/meid/ulid/objectid, lower-case letters and digits.
const ID = /^[0-9a-zA-Z]{8,32}$/;
function id(args: Args, key: string, required: boolean): string | undefined {
	const v = str(args, key, { required, max: 32 });
	if (v !== undefined && !ID.test(v)) throw bad(`${key} is not a Misskey id (letters and digits, like 9x3kq2abcd)`);
	return v;
}

// "@alice", "alice", "@alice@example.com", "alice@example.com" → {username, host}.
const USERNAME = /^@?([A-Za-z0-9_]{1,128})(?:@([A-Za-z0-9.-]{1,253}(?::\d{1,5})?))?$/;
export function parseUsername(value: string): { username: string; host: string | null } {
	const m = USERNAME.exec(value.trim());
	if (!m) throw bad(`username "${value}" is not a Misskey username (alice, @alice or @alice@example.com)`);
	return { username: m[1], host: m[2] ?? null };
}

// A reaction: one Unicode emoji (a short run of non-space characters) or a custom emoji as :name:.
const CUSTOM_EMOJI = /^:[A-Za-z0-9_+-]{1,128}(@\.)?:$/;
export function checkReaction(value: string): string {
	const v = value.trim();
	if (CUSTOM_EMOJI.test(v)) return v;
	if (/\s/.test(v) || /[A-Za-z0-9]/.test(v) || [...v].length > 16) {
		throw bad(`reaction must be one Unicode emoji (like 👍) or a custom emoji as :name:; got "${value}"`);
	}
	return v;
}

export interface UserRef { userId?: string; username?: string; host?: string | null }
function userRef(args: Args): UserRef {
	const userId = id(args, 'userId', false);
	const name = str(args, 'username', { max: 400 });
	if ((userId === undefined) === (name === undefined)) throw bad('give either username (like @alice) or userId, not both');
	return userId !== undefined ? { userId } : parseUsername(name!);
}

// What each action takes, checked: the arguments the handler then uses. Throws ActionError('bad_request').
export function validate(name: ActionName, args: Args): Record<string, unknown> {
	switch (name) {
		case 'get_me':
			onlyKeys(args, []);
			return {};
		case 'post_note': {
			onlyKeys(args, ['text', 'visibility', 'cw', 'localOnly', 'replyId']);
			return {
				text: str(args, 'text', { required: true, max: MAX_TEXT }),
				visibility: oneOf(args, 'visibility', VISIBILITIES, 'public'),
				cw: str(args, 'cw', { max: MAX_CW }),
				localOnly: bool(args, 'localOnly'),
				replyId: id(args, 'replyId', false),
			};
		}
		case 'get_timeline':
			onlyKeys(args, ['timeline', 'limit']);
			return { timeline: oneOf(args, 'timeline', TIMELINES, 'home'), limit: limit(args) };
		case 'search_notes':
		case 'search_users':
			onlyKeys(args, ['query', 'limit']);
			return { query: str(args, 'query', { required: true, max: MAX_QUERY })!.trim(), limit: limit(args) };
		case 'get_notifications':
			onlyKeys(args, ['limit']);
			return { limit: limit(args) };
		case 'follow_user':
		case 'unfollow_user':
			onlyKeys(args, ['username', 'userId']);
			return { ...userRef(args) };
		case 'react_to_note':
			onlyKeys(args, ['noteId', 'reaction']);
			return { noteId: id(args, 'noteId', true), reaction: checkReaction(str(args, 'reaction', { required: true, max: 200 })!) };
	}
}

// --- answers ---------------------------------------------------------------------------------------------------

type Obj = { [key: string]: unknown };
const asObj = (v: unknown): Obj => (v && typeof v === 'object' ? v as Obj : {});

export function handleOf(user: unknown): string {
	const u = asObj(user);
	return `@${String(u.username ?? '?')}${u.host ? `@${String(u.host)}` : ''}`;
}

export function compactUser(user: unknown) {
	const u = asObj(user);
	return { id: u.id, username: handleOf(u), name: u.name ?? null, url: `/${handleOf(u)}` };
}

export function compactNote(note: unknown): Obj {
	const n = asObj(note);
	const out: Obj = {
		id: n.id,
		createdAt: n.createdAt,
		user: handleOf(n.user),
		userName: asObj(n.user).name ?? null,
		text: n.text ?? null,
		cw: n.cw ?? null,
		visibility: n.visibility,
		reactions: n.reactions ?? {},
		repliesCount: n.repliesCount ?? 0,
		renoteCount: n.renoteCount ?? 0,
		files: Array.isArray(n.files) ? n.files.length : 0,
		url: `/notes/${String(n.id)}`,
	};
	if (n.replyId) out.replyId = n.replyId;
	if (n.renote) {
		const r = asObj(n.renote);
		out.renote = { id: r.id, user: handleOf(r.user), text: r.text ?? null, url: `/notes/${String(r.id)}` };
	}
	return out;
}

export function compactNotification(item: unknown): Obj {
	const n = asObj(item);
	const out: Obj = { id: n.id, type: n.type, createdAt: n.createdAt };
	if (n.user) out.user = handleOf(n.user);
	if (n.note) {
		const note = asObj(n.note);
		out.note = { id: note.id, text: note.text ?? null, url: `/notes/${String(note.id)}` };
	}
	if (n.reaction) out.reaction = n.reaction;
	if (n.header || n.body) Object.assign(out, { header: n.header ?? null, body: n.body ?? null });
	return out;
}

// --- running an action -----------------------------------------------------------------------------------------

// Whether two reactions are the same as Misskey stores them: a local custom emoji :name: is :name@.: in a note's
// myReaction, and a Unicode emoji loses its variation selectors (❤️ = ❤) unless it is a joined sequence.
export function sameReaction(a: string, b: string): boolean {
	const norm = (r: string) => {
		const custom = /^:([^:@\s]+)(?:@\.)?:$/.exec(r);
		if (custom) return `:${custom[1]}@.:`;
		return r.includes('\u200d') ? r : r.replace(/\ufe0f/g, '');
	};
	return norm(a.trim()) === norm(b.trim());
}

// A reaction as an agent writes it: a local custom emoji without Misskey's "@." host part.
export function shownReaction(r: string): string {
	return r.replace(/^:([^:@\s]+)@\.:$/, ':$1:');
}

async function resolveUser(api: Api, ref: UserRef): Promise<Obj> {
	if (ref.userId) return asObj(await api('users/show', { userId: ref.userId }));
	return asObj(await api('users/show', { username: ref.username, host: ref.host ?? null }));
}

// Runs a checked action with `api` (the signed-in account's calls) and gives its output.
export async function run(name: ActionName, a: Record<string, unknown>, api: Api): Promise<Obj> {
	switch (name) {
		case 'get_me': {
			const me = asObj(await api('i', {}));
			return {
				...compactUser(me),
				description: me.description ?? null,
				notesCount: me.notesCount, followersCount: me.followersCount, followingCount: me.followingCount,
				isAdmin: me.isAdmin === true, isModerator: me.isModerator === true,
			};
		}
		case 'post_note': {
			const body: Record<string, unknown> = { text: a.text, visibility: a.visibility };
			if (a.cw !== undefined) body.cw = a.cw;
			if (a.localOnly !== undefined) body.localOnly = a.localOnly;
			if (a.replyId !== undefined) body.replyId = a.replyId;
			const res = asObj(await api('notes/create', body));
			return compactNote(res.createdNote);
		}
		case 'get_timeline': {
			const notes = await api(TIMELINE_ENDPOINT[a.timeline as (typeof TIMELINES)[number]], { limit: a.limit });
			return { timeline: a.timeline, notes: (Array.isArray(notes) ? notes : []).map(compactNote) };
		}
		case 'search_notes': {
			const notes = await api('notes/search', { query: a.query, limit: a.limit });
			return { query: a.query, notes: (Array.isArray(notes) ? notes : []).map(compactNote) };
		}
		case 'search_users': {
			const users = await api('users/search', { query: a.query, limit: a.limit, origin: 'combined' });
			return { query: a.query, users: (Array.isArray(users) ? users : []).map(compactUser) };
		}
		case 'get_notifications': {
			// markAsRead: false: reading them through an action leaves them unread in the window.
			const items = await api('i/notifications', { limit: a.limit, markAsRead: false });
			return { notifications: (Array.isArray(items) ? items : []).map(compactNotification) };
		}
		case 'follow_user': {
			const user = await resolveUser(api, a);
			try {
				await api('following/create', { userId: user.id });
			} catch (error) {
				if (error instanceof MisskeyApiError && error.misskeyCode === 'ALREADY_FOLLOWING') {
					return { ...compactUser(user), following: true, changed: false };
				}
				throw error;
			}
			// A locked account gets a follow request; it follows once the account accepts it.
			return user.isLocked === true
				? { ...compactUser(user), following: false, requested: true, changed: true }
				: { ...compactUser(user), following: true, changed: true };
		}
		case 'unfollow_user': {
			const user = await resolveUser(api, a);
			try {
				await api('following/delete', { userId: user.id });
			} catch (error) {
				if (error instanceof MisskeyApiError && error.misskeyCode === 'NOT_FOLLOWING') {
					return { ...compactUser(user), following: false, changed: false };
				}
				throw error;
			}
			return { ...compactUser(user), following: false, changed: true };
		}
		case 'react_to_note': {
			// As Misskey's own client does: look at the account's reaction first; the same one again is refused, another
			// one is taken off before the new one is added. (notes/reactions/create on a note the account has reacted to
			// would also work, but only after a failed insert: a PostgreSQL ERROR line in the log every time.)
			const noteId = a.noteId as string;
			const asked = a.reaction as string;
			const note = asObj(await api('notes/show', { noteId }));
			// A note whose author allows likes only takes ❤ (Misskey would store ❤ whatever was asked).
			if (note.reactionAcceptance === 'likeOnly' && !sameReaction(asked, '\u2764')) {
				throw new ActionError('bad_request', 'this note accepts likes only: its author allows the reaction ❤ and no other');
			}
			const mine = typeof note.myReaction === 'string' ? note.myReaction : null;
			if (mine !== null && sameReaction(mine, asked)) {
				throw new ActionError('already_reacted', `the signed-in account has already reacted to this note with ${shownReaction(mine)} (a different reaction would replace it)`);
			}
			if (mine !== null) await api('notes/reactions/delete', { noteId });
			await api('notes/reactions/create', { noteId, reaction: asked });
			// What Misskey stored: it puts ❤ in place of a custom emoji it does not have or the account may not use, and of
			// text that is no emoji. The answer says so instead of echoing what was asked.
			const after = asObj(await api('notes/show', { noteId }));
			const stored = typeof after.myReaction === 'string' ? shownReaction(after.myReaction) : asked;
			const out: Obj = { noteId, reaction: stored, url: `/notes/${noteId}` };
			if (!sameReaction(stored, asked)) out.requested = asked;
			return out;
		}
	}
}

// Misskey's API errors as action errors: a stable code for the agent, Misskey's own message and code in the text.
export function mapApiError(error: MisskeyApiError): ActionError {
	const said = `Misskey says: ${error.message} (${error.misskeyCode}, HTTP ${error.status})`;
	switch (error.misskeyCode) {
		case 'AUTHENTICATION_FAILED':
		case 'CREDENTIAL_REQUIRED':
			return new ActionError('not_signed_in', `the sign-in stored in Misskey is no longer valid; sign in again in the Misskey window. ${said}`);
		case 'UNAVAILABLE':
		case 'LTL_DISABLED':
		case 'STL_DISABLED':
		case 'GTL_DISABLED':
			return new ActionError('unavailable', `this is turned off on this server for the signed-in account's role (note search: the role policy "Can search notes"; local, social and global timelines: "Can view local timeline" / "Can view global timeline"; Control Panel > Roles). ${said}`);
		case 'NO_SUCH_USER':
		case 'NO_SUCH_NOTE':
		case 'NO_SUCH_REPLY_TARGET':
		case 'FAILED_TO_RESOLVE_REMOTE_USER':
			return new ActionError('not_found', said);
		case 'ALREADY_REACTED':
			return new ActionError('already_reacted', `the signed-in account has already reacted to this note with this reaction (a different reaction would replace it). ${said}`);
		case 'RATE_LIMIT_EXCEEDED':
			return new ActionError('rate_limited', said);
		default:
			return new ActionError(error.status >= 500 ? 'misskey_failed' : 'misskey_refused', said);
	}
}
