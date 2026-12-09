// Thin backend: starts the bundled PostgreSQL and Valkey on unix sockets, writes Misskey's configuration into the data
// directory, runs the database migrations, then runs upstream Misskey's own (rolldown-built) server in this process,
// from the shipped upstream/ directory. Single process: HTTP, streaming, job queue and daemons together.
import http from 'node:http';
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { markLocalClients } from './backend/client-address';
import { writeConfig } from './backend/config';
import { shouldExitOnError } from './backend/fatal';
import { importAtRuntime, runMigrations } from './backend/migrate';
import { dataDir, pgBinDir, upstreamRoot, valkeyBin } from './backend/paths';
import { startServices, type Services } from './backend/services';
import { closeServer, makeShutdown, type ClosableServer } from './backend/shutdown';
import { startingServer, startupPhaseDeadline, type StartingServer } from './backend/starting';

// Requests in flight get this long to finish on shutdown, the services at most SERVICES_STOP_MS before SIGKILL
// (services.stop() returns within it + 0.4 s); the whole shutdown at most SHUTDOWN_LIMIT_MS (the runtime sends SIGKILL
// 3 s after SIGTERM).
const DRAIN_MS = 300;
const SERVICES_STOP_MS = 1000;
const SHUTDOWN_LIMIT_MS = 2700;
// Each phase of the start but the migrations must finish within this long (the whole first start: 8–12 s here): the
// services' start, then Misskey's boot until it listens, each with a fresh limit. A phase that hangs (a service that
// never answers, a boot that never listens) ends the backend with exit code 1 instead of leaving the window on the
// starting page: the runtime then restarts it, or reports it after repeated crashes. The migrations have no deadline:
// they run in one transaction, so a backend ended in the middle would roll them all back and begin again on the next
// start, forever on a machine that needs longer; the starting page shows the phase meanwhile.
const STARTUP_LIMIT_MS = Number(process.env.MISSKEY_STARTUP_LIMIT_MS ?? 120_000);

let services: Services | undefined;
// The services' start while it runs: a shutdown meanwhile aborts it and waits for it to settle, then stops what it
// returned (the services run detached; nothing else would stop them).
let servicesStart: Promise<Services> | undefined;
const startAbort = new AbortController();
// The placeholder that answers until Misskey listens (starting.ts).
let starting: StartingServer | undefined;
// The HTTP server Misskey listens with (fastify's), once it called listen().
let server: (ClosableServer & { listening: boolean }) | undefined;

// Misskey's own Valkey and PostgreSQL clients stay open until the process exits (it offers no way to close them), so
// once services.stop() has stopped Valkey, its ioredis clients try to reconnect, and ioredis prints each failure to
// console.error as "[ioredis] Unhandled error event" (they have no error listener). During shutdown that is expected:
// those lines are counted and summed up in one line instead (the filter stays until the process exits).
function quietRedisErrors(): () => void {
	const error = console.error;
	let dropped = 0;
	console.error = (...args: unknown[]) => {
		if (typeof args[0] === 'string' && args[0].startsWith('[ioredis] Unhandled error event')) dropped++;
		else error(...args);
	};
	return () => {
		if (dropped) console.log(`[misskey] shutdown: ${dropped} Valkey reconnect errors while the services stopped`);
	};
}

const shutdown = makeShutdown({
	limitMs: SHUTDOWN_LIMIT_MS,
	stop: async () => {
		const summary = quietRedisErrors();
		try {
			await stopAll();
		} finally {
			summary();
		}
	},
});

async function stopAll() {
	startAbort.abort();
	await starting?.close();
	if (server) {
		const drained = await closeServer(server, DRAIN_MS);
		if (drained === 'cut') console.log(`[misskey] shutdown: connections still open after ${DRAIN_MS} ms were cut`);
	}
	const started = services ?? await servicesStart?.catch(() => undefined);
	await started?.stop();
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

// Records the http.Server that calls listen() while `load` runs (Misskey keeps its fastify instance to itself), and
// gives its clients a local address (client-address.ts).
async function capturingListen<T>(load: () => Promise<T>): Promise<T> {
	const proto = http.Server.prototype as unknown as { listen: (...args: unknown[]) => unknown };
	const own = Object.hasOwn(proto, 'listen');
	const listen = proto.listen;
	proto.listen = function (this: ClosableServer & { listening: boolean }, ...args: unknown[]) {
		server = this;
		markLocalClients(this as unknown as http.Server);
		// The starting page leaves the socket to Misskey first (fastify waits for the listen callback/event).
		const placeholder = starting;
		starting = undefined;
		if (!placeholder) return listen.apply(this, args);
		void placeholder.close().then(() => listen.apply(this, args));
		return this;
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
	// Listen at once: the window gets a "starting" page instead of a failed load while the services start, the
	// migrations run and Misskey boots.
	starting = startingServer(s => s.listen(port));
	const deadline = startupPhaseDeadline(STARTUP_LIMIT_MS, phase => {
		if (shutdown.started || server?.listening) return;
		console.error(`[misskey] start: ${phase} did not finish within ${STARTUP_LIMIT_MS / 1000} s; exiting so the runtime restarts the backend`);
		void shutdown('start timed out', 1);
	});

	deadline.arm('starting PostgreSQL and Valkey');
	starting.setPhase('PostgreSQL / Valkey…');
	servicesStart = startServices({
		dataDir: dir,
		socketDir,
		pgBin: pgBinDir(),
		valkeyBin: valkeyBin(),
		pgUser: 'misskey',
		pgDatabase: 'misskey',
		stopTimeoutMs: SERVICES_STOP_MS,
		log: line => console.log(line),
		signal: startAbort.signal,
	});
	services = await servicesStart;
	if (shutdown.started) return;
	// The services went away without stop(): this backend reused another one's that stopped or died, or a service
	// exited. Nothing can work without them: exit non-zero, and the runtime starts the backend again, which then owns
	// (and starts) the services itself.
	void services.lost.then(reason => {
		if (shutdown.started) return;
		console.error(`[misskey] database services lost: ${reason}`);
		void shutdown('services lost', 1);
	});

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
