import { expect, test } from 'bun:test';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { markLocal, markLocalClients } from '../src/backend/client-address';

test('markLocal gives an address-less connection 127.0.0.1 and leaves real addresses alone', () => {
	const unix = { socket: { remoteAddress: undefined as string | undefined } };
	markLocal(unix);
	expect(unix.socket.remoteAddress).toBe('127.0.0.1');
	const tcp = { socket: { remoteAddress: '10.0.0.5' } };
	markLocal(tcp);
	expect(tcp.socket.remoteAddress).toBe('10.0.0.5');
	markLocal({ socket: null });
});

test('requests over a unix socket reach the handler with 127.0.0.1', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'mk-addr-'));
	const sock = join(dir, 's.sock');
	const server = createServer((req, res) => res.end(String(req.socket.remoteAddress)));
	markLocalClients(server);
	await new Promise<void>(r => server.listen(sock, r));
	try {
		const answer = await fetch('http://localhost/', { unix: sock } as RequestInit).then(r => r.text());
		expect(answer).toBe('127.0.0.1');
	} finally {
		await new Promise(r => server.close(r));
		rmSync(dir, { recursive: true, force: true });
	}
});
