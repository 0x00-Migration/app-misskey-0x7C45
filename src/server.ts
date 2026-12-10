// Thin backend: starts the bundled PostgreSQL and Valkey on unix sockets, writes Misskey's configuration into the data
// directory, runs the database migrations, then runs upstream Misskey's own (rolldown-built) server in this process,
// from the shipped upstream/ directory. Single process: HTTP, streaming, job queue and daemons together.
//
// The runtime's socket belongs to the front door (backend/front-door.ts) for the whole life of the process: Misskey
// listens on a private socket ($ACDE_APP_SOCKETS/mk-<pid>.sock), the starting page on another (st-<pid>.sock), and
// the front door holds each connection until Misskey listens (on Dopame OS every page reload restarts the backend).
import http from 'node:http';
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { markLocalClients } from './backend/client-address';
import { writeConfig } from './backend/config';
import { shouldExitOnError } from './backend/fatal';
import { importAtRuntime, runMigrations } from './backend/migrate';
import { dataDir, pgBinDir, upstreamRoot, valkeyBin } from './backend/paths';
import { startServices, type Services } from './backend/services';
import { frontDoor, type FrontDoor } from './backend/front-door';
import { closeServer, makeShutdown, type ClosableServer } from './backend/shutdown';
import { startingServer, startupPhaseDeadline, type StartingServer } from './backend/starting';

// Requests in flight get this long to finish on shutdown, the services at most SERVICES_STOP_MS before SIGKILL
// (services.stop() returns within it + 0.5 s: 0.3 + 1.5 + 0.5 = 2.3 s); the whole shutdown at most SHUTDOWN_LIMIT_MS
// (the runtime sends SIGKILL 3 s after SIGTERM).
const DRAIN_MS = 300;
const SERVICES_STOP_MS = 1500;
const SHUTDOWN_LIMIT_MS = 2700;
// Each phase of the start but the migrations must finish within this long (the whole first start: 8–12 s here): the
// services' start, then Misskey's boot until it listens, each with a fresh limit. A phase that hangs (a service that
// never answers, a boot that never listens) ends the backend with exit code 1 instead of leaving the window on the
// starting page: the runtime then restarts it, or reports it after repeated crashes. The migrations have no deadline:
// they run in one transaction, so a backend ended in the middle would roll them all back and begin again on the next
// start, forever on a machine that needs longer; the starting page shows the phase meanwhile.
const STARTUP_LIMIT_MS = Number(process.env.MISSKEY_STARTUP_LIMIT_MS ?? 120_000);
// How long the front door holds a connection for Misskey before it shows the starting page instead: a warm start (a
// page reload on Dopame OS restarts the backend) takes ~2.5 s in the Dopame OS guest; the first start much longer.
const HOLD_MS = Number(process.env.MISSKEY_HOLD_MS ?? 8000);
const MAX_SOCKET_PATH = 107;
// A reuser taking the services over (watchServices) gives up after this long.
const TAKEOVER_LIMIT_MS = 20_000;

let services: Services | undefined;
// The services' start while it runs: a shutdown meanwhile aborts it and waits for it to settle, then stops what it
// returned (the services run detached; nothing else would stop them).
let servicesStart: Promise<Services> | undefined;
const startAbort = new AbortController();
// The server on the runtime's socket (front-door.ts), and the starting page behind it (starting.ts).
let door: FrontDoor | undefined;
let starting: StartingServer | undefined;
// Misskey's private socket.
let misskeyPath = '';
// The HTTP server Misskey listens with (fastify's), once it called listen().
let server: (ClosableServer & { listening: boolean }) | undefined;

// Misskey's own Valkey and PostgreSQL clients stay open until the process exits (it offers no way to close them), so
// once Valkey has stopped, its ioredis clients try to reconnect, and ioredis prints each failure to console.error as
// "[ioredis] Unhandled error event" (they have no error listener). While the services stop (shutdown) or change hands
// (takeOver) that is expected: those lines are counted and summed up in one line instead. Returns the function that
// ends the quiet time and prints the sum.
let quietRedis = 0;
let droppedRedis = 0;
const consoleError = console.error;
console.error = (...args: unknown[]) => {
	if (quietRedis > 0 && typeof args[0] === 'string' && args[0].startsWith('[ioredis] Unhandled error event')) droppedRedis++;
	else consoleError(...args);
};
function quietRedisErrors(what: string): () => void {
	quietRedis++;
	let ended = false;
	return () => {
		if (ended) return;
		ended = true;
		quietRedis--;
		if (droppedRedis) console.log(`[misskey] ${what}: ${droppedRedis} Valkey reconnect errors while the services ${what === 'shutdown' ? 'stopped' : 'changed hands'}`);
		droppedRedis = 0;
	};
}

const shutdown = makeShutdown({
	limitMs: SHUTDOWN_LIMIT_MS,
	stop: async () => {
		const summary = quietRedisErrors('shutdown');
		try {
			await stopAll();
		} finally {
			summary();
		}
	},
});

async function stopAll() {
	startAbort.abort();
	// The front door first: no new connections, and the ones still held are ended. Then Misskey finishes what it is
	// answering (the passed-on connections end with its side).
	await door?.close();
	if (server) {
		const drained = await closeServer(server, DRAIN_MS);
		if (drained === 'cut') console.log(`[misskey] shutdown: connections still open after ${DRAIN_MS} ms were cut`);
	}
	door?.destroyAll();
	await starting?.close();
	const started = services ?? await servicesStart?.catch(() => undefined);
	await started?.stop();
}

// The services went away without stop(). A reuser whose owner stopped (its window closed or reloaded) takes them over
// in this process: it becomes the owner (or reuses the next owner's), at the same socket paths in the data directory,
// and Misskey's clients reconnect; the window keeps its page and its streaming connection. When that fails, or a service
// of our own exited: nothing can work without them, so exit non-zero, and the runtime starts the backend again.
function watchServices(current: Services, restart: () => Promise<Services>) {
	void current.lost.then(async reason => {
		if (shutdown.started) return;
		if (current.owner) {
			console.error(`[misskey] database services lost: ${reason}`);
			return void shutdown('services lost', 1);
		}
		console.log(`[misskey] ${reason}: taking the database services over`);
		const quiet = quietRedisErrors('takeover');
		try {
			// Kept where stopAll() finds it: a shutdown meanwhile aborts this start and stops what it returned.
			services = undefined;
			servicesStart = restart();
			const next = await servicesStart;
			if (next.pgSocketDir !== current.pgSocketDir || next.redisSocket !== current.redisSocket) {
				await next.stop();
				throw new Error(`the services moved to ${next.pgSocketDir}`);
			}
			if (shutdown.started) return void await next.stop();
			services = next;
			console.log(`[misskey] database services taken over (${next.owner ? 'owner' : 'reusing another backend\'s'})`);
			watchServices(next, restart);
			// Clients still retrying meanwhile print their last failures a moment later.
			setTimeout(quiet, 3000).unref();
		} catch (error) {
			quiet();
			if (shutdown.started) return;
			console.error(`[misskey] database services lost (${reason}) and not taken over: ${(error as Error).message}`);
			void shutdown('services lost', 1);
		}
	});
}

function onUnhandledRejection(reason: unknown) {
	// Once the services are stopping, Misskey's clients lose their connections: expected, not worth an error line.
	if (shutdown.started) return;
	console.error('[misskey] unhandled rejection:', reason);
}

function onUncaughtException(error: unknown) {
	if (shutdown.started) return;
	console.error('[misskey] uncaught exception:', error);
	if (shouldExitOnError(server)) {
		console.error('[misskey] not listening yet: exiting so the runtime restarts the backend');
		void shutdown('fatal error before listening', 1);
	}
}

process.on('unhandledRejection', onUnhandledRejection);
process.on('uncaughtException', onUncaughtException);
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

type Listener = (...args: unknown[]) => void;
const EVENTS = ['SIGTERM', 'SIGINT', 'unhandledRejection', 'uncaughtException'] as const;

// Runs `load` and takes off the process listeners for EVENTS it added. Misskey installs its own: SIGTERM/SIGINT run
// its telemetry/logging flush and exit at once (the services would be left to the runtime's SIGKILL), and its error
// handlers log what ours above logs too. Ours decide instead.
async function withoutNewListeners<T>(load: () => Promise<T>): Promise<T> {
	const before = new Map(EVENTS.map(e => [e, new Set(process.listeners(e))]));
	try {
		return await load();
	} finally {
		for (const e of EVENTS) {
			for (const listener of process.listeners(e)) {
				if (!before.get(e)!.has(listener)) process.removeListener(e, listener as Listener);
			}
		}
	}
}

// Records the http.Server that calls listen() while `load` runs (Misskey keeps its fastify instance to itself), gives
// its clients a local address (client-address.ts; its own socket is a unix socket too, without a peer address), and
// makes it listen on its private socket instead of the port: the front door passes connections on once it listens.
async function capturingListen<T>(load: () => Promise<T>): Promise<T> {
	const proto = http.Server.prototype as unknown as { listen: (...args: unknown[]) => unknown };
	const own = Object.hasOwn(proto, 'listen');
	const listen = proto.listen;
	proto.listen = function (this: ClosableServer & { listening: boolean } & http.Server, ...args: unknown[]) {
		server = this;
		markLocalClients(this);
		this.once('listening', () => door?.ready(misskeyPath));
		const callback = args.filter(arg => typeof arg === 'function');
		rmSync(misskeyPath, { force: true });
		return listen.apply(this, [{ path: misskeyPath }, ...callback]);
	};
	try {
		return await load();
	} finally {
		if (own) proto.listen = listen;
		else delete (proto as { listen?: unknown }).listen;
	}
}

// Temporary files (uploads in progress, image conversions) go to TMPDIR. Leftovers of a killed backend are removed
// once they are a day old; younger ones may belong to another backend of this data directory.
function prepareTmp(dir: string): string {
	const tmp = join(dir, 'tmp');
	mkdirSync(tmp, { recursive: true });
	const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
	for (const name of readdirSync(tmp)) {
		try {
			if (statSync(join(tmp, name)).mtimeMs < dayAgo) rmSync(join(tmp, name), { recursive: true, force: true });
		} catch { /* gone already */ }
	}
	return tmp;
}

async function main() {
	const dir = dataDir();
	const socketDir = process.env.ACDE_APP_SOCKETS;
	if (!socketDir) throw new Error('ACDE_APP_SOCKETS is not set: run the backend through the acde runtime (acdev dev)');
	const port = Number(process.env.PORT ?? 3000);
	misskeyPath = join(socketDir, `mk-${process.pid}.sock`);
	const startingPath = join(socketDir, `st-${process.pid}.sock`);
	if (Buffer.byteLength(misskeyPath) > MAX_SOCKET_PATH) throw new Error(`socket path too long for AF_UNIX: ${misskeyPath}`);
	// Listen at once (the runtime waits only ~10 s for it), and keep the socket: page loads are held until Misskey
	// listens, or get the starting page once that takes longer than HOLD_MS.
	rmSync(startingPath, { force: true });
	starting = startingServer(s => s.listen(startingPath));
	door = frontDoor({ listen: s => s.listen(port), startingPath, holdMs: HOLD_MS });
	const deadline = startupPhaseDeadline(STARTUP_LIMIT_MS, phase => {
		if (shutdown.started || server?.listening) return;
		console.error(`[misskey] start: ${phase} did not finish within ${STARTUP_LIMIT_MS / 1000} s; exiting so the runtime restarts the backend`);
		void shutdown('start timed out', 1);
	});

	deadline.arm('starting PostgreSQL and Valkey');
	starting.setPhase('PostgreSQL / Valkey…');
	const servicesOptions = {
		dataDir: dir,
		socketDir,
		pgBin: pgBinDir(),
		valkeyBin: valkeyBin(),
		pgUser: 'misskey',
		pgDatabase: 'misskey',
		stopTimeoutMs: SERVICES_STOP_MS,
		log: line => console.log(line),
		signal: startAbort.signal,
	};
	servicesStart = startServices(servicesOptions);
	services = await servicesStart;
	if (shutdown.started) return;
	watchServices(services, () => startServices({ ...servicesOptions, startTimeoutMs: TAKEOVER_LIMIT_MS }));

	const filesDir = join(dir, 'files');
	mkdirSync(filesDir, { recursive: true });
	const configFile = writeConfig({ dataDir: dir, pgSocketDir: services.pgSocketDir, redisSocket: services.redisSocket, port });
	// Before the first upstream import: built/config.js reads MISSKEY_CONFIG_YML when it loads, env.js the MK_* flags.
	Object.assign(process.env, {
		NODE_ENV: 'production',
		MISSKEY_CONFIG_YML: configFile,
		MK_DISABLE_CLUSTERING: '1',
		MISSKEY_FILES_DIR: filesDir,
		TMPDIR: prepareTmp(dir),
	});

	const backend = join(upstreamRoot(), 'packages', 'backend');
	starting?.setPhase('数据库迁移 / database migrations…');
	deadline.pause();
	await runMigrations(backend);
	if (shutdown.started) return;
	deadline.arm('Misskey\'s boot');
	starting?.setPhase('Misskey…');
	// built/entry.js runs Misskey's boot (masterMain) at load: it resolves once the server listens and the job queue
	// has started. On a failed listen or a bad config Misskey itself exits 1.
	await capturingListen(() => withoutNewListeners(() => importAtRuntime(backend, 'built', 'entry.js')));
	if (!server) console.error('[misskey] upstream did not listen on an http.Server; shutdown will not drain requests');
	deadline.pause();
}

try {
	await main();
} catch (error) {
	if (!shutdown.started) {
		console.error('[misskey] failed to start:', error);
		await shutdown('start failed', 1);
	}
}
