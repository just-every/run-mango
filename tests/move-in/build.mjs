import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createCommands } from '@runeditrun/rer/commands';
import { scratchDirectory } from '../support/artifacts.mjs';

// One immutable client and go-live Worker per Playwright process. Keep Vite's
// generated routes, Wrangler deploy pointer and dist out of the real checkout.
let build;
export const moveInBuild = () => build ??= compile();

async function compile() {
  const scratch = scratchDirectory('move-in');
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(join(scratch, 'build-'));
  process.once('exit', () => rmSync(root, { recursive: true, force: true }));
  const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' });
  for (const file of files.split('\0').filter(Boolean)) {
    const target = join(root, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(file, target);
  }
  await symlink(resolve('node_modules'), join(root, 'node_modules'), 'dir');

  // Bind the individual installation's settings only when serving.
  const config = join(root, 'wrangler.toml');
  const template = await readFile('deploy/wrangler.local.template.toml', 'utf8');
  await writeFile(config, template.replace('./src/core/app/worker.local.ts', './tests/go-live/worker.ts'));
  const commands = await createCommands(root, { logs: [] });
  try {
    await commands.run('Building move-in fixture', 'pnpm', ['exec', 'vite', 'build'], {
      cwd: root, env: { ...process.env, CI: '1', MANGO_AUTHORING_TEST_CONFIG: config, MANGO_PREVIEW_OUT: join(root, 'dist'),
        CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false', CLOUDFLARE_INCLUDE_PROCESS_ENV: 'false' },
    });
    return join(root, 'dist/server/wrangler.json');
  } finally {
    await commands.closeCommands();
  }
}
