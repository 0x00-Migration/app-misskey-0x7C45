// The page side of the app actions: registers a handler for each action (acde:actions) in every Misskey window and
// in the backend's "starting" page, and calls Misskey's web API with the token of the account signed in in the app's
// windows (localStorage "account", where Misskey's own client keeps it; all windows of the app share it). Built to
// vendor/public/dopame/actions.js (scripts/public-files.sh) and loaded by a <script type="module"> in Misskey's page
// (patch 0018) and in the starting page (src/backend/starting.ts).
//
// No sign-in: the action is refused (not_signed_in), nothing else is tried. Misskey not listening yet (the starting
// page, or a backend the runtime is restarting): the call waits for it, up to STARTING_WAIT_MS, and keeps the starting
// page from reloading meanwhile (window.__dopameActionsBusy).
import { ACTION_NAMES, ActionError, MisskeyApiError, mapApiError, run, validate, type ActionName, type Args } from './actions-core';

const STARTING_WAIT_MS = 120_000;
// The API calls of actions-core.ts that change nothing: sent again after a broken connection (the writes are not).
const READS = new Set(['i', 'notes/show', 'notes/timeline', 'notes/local-timeline', 'notes/hybrid-timeline', 'notes/global-timeline',
	'notes/search', 'users/search', 'users/show', 'i/notifications']);

declare global {
	interface Window { __dopameActionsBusy?: number }
}

function token(): string {
	let account: { token?: unknown } | null = null;
	try {
		account = JSON.parse(localStorage.getItem('account') ?? 'null');
	} catch {
		account = null;
	}
	if (!account || typeof account.token !== 'string' || !account.token) {
		throw new ActionError('not_signed_in', 'nobody is signed in to Misskey; sign in (or finish the first-start setup) in the Misskey window first');
	}
	return account.token;
}

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
	const timer = setTimeout(resolve, ms);
	signal.addEventListener('abort', () => { clearTimeout(timer); reject(new ActionError('cancelled', 'the action was cancelled')); }, { once: true });
});

function caller(i: string, signal: AbortSignal) {
	return async (endpoint: string, body: Record<string, unknown>): Promise<unknown> => {
		const end = Date.now() + STARTING_WAIT_MS;
		for (;;) {
			let response: Response;
			try {
				response = await fetch(`/api/${endpoint}`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ ...body, i }),
					cache: 'no-store',
					signal,
				});
			} catch (error) {
				if (signal.aborted) throw new ActionError('cancelled', 'the action was cancelled');
				// The backend is being restarted. A read is tried again for a while; a change is not (the request may have
				// reached Misskey before the connection broke: sending it again could post a note twice). The 503 of the
				// starting page below is always tried again: Misskey never saw that request.
				if (READS.has(endpoint) && Date.now() < end) { await sleep(1000, signal); continue; }
				throw new ActionError('misskey_unreachable', `Misskey's server did not answer${READS.has(endpoint) ? '' : ' (the change may or may not have been made; check before trying again)'}: ${String(error)}`);
			}
			const text = await response.text();
			let json: { error?: { code?: string; message?: string } } | null = null;
			try { json = text ? JSON.parse(text) : null; } catch { json = null; }
			if (response.status === 503 && json?.error?.code === 'STARTING') {
				if (Date.now() < end) { await sleep(1000, signal); continue; }
				throw new ActionError('starting', `Misskey is still starting (${String((json.error as { phase?: string }).phase ?? '')}); try again in a minute`);
			}
			if (!response.ok) {
				throw new MisskeyApiError(response.status, json?.error?.code ?? `HTTP_${response.status}`, json?.error?.message ?? text.slice(0, 200));
			}
			return json;
		}
	};
}

async function answer(name: ActionName, args: Args, signal: AbortSignal) {
	window.__dopameActionsBusy = (window.__dopameActionsBusy ?? 0) + 1;
	try {
		const checked = validate(name, args ?? {});
		const output = await run(name, checked, caller(token(), signal));
		return { ok: true as const, output };
	} catch (error) {
		const e = error instanceof MisskeyApiError ? mapApiError(error)
			: error instanceof ActionError ? error
			: new ActionError('failed', String(error));
		return { error: { code: e.code, message: e.message } };
	} finally {
		window.__dopameActionsBusy = (window.__dopameActionsBusy ?? 1) - 1;
	}
}

// acde:actions exists only in the Dopame runtime; anywhere else this module does nothing.
import('acde:actions').then(({ actions }) => {
	for (const name of ACTION_NAMES) actions.handle(name, (args, call) => answer(name, args, call.signal));
}, () => {});
