import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { scratchDirectory } from '../support/artifacts.mjs'
import { newsletter } from './agent-newsletter'

// Miniflare enumerates the modules on first bind. Stage both sets of chunks,
// then swap the entry and shared files on the same D1 and Queue bindings.
export async function withWorkerBuilds(previous: string, journey, options: {readers?: string[]; challenge?: boolean; handoffsPerMinute?: number} = {}) {
  const scratch = scratchDirectory('worker-return')
  await mkdir(scratch, { recursive: true })
  const stage = await mkdtemp(join(scratch, 'dist-'))
  const install = (build: string) => cp(build, stage, { recursive: true })
  try {
    await install('dist')
    await install(previous)
    const wrangler = relative(process.cwd(), join(stage, 'server/wrangler.json'))
    const config = JSON.parse(await readFile(wrangler, 'utf8'))
    for (const db of config.d1_databases) db.migrations_dir = resolve('dist/server', db.migrations_dir)
    await writeFile(wrangler, JSON.stringify(config))
    await newsletter(options.readers ?? ['a','b','c','d'].map(name => name + '@example.test'), async site => {
      const switchTo = async build => {
        await install(build)
        await site.reopen()
      }
      await journey(site, () => switchTo('dist'), () => switchTo(previous))
    }, { wrangler, challenge: options.challenge, handoffsPerMinute: options.handoffsPerMinute })
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
