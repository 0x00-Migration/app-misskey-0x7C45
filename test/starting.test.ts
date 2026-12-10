import { afterEach, describe, expect, test } from 'bun:test';
import http from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	NO_PROGRESS_MS, STARTING_HTML, STARTING_MARKER, startingServer, startupDeadline, startupPhaseDeadline, type StartingServer,
} from '../src/backend/starting';

let dir = '';
let running: StartingServer | undefined;

afterEach(async () => {
	await running?.close();
	running = undefined;
	if (dir) rmSync(dir, { recursive: true, force: true });
});

function start(): { sock: string; s: StartingServer } {
	dir = mkdtempSync(join(tmpdir(), 'mk-starting-'));
	const sock = join(dir, '3000.sock');
	running = startingServer(server => server.listen(sock));
	return { sock, s: running };
}

async function listening(s: StartingServer) {
	if (!s.server.listening) await new Promise(r => s.server.once('listening', r));
}

describe('starting server', () => {
	test('answers pages with the self-reloading starting page and the API with 503', async () => {
		const { sock, s } = start();
		await listening(s);
		const page = await fetch('http://acde.local/', { unix: sock, headers: { accept: 'text/html' } } as RequestInit);
		expect(page.status).toBe(503);
		const html = await page.text();
		expect(html).toContain(STARTING_MARKER);
		expect(html).toContain('location.reload()');
		const apiRes = await fetch('http://acde.local/api/meta', { unix: sock, method: 'POST' } as RequestInit);
		expect(apiRes.status).toBe(503);
		expect(await apiRes.json()).toMatchObject({ error: { code: 'STARTING', phase: '' } });
		s.setPhase('database migrations');
		const later = await fetch('http://acde.local/api/meta', { unix: sock, method: 'POST' } as RequestInit);
		expect(await later.json()).toMatchObject({ error: { phase: 'database migrations' } });
	});

	test('the page shows the phase and a notice after a while without progress', () => {
		expect(STARTING_HTML).toContain('id="phase"');
		expect(STARTING_HTML).toContain('id="slow"');
		expect(STARTING_HTML).toContain(`> ${NO_PROGRESS_MS})`);
		expect(STARTING_HTML).toContain('taking longer than expected');
		expect(STARTING_HTML).not.toContain('half a minute');
		// The app actions' handlers (src/page/actions.ts) are loaded here too.
		expect(STARTING_HTML).toContain('<script type="module" src="/dopame/actions.js"></script>');
	});

	test('the page reloads only on a 2xx/3xx answer, and a new phase hides the notice', async () => {
		const script = STARTING_HTML.slice(STARTING_HTML.indexOf('<script>') + 8, STARTING_HTML.indexOf('</script>'));
		const els: Record<string, { textContent: string; style: { display: string } }> = {
			phase: { textContent: '', style: { display: '' } },
			slow: { textContent: '', style: { display: 'none' } },
		};
		let now = 0;
		let reloads = 0;
		const timers: (() => void)[] = [];
		const answers: (() => Promise<unknown>)[] = [];
		const answer = (status: number, phase?: string) => answers.push(async () => ({
			status,
			json: async () => ({ error: { phase } }),
		}));
		const win: { __dopameActionsBusy?: number } = {};
		new Function('document', 'fetch', 'location', 'setTimeout', 'Date', 'window', script)(
			{ getElementById: (id: string) => els[id] },
			() => (answers.shift() ?? (() => Promise.reject(new Error('down'))))(),
			{ reload: () => reloads++ },
			(fn: () => void) => timers.push(fn),
			{ now: () => now },
			win,
		);
		const tick = async () => {
			timers.shift()!();
			for (let i = 0; i < 10; i++) await Promise.resolve();
		};
		answer(503, 'database migrations');
		await tick();
		expect(els.phase.textContent).toBe('database migrations');
		// No new phase for longer than NO_PROGRESS_MS: the notice shows.
		now = NO_PROGRESS_MS + 1;
		answer(503, 'database migrations');
		await tick();
		expect(els.slow.style.display).toBe('block');
		// An error page (Misskey answering 500, a proxy's 502): no reload, keep polling.
		answer(500);
		await tick();
		answer(502);
		await tick();
		expect(reloads).toBe(0);
		// Progress again: the notice goes away.
		answer(503, 'Misskey…');
		await tick();
		expect(els.phase.textContent).toBe('Misskey…');
		expect(els.slow.style.display).toBe('none');
		// Misskey answers while an app action is being answered on this page: no reload until it is done.
		win.__dopameActionsBusy = 1;
		answer(200);
		await tick();
		expect(reloads).toBe(0);
		win.__dopameActionsBusy = 0;
		// Misskey answers: reload.
		answer(200);
		await tick();
		expect(reloads).toBe(1);
		expect(timers).toHaveLength(0);
	});

	test('a failed bind is no uncaught error and close still resolves', async () => {
		dir = mkdtempSync(join(tmpdir(), 'mk-starting-'));
		const s = startingServer(server => server.listen(join(dir, 'missing', 'x.sock')));
		await new Promise(r => setTimeout(r, 100));
		expect(s.server.listening).toBe(false);
		await s.close();
	});

	test('close frees the socket for the next server, also with a connection open', async () => {
		const { sock, s } = start();
		await listening(s);
		// A keep-alive connection held open.
		const agent = new http.Agent({ keepAlive: true });
		await new Promise<void>((resolve, reject) => {
			http.get({ socketPath: sock, path: '/', agent }, res => { res.resume(); res.on('end', resolve); }).on('error', reject);
		});
		const t0 = Date.now();
		await s.close();
		expect(Date.now() - t0).toBeLessThan(1000);
		expect(existsSync(sock)).toBe(false);
		const next = http.createServer((_req, res) => res.end('misskey'));
		await new Promise<void>(resolve => next.listen(sock, resolve));
		const text = await (await fetch('http://acde.local/', { unix: sock } as RequestInit)).text();
		expect(text).toBe('misskey');
		await new Promise(r => next.close(r));
		agent.destroy();
	});

	test('close before the server listens waits for it and then closes', async () => {
		const { sock, s } = start();
		await s.close();
		expect(s.server.listening).toBe(false);
		expect(existsSync(sock)).toBe(false);
	});
});

describe('startup deadline', () => {
	test('fires once after the limit unless cancelled', async () => {
		let fired = 0;
		startupDeadline(50, () => fired++);
		const cancel = startupDeadline(50, () => fired += 10);
		cancel();
		await new Promise(r => setTimeout(r, 150));
		expect(fired).toBe(1);
	});
});

describe('startup phase deadline', () => {
	test('a pause (the migrations) stops the clock, and a re-armed phase gets the whole limit again', async () => {
		const timedOut: string[] = [];
		const deadline = startupPhaseDeadline(80, phase => timedOut.push(phase));
		deadline.arm('services');
		await new Promise(r => setTimeout(r, 50));
		deadline.pause();
		// Migrations far longer than the limit: nothing fires.
		await new Promise(r => setTimeout(r, 200));
		expect(timedOut).toEqual([]);
		deadline.arm('boot');
		await new Promise(r => setTimeout(r, 50));
		// 50 ms into the boot phase (100+ ms after the first arm): still within its own limit.
		expect(timedOut).toEqual([]);
		await new Promise(r => setTimeout(r, 100));
		expect(timedOut).toEqual(['boot']);
	});

	test('arm replaces the previous phase deadline; pause at the end cancels it', async () => {
		const timedOut: string[] = [];
		const deadline = startupPhaseDeadline(50, phase => timedOut.push(phase));
		deadline.arm('a');
		deadline.arm('b');
		deadline.pause();
		await new Promise(r => setTimeout(r, 120));
		expect(timedOut).toEqual([]);
	});
});
