import { describe, expect, test } from 'bun:test';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { closeServer, makeShutdown } from '../src/backend/shutdown';

describe('closeServer', () => {
	test('waits for a request in flight, then resolves drained', async () => {
		let finished = false;
		const server = createServer((_req, res) => setTimeout(() => { finished = true; res.end('ok'); }, 150));
		await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
		const { port } = server.address() as AddressInfo;
		const answer = new Promise<string>((resolve, reject) => {
			request({ port, host: '127.0.0.1', path: '/' }, res => {
				let body = '';
				res.on('data', c => { body += c; });
				res.on('end', () => resolve(body));
			}).on('error', reject).end();
		});
		await new Promise(r => setTimeout(r, 30));
		expect(await closeServer(server, 2000)).toBe('drained');
		expect(finished).toBe(true);
		expect(await answer).toBe('ok');
	});

	test('cuts connections still busy after the grace period', async () => {
		const server = createServer(() => { /* never answers */ });
		await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
		const { port } = server.address() as AddressInfo;
		const failed = new Promise<boolean>(resolve => {
			request({ port, host: '127.0.0.1', path: '/' }, () => resolve(false)).on('error', () => resolve(true)).end();
		});
		await new Promise(r => setTimeout(r, 30));
		const started = Date.now();
		expect(await closeServer(server, 100)).toBe('cut');
		expect(Date.now() - started).toBeLessThan(1000);
		expect(await failed).toBe(true);
	});
});

describe('makeShutdown', () => {
	const setup = (stop: () => Promise<void>, limitMs = 500) => {
		const lines: string[] = [];
		const codes: number[] = [];
		const shutdown = makeShutdown({ stop, limitMs, log: l => lines.push(l), exit: c => codes.push(c) });
		return { shutdown, lines, codes };
	};

	test('stops once and exits 0, however many signals arrive', async () => {
		let stops = 0;
		const { shutdown, lines, codes } = setup(async () => { stops++; });
		expect(shutdown.started).toBe(false);
		await Promise.all([shutdown('SIGTERM'), shutdown('SIGINT'), shutdown('SIGTERM')]);
		expect(shutdown.started).toBe(true);
		expect(stops).toBe(1);
		expect(codes).toEqual([0]);
		expect(lines).toEqual(['[misskey] SIGTERM: shutting down', '[misskey] shut down cleanly']);
	});

	test('exits with the code asked for (1: the runtime restarts the backend)', async () => {
		const { shutdown, codes } = setup(async () => {});
		await shutdown('services lost', 1);
		expect(codes).toEqual([1]);
	});

	test('exits at the limit when stop() hangs', async () => {
		const { shutdown, lines, codes } = setup(() => new Promise(() => {}), 100);
		const started = Date.now();
		await shutdown('SIGTERM');
		expect(Date.now() - started).toBeLessThan(500);
		expect(codes).toEqual([0]);
		expect(lines.at(-1)).toContain('still busy after 100 ms');
	});

	test('exits 0 when stop() fails', async () => {
		const { shutdown, lines, codes } = setup(async () => { throw new Error('boom'); });
		await shutdown('SIGTERM');
		expect(codes).toEqual([0]);
		expect(lines.at(-1)).toContain('boom');
	});
});
