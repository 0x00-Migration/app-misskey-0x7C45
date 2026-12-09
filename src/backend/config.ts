// Misskey's configuration file, written into the data directory on every start (it only holds paths that can change
// between starts: the socket directory is made anew by the runtime each time). Upstream reads it from
// MISSKEY_CONFIG_YML (an absolute path is used as is).
//
// Values are written as JSON scalars, which YAML reads as the same values, so no quoting rules apply.
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface ConfigOptions {
	dataDir: string;
	pgSocketDir: string; // directory holding .s.PGSQL.5432
	redisSocket: string; // valkey's unix socket
	port: number; // the backend's PORT; the runtime's listen preload turns listen(port) into <sockets>/<port>.sock
}

export const CONFIG_FILE = 'misskey.yml';

// The configuration as Misskey's .config/example.yml shapes it.
export function misskeyConfig(o: ConfigOptions): Record<string, unknown> {
	return {
		// The page's origin in the app window. Misskey builds absolute URLs (files, avatars, streaming) from it.
		url: 'http://acde.local/',
		port: o.port,
		// pg connects over a unix socket when host is a directory. Trust auth on a 0700 socket: no password.
		db: { host: o.pgSocketDir, port: 5432, db: 'misskey', user: 'misskey' },
		dbReplications: false,
		// Misskey spreads these into the ioredis and bullmq options; with path they use the unix socket (no host/port:
		// nothing in Misskey reads them otherwise).
		redis: { path: o.redisSocket },
		// No Meilisearch: search with LIKE in PostgreSQL.
		fulltextSearch: { provider: 'sqlLike' },
		id: 'aidx',
		// One process (MK_DISABLE_CLUSTERING is set too).
		clusterLimit: 1,
		// Every request comes from this machine over the same unix socket (client-address.ts gives them all 127.0.0.1):
		// per-IP limits would only throttle the one local user (sign-in allows 10 an hour per address).
		enableIpRateLimit: false,
	};
}

function yamlLines(value: Record<string, unknown>, indent = ''): string[] {
	const lines: string[] = [];
	for (const [key, v] of Object.entries(value)) {
		if (v === undefined) continue;
		if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
			lines.push(`${indent}${key}:`, ...yamlLines(v as Record<string, unknown>, `${indent}  `));
		} else {
			lines.push(`${indent}${key}: ${JSON.stringify(v)}`);
		}
	}
	return lines;
}

export function configYaml(o: ConfigOptions): string {
	return `# Written by the Dopame backend (src/backend/config.ts) on every start; edits are overwritten.\n${yamlLines(misskeyConfig(o)).join('\n')}\n`;
}

// Writes <dataDir>/misskey.yml and returns its path.
export function writeConfig(o: ConfigOptions): string {
	const file = join(o.dataDir, CONFIG_FILE);
	writeFileSync(file, configYaml(o), { mode: 0o600 });
	// mode applies only when the file is created: one left by an older version (or changed by hand) is made private too.
	chmodSync(file, 0o600);
	return file;
}
