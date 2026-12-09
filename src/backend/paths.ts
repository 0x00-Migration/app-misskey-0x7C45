// Where things are at run time.
//
// The same code runs in two layouts:
//   project:  <project>/src/backend/paths.ts    files at <project>/upstream, <project>/vendor, …          (two levels up)
//   package:  <package>/backend/src/server.js   files at <package>/backend/upstream, …/backend/vendor, … (one level up;
//             acdev bundles every module into server.js and copies backend.files to the same relative paths under backend/)
// so each lookup takes the first of the two roots that holds the file it needs.
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The directory of this code (import.meta.url rather than Bun's import.meta.dir: the runtime may also use Node.js).
const here = dirname(fileURLToPath(import.meta.url));
const roots = [resolve(here, '..'), resolve(here, '..', '..')];

// The first root under which `marker` exists, else the project layout's root.
function rootWith(marker: string): string {
	return roots.find(root => existsSync(join(root, marker))) ?? roots[1];
}

export function upstreamRoot(): string {
	return join(rootWith('upstream/package.json'), 'upstream');
}

// PostgreSQL's bin directory (initdb, postgres) from @embedded-postgres/linux-x64; its libraries are in ../lib.
const PG_BIN = 'node_modules/@embedded-postgres/linux-x64/native/bin';
export function pgBinDir(): string {
	return join(rootWith(`${PG_BIN}/postgres`), PG_BIN);
}

// valkey-server, built by scripts/valkey.sh.
const VALKEY = 'vendor/valkey/bin/valkey-server';
export function valkeyBin(): string {
	return join(rootWith(VALKEY), VALKEY);
}

// The app's data directory: the runtime sets ACDE_APP_DATA and also makes it the working directory.
export function dataDir(): string {
	return process.env.ACDE_APP_DATA ?? process.cwd();
}
