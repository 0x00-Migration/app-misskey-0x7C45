// The starting page, for a backend whose Misskey is not listening yet when a page load has waited long enough (the
// first start: initdb and 351 migrations; a slow machine). It listens on a private socket; the front door
// (front-door.ts) sends it a connection when the hold for Misskey runs out, and the page's own probe at once. Pages get
// a small "starting" page that shows what the backend is doing and reloads itself once Misskey answers (and loads the
// app actions' handlers, src/page/actions.ts, so an action that started the app is answered from here too), API calls a 503
// with that phase, WebSocket upgrades are refused. Every answer closes its connection, so the browser opens a new one
// (which the front door then passes to Misskey) instead of reusing this one.
//
// The page never waits silently: when the phase has not changed for NO_PROGRESS_MS, or the backend cannot be reached
// (it exited; the runtime restarts it), it says so (and takes the notice back once a new phase shows). src/server.ts
// also gives the start deadlines (startupPhaseDeadline), except for the database migrations.
import http from 'node:http';
import type { Socket } from 'node:net';
import { PROBE_QUERY } from './front-door';

export const STARTING_MARKER = 'acde-misskey-starting';
// The page shows its "taking longer than expected" notice after this long without a new phase.
export const NO_PROGRESS_MS = 60_000;

export const STARTING_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Misskey</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
html,body{height:100%;margin:0}
body{display:flex;align-items:center;justify-content:center;font:15px/1.6 system-ui,sans-serif;background:#f7f7f5;color:#333}
@media (prefers-color-scheme: dark){body{background:#1f2124;color:#ddd}}
main{text-align:center;padding:24px;max-width:640px}
h1{font-size:20px;font-weight:600;margin:0 0 8px}
p{margin:0 0 4px;opacity:.75}
#slow{display:none;margin-top:16px;opacity:1;color:#b45309}
</style></head>
<body><main id="${STARTING_MARKER}">
<h1>Misskey 正在启动… / Misskey is starting…</h1>
<p>第一次启动要准备数据库，通常不到一分钟。 / The first start sets up its database; this usually takes less than a minute.</p>
<p id="phase"></p>
<p id="slow">启动比预期慢。如果一直没有完成，请退出 Misskey 再打开。 / This is taking longer than expected. If it does not finish, quit Misskey and open it again.</p>
</main>
<script>
// Reload only once Misskey answers the probe with success (2xx; a redirect is followed): not this placeholder's 503, and
// not an error page either. A request that fails or errs meanwhile (the moment the socket passes to Misskey, or a
// backend the runtime is restarting) is tried again, instead of a reload landing on the runtime's error page. No new
// phase for ${NO_PROGRESS_MS / 1000} s, or no answer at all for as long: the notice shows; a new phase hides it again.
(function () {
  var phase = '', changed = Date.now();
  function show(text) {
    var slow = document.getElementById('slow');
    if (text !== phase) {
      phase = text; changed = Date.now();
      document.getElementById('phase').textContent = text;
      slow.style.display = 'none';
    }
    if (Date.now() - changed > ${NO_PROGRESS_MS}) slow.style.display = 'block';
  }
  (function poll() {
    setTimeout(function () {
      fetch('/api/meta?${PROBE_QUERY}', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', cache: 'no-store' })
        .then(function (r) {
          // An app action this page is answering (/dopame/actions.js waits for Misskey too) finishes first.
          if (r.status >= 200 && r.status < 400) return window.__dopameActionsBusy > 0 ? poll() : location.reload();
          if (r.status !== 503) { show(phase); return poll(); }
          return r.json().then(function (j) { show((j && j.error && j.error.phase) || ''); }, function () { show(phase); })
            .then(poll);
        }, function () { show(phase); poll(); });
    }, 1000);
  })();
})();
</script>
<script type="module" src="/dopame/actions.js"></script>
</body></html>
`;

export interface StartingServer {
	readonly server: http.Server;
	// What the backend is doing now, shown on the page (e.g. "Starting PostgreSQL and Valkey").
	setPhase(text: string): void;
	// Stops listening and ends every connection; resolves once the socket is free (or binding failed).
	close(): Promise<void>;
}

// Serves the starting page; `listen` gets the server (src/server.ts: server.listen(<private socket path>)).
export function startingServer(listen: (server: http.Server) => void): StartingServer {
	const sockets = new Set<Socket>();
	let phase = '';
	let failed = false;
	const server = http.createServer((req, res) => {
		const wantsPage = req.method === 'GET' && !req.url?.startsWith('/api/') && /text\/html|\*\/\*/.test(req.headers.accept ?? '*/*');
		if (wantsPage) {
			res.writeHead(503, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '1', connection: 'close' });
			res.end(STARTING_HTML);
		} else {
			res.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store', 'retry-after': '1', connection: 'close' });
			res.end(JSON.stringify({ error: { message: 'Misskey is starting', code: 'STARTING', phase } }));
		}
	});
	server.on('connection', socket => {
		sockets.add(socket);
		socket.once('close', () => sockets.delete(socket));
	});
	server.on('upgrade', (_req, socket: Socket) => socket.destroy());
	// A failed bind (or a later socket error) is logged; it must not become an uncaught exception, and close() must
	// still resolve.
	server.on('error', error => {
		failed = true;
		console.error(`[misskey] starting page: ${error.message}`);
	});
	listen(server);
	let closed: Promise<void> | undefined;
	return {
		server,
		setPhase: text => {
			phase = text;
		},
		close: () => closed ??= new Promise<void>(resolve => {
			const stop = () => {
				server.close(() => resolve());
				for (const socket of sockets) socket.destroy();
			};
			if (server.listening) return stop();
			if (failed) return resolve();
			// Still binding: close once it listens (or give up if binding fails).
			server.once('listening', stop);
			server.once('error', () => resolve());
		}),
	};
}

// Calls onTimeout once after limitMs unless cancelled (src/server.ts: Misskey did not listen in time). Returns the
// cancel function; the timer does not keep the process alive.
export function startupDeadline(limitMs: number, onTimeout: () => void): () => void {
	const timer = setTimeout(onTimeout, limitMs);
	timer.unref();
	return () => clearTimeout(timer);
}

// One deadline per phase of the start (src/server.ts): arm(phase) starts a fresh limitMs for that phase (cancelling the
// previous one), pause() runs without a deadline (the database migrations: they run in one transaction, so ending the
// backend in the middle would roll them all back, and the next start would begin again, forever on a machine that needs
// longer than the limit). onTimeout gets the phase that ran out.
export function startupPhaseDeadline(limitMs: number, onTimeout: (phase: string) => void): {
	arm(phase: string): void;
	pause(): void;
} {
	let cancel: (() => void) | undefined;
	return {
		arm(phase) {
			cancel?.();
			cancel = startupDeadline(limitMs, () => onTimeout(phase));
		},
		pause() {
			cancel?.();
			cancel = undefined;
		},
	};
}
