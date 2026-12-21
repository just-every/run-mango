import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createCommands } from '@runeditrun/rer/commands';
import { scratchDirectory } from './artifacts.mjs';
import { testTemplate } from './queue-consumers.mjs';

// Compile the exact fixture in a private checkout. Only immutable build output
// is reusable within a process. Installations still bind their own vars and
// open independent D1, R2 and queues in authoringRuntime.
export async function buildFixture(suite, entry, queueConsumers) {
  const scratch = scratchDirectory(suite);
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
  await writeFile(config, testTemplate(template, queueConsumers).replace('./src/core/app/worker.local.ts', entry));
  const commands = await createCommands(root, { logs: [] });
  try {
    await commands.run(`Building ${suite} fixture`, 'pnpm', ['exec', 'vite', 'build'], {
      cwd: root, env: { ...process.env, CI: '1', MANGO_AUTHORING_TEST_CONFIG: config, MANGO_PREVIEW_OUT: join(root, 'dist'),
        CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false', CLOUDFLARE_INCLUDE_PROCESS_ENV: 'false' },
    });
    return join(root, 'dist/server/wrangler.json');
  } finally {
    await commands.closeCommands();
  }
}
