import { afterEach, describe, expect, test } from 'bun:test';
import http from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NO_PROGRESS_MS, STARTING_HTML, STARTING_MARKER, startingServer, startupDeadline, type StartingServer } from '../src/backend/starting';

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
