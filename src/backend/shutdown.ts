// Clean shutdown on SIGTERM / SIGINT. The runtime sends SIGTERM when the app's last window closes (and, in sessions
// that ignore lifetime "app", on every page reload); it sends SIGKILL 3 s later. So: stop accepting connections, let
// the requests in flight finish (bounded), stop PostgreSQL and Valkey, and exit 0, all well inside those 3 s.

// What can be closed: the http.Server Misskey's fastify listens with.
export interface ClosableServer {
	close(callback?: (error?: Error) => void): unknown;
	closeIdleConnections?(): void;
	closeAllConnections?(): void;
}

// Stops accepting connections and waits for the open ones to end. Idle keep-alive connections are closed at once;
// connections still busy after graceMs (and upgraded WebSocket connections, which only end when the client goes) are
// cut. Resolves to whether everything ended on its own.
export function closeServer(server: ClosableServer, graceMs: number): Promise<'drained' | 'cut'> {
	return new Promise(resolve => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		// A keep-alive connection whose request finishes after close() stays open, idle, and holds the close: close
		// the idle ones again until everything has ended.
		const sweep = setInterval(() => server.closeIdleConnections?.(), 25);
		server.close(() => {
			clearInterval(sweep);
			if (timer) clearTimeout(timer);
			resolve('drained');
		});
		server.closeIdleConnections?.();
		timer = setTimeout(() => {
			clearInterval(sweep);
			server.closeAllConnections?.();
			resolve('cut');
		}, graceMs);
	});
}

export interface ShutdownOptions {
	// Stops what runs (the HTTP server, then the services).
	stop: () => Promise<void>;
	// Hard limit for stop(): exit anyway after it, before the runtime's SIGKILL.
	limitMs: number;
	log?: (line: string) => void;
	exit?: (code: number) => void;
}

export type Shutdown = { (reason: string, code?: number): Promise<void>; readonly started: boolean };

// Runs the shutdown once, however many signals arrive. Exit code 0 on a signal also when stop() fails or takes too
// long: there is nothing to restart, and the runtime counts a non-zero exit as a crash. A caller that wants the
// runtime to restart the backend (the services went away) passes code 1.
export function makeShutdown(options: ShutdownOptions): Shutdown {
	const log = options.log ?? (line => console.log(line));
	const exit = options.exit ?? (code => process.exit(code));
	let started = false;
	const run = async (reason: string, code = 0) => {
		if (started) return;
		started = true;
		log(`[misskey] ${reason}: shutting down`);
		let timer: ReturnType<typeof setTimeout> | undefined;
		const limit = new Promise<'limit'>(resolve => {
			timer = setTimeout(() => resolve('limit'), options.limitMs);
		});
		try {
			const result = await Promise.race([options.stop().then(() => 'done' as const), limit]);
			log(result === 'done' ? '[misskey] shut down cleanly' : `[misskey] shutdown still busy after ${options.limitMs} ms; exiting`);
		} catch (error) {
			log(`[misskey] shutdown: ${error instanceof Error ? error.message : String(error)}; exiting`);
		} finally {
			clearTimeout(timer);
		}
		exit(code);
	};
	return Object.defineProperty(run, 'started', { get: () => started }) as Shutdown;
}
