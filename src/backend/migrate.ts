// Runs Misskey's database migrations in this process, before the server starts (upstream runs them with the typeorm
// CLI: `typeorm migration:run -d ormconfig.js`). TypeORM is bundled into upstream's built backend, so the DataSource
// comes from there (built/postgres.js), with the migrations directory given as an absolute glob: upstream's own
// relative one would be read from the working directory, which here is the data directory.
//
// process.env must be complete before this runs: built/config.js reads MISSKEY_CONFIG_YML when it loads.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Any constant: the advisory lock that keeps two backends from migrating the same database at once.
const MIGRATION_LOCK = 0x6d6b6d67; // 'mkmg'

interface QueryRunner {
	connect(): Promise<unknown>;
	query(sql: string, params?: unknown[]): Promise<unknown>;
	release(): Promise<void>;
}
interface DataSource {
	setOptions(options: Record<string, unknown>): DataSource;
	initialize(): Promise<DataSource>;
	createQueryRunner(): QueryRunner;
	runMigrations(options?: { transaction?: 'all' | 'none' | 'each' }): Promise<{ name: string }[]>;
	destroy(): Promise<void>;
}

// A path the bundler cannot follow: upstream stays out of server.js and is loaded from the shipped files.
export function importAtRuntime(...parts: string[]): Promise<Record<string, unknown>> {
	return import(pathToFileURL(join(...parts)).href);
}

// Returns the names of the migrations that ran (none on a database that is up to date).
export async function runMigrations(backendDir: string, log: (line: string) => void = console.log): Promise<string[]> {
	const built = join(backendDir, 'built');
	const { loadConfig } = await importAtRuntime(built, 'config.js') as { loadConfig(): unknown };
	const { createPostgresDataSource } = await importAtRuntime(built, 'postgres.js') as {
		createPostgresDataSource(config: unknown): DataSource;
	};
	const ds = createPostgresDataSource(loadConfig());
	// The migrations from the shipped directory. Only this option changes: TypeORM makes its query result cache (Valkey,
	// over the unix socket) in the constructor and reads options.cache again when connecting it, so turning the cache
	// off here would connect a default ioredis client to TCP localhost:6379 instead.
	ds.setOptions({ migrations: [join(backendDir, 'migration', '*.js')] });
	await ds.initialize();
	try {
		const lock = ds.createQueryRunner();
		await lock.connect();
		try {
			await lock.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK]);
			const done = await ds.runMigrations({ transaction: 'all' });
			if (done.length) {
				log(`[misskey] ran ${done.length} database migrations`);
				// Write what the migrations changed (on the first start: the whole schema) to the tables now, while the start
				// may take its time. Otherwise PostgreSQL's shutdown checkpoint has it all to write within the 1.5 s the shutdown
				// gives it before SIGKILL; on a loaded machine that was not enough, and the next start recovered from the WAL.
				await lock.query('CHECKPOINT');
			}
			return done.map(m => m.name);
		} finally {
			await lock.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK]).catch(() => {});
			await lock.release();
		}
	} finally {
		await ds.destroy();
	}
}
