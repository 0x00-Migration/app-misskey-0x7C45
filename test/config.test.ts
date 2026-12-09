import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configYaml, misskeyConfig, writeConfig } from '../src/backend/config';

const opts = { dataDir: '', pgSocketDir: '/run/user/1000/acde/42/misskey', redisSocket: '/run/user/1000/acde/42/misskey/redis.sock', port: 3000 };

// Upstream reads the file with js-yaml (built into its backend); Bun's YAML parser reads the same YAML 1.2 subset.
const parse = (text: string) => Bun.YAML.parse(text) as Record<string, any>;

describe('misskey.yml', () => {
	test('has the page origin, the sockets and the single-process settings', () => {
		const c = parse(configYaml(opts));
		expect(c.url).toBe('http://acde.local/');
		expect(c.port).toBe(3000);
		expect(c.db).toEqual({ host: opts.pgSocketDir, port: 5432, db: 'misskey', user: 'misskey' });
		expect(c.redis).toEqual({ path: opts.redisSocket });
		expect(c.fulltextSearch).toEqual({ provider: 'sqlLike' });
		expect(c.clusterLimit).toBe(1);
		expect(c.id).toBe('aidx');
		expect(c.enableIpRateLimit).toBe(false);
		expect(c.socket).toBeUndefined();
	});

	test('the text form says url: http://acde.local/', () => {
		expect(configYaml(opts)).toContain('url: "http://acde.local/"');
	});

	test('parses back to exactly the configuration object', () => {
		expect(parse(configYaml(opts))).toEqual(misskeyConfig(opts) as Record<string, any>);
	});

	test('holds no password or secret (trust auth on 0700 sockets)', () => {
		const text = configYaml(opts);
		expect(text).not.toMatch(/pass|secret|token|setupPassword/i);
	});

	test('writeConfig writes <dataDir>/misskey.yml, private to the user, and logs nothing', () => {
		const dir = mkdtempSync(join(tmpdir(), 'mk-config-'));
		const logged: unknown[] = [];
		const { log, error } = console;
		console.log = (...a: unknown[]) => { logged.push(a); };
		console.error = (...a: unknown[]) => { logged.push(a); };
		try {
			const file = writeConfig({ ...opts, dataDir: dir });
			expect(file).toBe(join(dir, 'misskey.yml'));
			expect(parse(readFileSync(file, 'utf8')).url).toBe('http://acde.local/');
			expect(statSync(file).mode & 0o777).toBe(0o600);
		} finally {
			console.log = log;
			console.error = error;
			rmSync(dir, { recursive: true, force: true });
		}
		expect(logged).toEqual([]);
	});

	test('writeConfig makes an existing, readable misskey.yml private again', () => {
		const dir = mkdtempSync(join(tmpdir(), 'mk-config-'));
		try {
			writeFileSync(join(dir, 'misskey.yml'), 'old', { mode: 0o644 });
			chmodSync(join(dir, 'misskey.yml'), 0o644);
			const file = writeConfig({ ...opts, dataDir: dir });
			expect(statSync(file).mode & 0o777).toBe(0o600);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
