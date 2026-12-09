// Consistency checks for the build pipeline (scripts/build-upstream.sh, scripts/valkey.sh). The full cold build is
// tested by scripts/test-build.sh.
import { describe, expect, test } from 'bun:test';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '..');
const run = (cmd: string[]) => Bun.spawnSync(cmd, { cwd: root, stdout: 'pipe', stderr: 'pipe' });
const pkg = await Bun.file(path.join(root, 'package.json')).json();

describe('build pipeline', () => {
	test('scripts/upstream-commit matches the upstream submodule commit', async () => {
		const pinned = (await Bun.file(path.join(root, 'scripts/upstream-commit')).text()).trim();
		const r = run(['git', 'ls-files', '--stage', 'upstream']);
		const [mode, gitlink] = r.stdout.toString().split(/\s+/);
		expect(mode).toBe('160000');
		expect(gitlink).toBe(pinned);
	});

	test('postinstall builds Valkey and upstream, then the app files', () => {
		expect(pkg.scripts.postinstall).toBe('sh scripts/valkey.sh && sh scripts/build-upstream.sh && sh scripts/public-files.sh');
	});

	test('only the bundled PostgreSQL is a root dependency, and its postinstall is trusted', () => {
		expect(Object.keys(pkg.dependencies)).toEqual(['@embedded-postgres/linux-x64']);
		expect(pkg.trustedDependencies).toEqual(['@embedded-postgres/linux-x64']);
	});

	test('every patch applies on top of the ones before it', () => {
		const r = run(['sh', 'scripts/patches.sh', 'check']);
		expect(r.stdout.toString()).not.toContain('CONFLICT');
		expect(r.exitCode).toBe(0);
	});
});
