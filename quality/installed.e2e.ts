// The package as `acdev install` put it on this machine, opened the way the Dopame desktop opens an app: a session
// that runs no project, only an empty desktop, with the XDG_DATA_HOME the package was installed into. It proves that
// acde.config.jsonc's backend.files ship everything the backend needs (the other tests run from the project). Skipped
// unless MISSKEY_INSTALLED_XDG names that folder (docs/superpowers/notes/quality-evidence.md, "Fresh clone, build,
// install"):
//
//   (cd <clone> && XDG_DATA_HOME=<xdg> acdev install)
//   MISSKEY_INSTALLED_XDG=<xdg> acdev test quality/installed.e2e.ts --timeout 400000
//
// On a fresh install: the setup page, the administrator, a note with an image; quit; reopen: still signed in, the note
// and its image still there.
import { expect, test } from 'acdev/test';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  afterReload, ADMIN, APP, api, goHome, keepEvidence, launchApp, makePng, noteWith, pageErrors, postNote, processesOf, RUN, setUpAdmin,
  setupPage, signedIn, storedAccount, unhandled, type AppSession,
} from '../e2e/helpers';

const XDG = process.env.MISSKEY_INSTALLED_XDG;
const OUT = process.env.MISSKEY_QUALITY_OUT;
const TIMEOUT = 400_000;

function note(text: string): void {
  for (const line of text.split('\n')) console.log(`installed: ${line}`);
}

// The backend's command line: proof that the session ran the installed copy, not a project.
function backendCommand(): string {
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const cmd = readFileSync(`/proc/${name}/cmdline`, 'utf8').replaceAll('\0', ' ');
      if (cmd.includes(`/acde/packages/${APP}/backend/src/server.js`) && cmd.includes(XDG!)) return cmd.trim();
    } catch {
      // gone meanwhile
    }
  }
  return '(no backend of the installed package)';
}

async function withInstalled(home: string, body: (s: AppSession) => Promise<void>): Promise<void> {
  const session = await launchApp(home, { XDG_DATA_HOME: XDG! }, []);
  try {
    await body(session);
  } catch (error) {
    await keepEvidence(session);
    throw error;
  } finally {
    await session.close();
  }
}

test.if(Boolean(XDG))('the installed package sets up, posts an image, and keeps its data across a quit', async ({ home }) => {
  expect(existsSync(join(XDG!, 'acde', 'packages', APP))).toBe(true);
  if (OUT) mkdirSync(OUT, { recursive: true });
  const photo = makePng(join(home, `installed-${RUN}.png`), 360, 240);
  const text = `From the installed package ${RUN}`;
  const data = join(XDG!, 'acde', 'apps', APP);

  await withInstalled(home, async session => {
    const { app } = session;
    note(`backend: ${backendCommand()}`);
    expect(backendCommand()).toContain(join(XDG!, 'acde', 'packages', APP));
    await afterReload(() => expect(setupPage(app)).toBeVisible({ timeout: 90_000 }), 120_000);
    await setUpAdmin(app);
    expect(await api<{ isAdmin: boolean }>(app, 'i')).toMatchObject({ isAdmin: true });
    note('setup page shown, administrator created');
    await goHome(app);
    await postNote(session, app, text, photo);
    const img = noteWith(app, text).first().getByRole('img', { name: `installed-${RUN}.png` });
    await expect.poll(() => img.evaluate(el => (el as HTMLImageElement).naturalWidth), { timeout: 30_000 })
      .toBeGreaterThan(0);
    note(`posted "${text}" with an image (shown)`);
    if (OUT) await app.screenshot({ path: join(OUT, 'installed-posted.png') });
    expect(unhandled(session)).toEqual([]);
    expect(pageErrors(session)).toEqual([]);
  });
  await expect.poll(() => processesOf(data), { timeout: 8_000 }).toEqual([]);
  note('after the quit: no postgres or valkey process of the data directory');

  await withInstalled(home, async session => {
    const { app } = session;
    await afterReload(() => expect(signedIn(app)).toBeVisible({ timeout: 90_000 }), 120_000);
    expect((await storedAccount(app))?.username).toBe(ADMIN);
    await goHome(app);
    const img = noteWith(app, text).first().getByRole('img', { name: `installed-${RUN}.png` });
    await expect.poll(() => img.evaluate(el => (el as HTMLImageElement).naturalWidth), { timeout: 30_000 })
      .toBeGreaterThan(0);
    note('after quit and reopen: signed in, the note and its image are there');
    if (OUT) await app.screenshot({ path: join(OUT, 'installed-reopened.png') });
    expect(unhandled(session)).toEqual([]);
    expect(pageErrors(session)).toEqual([]);
  });
  await expect.poll(() => processesOf(data), { timeout: 8_000 }).toEqual([]);
}, TIMEOUT);
