// The backend's "front door": the one server on the runtime's socket, from the backend's first moment to its last.
//
// On Dopame OS each window has a backend of its own, and every full page load (a reload, Misskey's own reload after
// sign-up, sign-in, sign-out or some settings) is a window close and open for the runtime: it stops the backend
// (SIGTERM) and starts a new one, whatever `backend.lifetime` says. Misskey takes ~2.5 s to boot on a warm data
// directory, but the runtime gives a backend only ~10 s to listen, and the first start (initdb, migrations) is longer.
// So this process listens at once with a raw net.Server and never gives that socket away. Misskey listens on a private
// unix socket of its own (src/server.ts rewrites its listen() call), the starting page (starting.ts) on another one,
// and the front door passes the bytes of each connection on unchanged (HTTP and WebSocket alike):
//
//   - Misskey listens: to Misskey.
//   - Not yet: the connection is held (nothing is answered) until Misskey listens, then goes to Misskey; the reload
//     simply takes a few seconds, with no starting page in between. When the hold runs out (holdMs: the first start,
//     a slow machine), it goes to the starting page instead, which reloads itself once Misskey answers.
//   - The starting page's own probe (a request line with PROBE_QUERY) is never held: it goes to the starting page
//     until Misskey listens, so the page shows each phase as it comes.
//
// Connections already passed on stay where they went. The starting page answers with `Connection: close`, so a
// browser does not keep using a connection to it once Misskey is up.
import net, { type Socket } from 'node:net';

// The starting page's probe: `POST /api/meta?<PROBE_QUERY>`.
export const PROBE_QUERY = 'acde-starting-probe';

export interface FrontDoorOptions {
	// Called with the server (src/server.ts: server.listen(PORT), which the runtime's preload turns into its socket).
	listen: (server: net.Server) => void;
	// The starting page's private socket.
	startingPath: string;
	// How long a connection waits for Misskey before it goes to the starting page.
	holdMs: number;
	log?: (line: string) => void;
}

export interface FrontDoor {
	readonly server: net.Server;
	// Misskey listens on `path`: held connections go there now, and so does every new one.
	ready(path: string): void;
	// Stops accepting and ends the connections still held (nobody would answer them); passed-on connections stay
	// until their other end closes, or destroyAll().
	close(): Promise<void>;
	destroyAll(): void;
	// Connections now open (held or passed on).
	readonly connections: number;
}

function isProbe(chunk: Buffer): boolean {
	const line = chunk.subarray(0, 256).toString('latin1');
	const end = line.indexOf('\r\n');
	return (end < 0 ? line : line.slice(0, end)).includes(`?${PROBE_QUERY}`);
}

// Passes `client` (with `first`, bytes already read from it) on to the unix socket at `path`, both ways.
function bridge(client: Socket, path: string, first: Buffer | undefined, open: Set<Socket>) {
	const upstream = net.createConnection({ path, allowHalfOpen: true });
	open.add(upstream);
	upstream.once('close', () => open.delete(upstream));
	const end = () => {
		client.destroy();
		upstream.destroy();
	};
	upstream.on('error', end);
	client.on('error', end);
	client.once('close', () => upstream.destroy());
	upstream.once('close', () => client.destroy());
	if (first) upstream.write(first);
	client.pipe(upstream);
	upstream.pipe(client);
	client.resume();
}

export function frontDoor(options: FrontDoorOptions): FrontDoor {
	const log = options.log ?? (line => console.log(line));
	const open = new Set<Socket>();
	// Connections waiting for a decision: each is told where to go (Misskey or the starting page).
	const held = new Map<(path: string) => void, Socket>();
	let misskey: string | undefined;
	let closing = false;

	const server = net.createServer({ allowHalfOpen: true, pauseOnConnect: true }, client => {
		open.add(client);
		client.once('close', () => open.delete(client));
		if (closing) return void client.destroy();
		if (misskey) return bridge(client, misskey, undefined, open);
		let first: Buffer | undefined;
		let target: string | undefined;
		let done = false;
		const go = () => {
			if (done || target === undefined || first === undefined) return;
			done = true;
			// Misskey may have started listening since the hold ran out: then it answers, not the starting page.
			bridge(client, misskey ?? target, first, open);
		};
		const decide = (path: string) => {
			if (target !== undefined) return;
			target = path;
			clearTimeout(timer);
			held.delete(decide);
			go();
		};
		const timer = setTimeout(() => decide(options.startingPath), options.holdMs);
		held.set(decide, client);
		client.once('close', () => {
			clearTimeout(timer);
			held.delete(decide);
		});
		client.on('error', () => client.destroy());
		// The first bytes tell a probe from everything else; then the connection is paused again until it is passed on.
		client.once('data', chunk => {
			client.pause();
			first = Buffer.from(chunk);
			if (isProbe(first)) decide(options.startingPath);
			go();
		});
		client.resume();
	});
	// A failed bind (or a later error) is logged: no uncaught exception; the startup deadline ends a backend that
	// cannot serve.
	server.on('error', error => log(`[misskey] front door: ${error.message}`));
	options.listen(server);

	return {
		server,
		ready(path) {
			misskey = path;
			for (const decide of [...held.keys()]) decide(path);
		},
		// Resolves once the socket is no longer accepted on (not when every connection has ended, as net's close()
		// callback would).
		close: async () => {
			closing = true;
			for (const client of held.values()) client.destroy();
			held.clear();
			if (server.listening) server.close();
			else server.once('listening', () => server.close());
		},
		destroyAll() {
			for (const socket of open) socket.destroy();
		},
		get connections() {
			return open.size;
		},
	};
}
