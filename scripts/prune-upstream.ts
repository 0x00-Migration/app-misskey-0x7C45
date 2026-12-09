// Prune upstream's node_modules down to what the built backend loads at run time. Run by build-upstream.sh after the
// build:  bun scripts/prune-upstream.ts <upstream dir>   (PRUNE_DRY_RUN=1: only print what would be kept)
//
// The backend is bundled by upstream's rolldown config; only a few packages stay external (sharp, pg, ipaddr.js,
// file-type, reflect-metadata, class-transformer/-validator, @sentry/*, slacc-*, ...). The packages kept are:
//   - every installed package the code in packages/backend/built/ and packages/backend/migration/ (the migrations
//     are loaded unbundled) names (see 1. below),
//   - EXTRA: packages the backend reads as files, not imports,
//   - and everything they depend on.
// Bun installs workspaces with the isolated linker (like pnpm): each package lives in
// node_modules/.bun/<entry>/node_modules/<name>, its dependencies are symlinks next to it in that node_modules
// directory, and packages/backend/node_modules/<name> are symlinks to those entries. So the closure is: the entries
// reachable through those symlinks. Every other entry, every other workspace's node_modules and every symlink left
// dangling are deleted. Each kept root is then imported once from packages/backend to prove it still resolves.
import fs from 'node:fs';
import path from 'node:path';

// Read from disk at run time: ClientServerService serves the emoji images from
// packages/backend/node_modules/@misskey-dev/emoji-assets/built/{twemoji,fluent-emoji}.
const EXTRA = ['@misskey-dev/emoji-assets'];
// Sentry (error reporting to an external server; config sentryForBackend, not set by this app). SentryTelemetryAdapter
// imports both packages, and only when that config is set. @sentry/profiling-node ships addons built for Node's V8 ABI
// (not N-API) and @sentry/node pulls in Sentry's bundler plugins (rollup and oxc-parser native bindings): neither
// is loadable or needed here, and together they are most of the size.
const EXCLUDE = new Set(['@sentry/node', '@sentry/profiling-node']);

const up = path.resolve(process.argv[2] ?? 'upstream');
const backend = path.join(up, 'packages/backend');
const store = path.join(up, 'node_modules/.bun');
const log = (msg: string) => console.log(`prune-upstream: ${msg}`);
const die = (msg: string): never => {
	console.error(`prune-upstream: ERROR: ${msg}`);
	process.exit(1);
};

if (!fs.existsSync(store)) die(`${store} missing: expected Bun's isolated node_modules layout`);

// 1. Roots. The minified bundle loads externals in many shapes (import("x"), n(`x`) for a renamed require,
// createRequire(import.meta.url)(`x`), loadPackage(`x`, ...)), so instead of parsing calls, every package the backend
// can resolve (packages/backend/node_modules, then upstream/node_modules) is a root when its name appears as a whole
// string literal, alone or with a subpath ("x", 'x/y', `x`), anywhere in the shipped JavaScript. A false match only
// keeps a package too many.
function* jsFiles(dir: string): Generator<string> {
	for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) yield* jsFiles(p);
		else if (/\.[cm]?js$/.test(e.name)) yield p;
	}
}
let code = '';
for (const dir of ['built', 'migration']) {
	const d = path.join(backend, dir);
	if (!fs.existsSync(d)) die(`${d} missing`);
	for (const f of jsFiles(d)) code += fs.readFileSync(f, 'utf8') + '\n';
}
function installedNames(nm: string): string[] {
	if (!fs.existsSync(nm)) return [];
	return fs.readdirSync(nm, { withFileTypes: true }).flatMap((e) => {
		if (e.name.startsWith('.')) return [];
		if (e.name.startsWith('@')) return fs.readdirSync(path.join(nm, e.name)).map((s) => `${e.name}/${s}`);
		return [e.name];
	});
}
const candidates = new Set([...installedNames(path.join(backend, 'node_modules')), ...installedNames(path.join(up, 'node_modules'))]);
const escape = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const specs = new Set<string>(EXTRA);
for (const n of candidates) {
	if (!code.includes(n)) continue;
	if (new RegExp(`(?:\\bfrom\\s*|\\bimport\\s*|\\(\\s*)["'\`]${escape(n)}(?:/[^"'\`\\s]*)?["'\`]`).test(code)) specs.add(n);
}

// Where a root resolves from packages/backend: its own node_modules, then upstream's.
function locate(name: string): string | null {
	for (const nm of [path.join(backend, 'node_modules'), path.join(up, 'node_modules')]) {
		const p = path.join(nm, name);
		if (fs.existsSync(p)) return fs.realpathSync(p);
	}
	return null;
}
const roots: string[] = [];
const excluded: string[] = [];
for (const n of [...specs].sort()) {
	if (EXCLUDE.has(n)) excluded.push(n);
	else if (locate(n)) roots.push(n);
}
for (const n of EXTRA) if (!roots.includes(n)) die(`${n} is not installed for the backend`);

// 2. Closure over store entries.
const storeReal = fs.realpathSync(store);
function entryOf(real: string): string | null {
	const rel = path.relative(storeReal, real);
	if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
	const e = rel.split(path.sep)[0];
	return e === 'node_modules' ? null : e;
}
function* linksIn(nm: string): Generator<string> {
	if (!fs.existsSync(nm)) return;
	for (const e of fs.readdirSync(nm, { withFileTypes: true })) {
		if (e.name === '.bin') continue;
		const p = path.join(nm, e.name);
		if (e.name.startsWith('@') && e.isDirectory()) {
			for (const s of fs.readdirSync(p)) yield path.join(p, s);
		} else yield p;
	}
}
const keep = new Set<string>();
const queue: string[] = [];
const add = (real: string) => {
	const e = entryOf(real);
	if (e && !keep.has(e)) {
		keep.add(e);
		queue.push(e);
	}
};
for (const n of roots) add(locate(n)!);
while (queue.length) {
	const e = queue.pop()!;
	for (const p of linksIn(path.join(store, e, 'node_modules'))) {
		let real: string;
		try {
			real = fs.realpathSync(p);
		} catch {
			continue; // dangling: an optional dependency for another platform
		}
		const name = path.relative(path.join(store, e, 'node_modules'), p);
		if (EXCLUDE.has(name)) continue;
		add(real);
	}
}

if (process.env.PRUNE_DRY_RUN === '1') {
	log(`dry run: roots (${roots.length}): ${roots.join(' ')}; would keep ${keep.size} store entries`);
	process.exit(0);
}

// 3. Delete.
const before = fs.readdirSync(store).filter((e) => e !== 'node_modules').length;
for (const e of fs.readdirSync(store)) {
	if (e === 'node_modules' || keep.has(e)) continue;
	fs.rmSync(path.join(store, e), { recursive: true, force: true });
}
// node_modules of the other workspaces (build tools only) and upstream's own top-level links.
const wsDirs = ['packages', 'packages-private'].flatMap((d) => {
	const p = path.join(up, d);
	return fs.existsSync(p)
		? fs.readdirSync(p, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(p, e.name))
		: [];
});
wsDirs.push(path.join(up, 'packages/misskey-js/generator'));
for (const ws of wsDirs) {
	if (ws === backend) continue;
	fs.rmSync(path.join(ws, 'node_modules'), { recursive: true, force: true });
}
// A root the backend does not declare itself resolves through these (upstream's root package.json), so those stay.
const viaRoot = new Set(roots.filter((n) => !fs.existsSync(path.join(backend, 'node_modules', n))));
for (const e of fs.readdirSync(path.join(up, 'node_modules'))) {
	if (e === '.bun') continue;
	const p = path.join(up, 'node_modules', e);
	if (e.startsWith('@') && fs.statSync(p).isDirectory()) {
		for (const s of fs.readdirSync(p)) {
			if (!viaRoot.has(`${e}/${s}`)) fs.rmSync(path.join(p, s), { recursive: true, force: true });
		}
		if (fs.readdirSync(p).length === 0) fs.rmdirSync(p);
	} else if (!viaRoot.has(e)) {
		fs.rmSync(p, { recursive: true, force: true });
	}
}
// Dangling symlinks (anything pointing at a deleted entry), repeated until none are left (removing a link can empty
// a scope directory).
function sweep(dir: string): number {
	let n = 0;
	for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isSymbolicLink()) {
			if (!fs.existsSync(p)) {
				fs.unlinkSync(p);
				n++;
			}
		} else if (e.isDirectory()) {
			n += sweep(p);
			if (fs.readdirSync(p).length === 0 && /(^|\/)(@[^/]+|\.bin)$/.test(p)) fs.rmdirSync(p);
		}
	}
	return n;
}
let removedLinks = sweep(path.join(backend, 'node_modules')) + sweep(store);
for (const e of fs.readdirSync(path.join(backend, 'node_modules'))) {
	// links of the backend's dev dependencies that pointed into kept entries are not needed either
	const p = path.join(backend, 'node_modules', e);
	const names = e.startsWith('@') && fs.statSync(p).isDirectory() ? fs.readdirSync(p).map((s) => `${e}/${s}`) : [e];
	for (const n of names) {
		if (n === '.bin' || roots.includes(n)) continue;
		fs.rmSync(path.join(backend, 'node_modules', n), { recursive: true, force: true });
		removedLinks++;
	}
	if (e.startsWith('@') && fs.existsSync(p) && fs.readdirSync(p).length === 0) fs.rmdirSync(p);
}
fs.rmSync(path.join(backend, 'node_modules/.bin'), { recursive: true, force: true });

log(`roots (${roots.length}): ${roots.join(' ')}`);
if (excluded.length) log(`left out on purpose: ${excluded.join(' ')}`);
log(`kept ${keep.size} of ${before} store entries; removed ${removedLinks} links`);

// 4. Each root still resolves and loads from packages/backend (EXTRA are data, checked by existence).
const failed: string[] = [];
process.chdir(backend);
for (const n of roots) {
	if (EXTRA.includes(n)) {
		if (!fs.existsSync(path.join(backend, 'node_modules', n, 'package.json'))) failed.push(n);
		continue;
	}
	try {
		await import(Bun.resolveSync(n, backend));
	} catch (e) {
		try {
			require(Bun.resolveSync(n, backend)); // a bare N-API addon (slacc-linux-x64-gnu) cannot be imported
		} catch {
			failed.push(`${n} (${String(e).split('\n')[0]})`);
		}
	}
}
if (failed.length) die(`not loadable after pruning: ${failed.join(', ')}`);
log('every root loads');
process.exit(0);
