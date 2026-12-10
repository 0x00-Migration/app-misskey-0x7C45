import { afterEach, describe, expect, test } from 'bun:test';
import http from 'node:http';
import net from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { frontDoor, PROBE_QUERY, type FrontDoor } from '../src/backend/front-door';

let dir = '';
let door: FrontDoor | undefined;
const servers: net.Server[] = [];

afterEach(async () => {
	await door?.close();
	door?.destroyAll();
	door = undefined;
	for (const s of servers.splice(0)) await new Promise(r => s.close(r));
	if (dir) rmSync(dir, { recursive: true, force: true });
});

function named(name: string): http.Server {
	const s = http.createServer((req, res) => res.end(`${name} ${req.url}`));
	servers.push(s);
	return s;
}

async function listen(s: net.Server, path: string) {
	await new Promise<void>(resolve => s.listen(path, resolve));
}

async function setup(holdMs: number) {
	dir = mkdtempSync(join(tmpdir(), 'mk-door-'));
	const paths = { door: join(dir, '3000.sock'), misskey: join(dir, 'mk.sock'), starting: join(dir, 'st.sock') };
	await listen(named('starting'), paths.starting);
	door = frontDoor({ listen: s => s.listen(paths.door), startingPath: paths.starting, holdMs, log: () => {} });
	await new Promise(r => door!.server.listening ? r(null) : door!.server.once('listening', r));
	return paths;
}

const get = (sock: string, path = '/', method = 'GET') =>
	fetch(`http://acde.local${path}`, { unix: sock, method } as RequestInit).then(r => r.text());

describe('front door', () => {
	test('holds a page load until Misskey listens, then passes it on', async () => {
		const p = await setup(5000);
		const t0 = Date.now();
		const answer = get(p.door, '/timeline');
		await new Promise(r => setTimeout(r, 300));
		await listen(named('misskey'), p.misskey);
		door!.ready(p.misskey);
		expect(await answer).toBe('misskey /timeline');
		expect(Date.now() - t0).toBeGreaterThanOrEqual(290);
		// Once ready, new connections go straight to Misskey.
		expect(await get(p.door, '/x')).toBe('misskey /x');
	});

	test('a hold that runs out goes to the starting page', async () => {
		const p = await setup(150);
		expect(await get(p.door, '/')).toBe('starting /');
	});

	test('the starting page\'s probe is not held', async () => {
		const p = await setup(5000);
		const t0 = Date.now();
		expect(await get(p.door, `/api/meta?${PROBE_QUERY}`, 'POST')).toBe(`starting /api/meta?${PROBE_QUERY}`);
		expect(Date.now() - t0).toBeLessThan(1000);
	});

	test('passes raw bytes both ways (an upgraded connection)', async () => {
		const p = await setup(5000);
		const echo = net.createServer(c => c.pipe(c));
		servers.push(echo);
		await listen(echo, p.misskey);
		door!.ready(p.misskey);
		const client = net.createConnection(p.door);
		const got: Buffer[] = [];
		client.on('data', d => got.push(d));
		client.write('GET /streaming HTTP/1.1\r\nUpgrade: websocket\r\n\r\n');
		client.write(Buffer.from([0x81, 0x02, 0x68, 0x69]));
		await new Promise(r => setTimeout(r, 200));
		expect(Buffer.concat(got).toString('latin1')).toBe('GET /streaming HTTP/1.1\r\nUpgrade: websocket\r\n\r\n\x81\x02hi');
		client.destroy();
	});

	test('close stops accepting and ends held connections', async () => {
		const p = await setup(5000);
		const client = net.createConnection(p.door);
		client.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n');
		const closed = new Promise(r => client.once('close', r));
		await new Promise(r => setTimeout(r, 100));
		expect(door!.connections).toBe(1);
		await door!.close();
		await closed;
		await expect(get(p.door)).rejects.toThrow();
	});
});
