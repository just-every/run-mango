import assert from 'node:assert/strict'
import { DatabaseSync, backup } from 'node:sqlite'
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { scratchDirectory } from '../tests/support/artifacts.mjs'
import { test } from 'node:test'
import { autonomousPolicy } from '../src/vendor/base/agent-door/conformance/crypto.mjs'
import { queueInstallation, revocableAccess } from './fixtures/agent-queues.mjs'

const staff = `INSERT INTO signup_landing_pages VALUES
  ('staff','winter','event','Winter','News','https://example.test/privacy',?,0,1,?,NULL)`

test('0126 retains a staff page and retired Business access across .34 and .35', async t => {
  const previous = process.env.MANGO_PREVIOUS_DIST
  assert.ok(previous, 'Supply the unmodified .34 dist')
  const { protocol: c, database, migrate, returnTo, restart } = await queueInstallation(t, { through: '0125' })
  await returnTo(previous)
  await c.adopt(autonomousPolicy())
  const access = await revocableAccess(c, 'forms:read')
  const report = () => c.tool('mango.forms.report', {}, access.grant)
  assert.ok((await report()).result.structuredContent)
  await access.revoke()
  const db = await database()
  await db.prepare(staff)
    .bind('a'.repeat(64), Date.now()).run()
  const pages = () => c.personJson('/api/audience/landing-pages')
  const before = await pages()
  assert.equal(before.pages[0].published, true)
  assert.equal(await db.prepare("SELECT name FROM sqlite_master WHERE name='signup_form_revisions'").first(), null)
  await migrate('0126')
  const retained = async () => {
    assert.deepEqual(await pages(), before)
    assert.equal((await report()).status, 401)
    const current = await database()
    assert.equal(await current.prepare('SELECT count(*) n FROM signup_form_revisions').first('n'), 0)
    const indexes = await current.prepare("SELECT name FROM sqlite_master WHERE name IN ('signup_form_slug','signup_landing_by_page')").all()
    assert.equal(indexes.results.length, 2)
    assert.deepEqual((await current.prepare('PRAGMA foreign_key_check').all()).results, [])
  }
  await restart()
  await retained()
  await returnTo(previous)
  await retained()
  await restart()
  await retained()
})

test('restore a populated 0125 backup and verify integrity after applying 0126', async t => {
  const root = scratchDirectory('forms-restore')
  await mkdir(root, {recursive:true})
  const dir = await mkdtemp(root + '/db-')
  t.after(() => rm(dir, {recursive:true,force:true}))
  const source = new DatabaseSync(':memory:')
  const sql = file => readFile('migrations/core/' + file, 'utf8')
  for (const name of (await readdir('migrations/core')).sort()) {
    if (name.endsWith('.sql') && name.slice(0,4) <= '0125') source.exec(await sql(name))
  }
  source.prepare(staff).run('a'.repeat(64),Date.now())
  const pages = db => db.prepare('SELECT * FROM signup_landing_pages').all()
  const before = pages(source)
  const path = dir + '/restored.db'
  await backup(source,path)
  source.close()
  const restored = new DatabaseSync(path)
  try {
    restored.exec(await sql('0126_signup_form_revisions.sql'))
    assert.deepEqual(pages(restored),before)
    assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    assert.deepEqual(restored.prepare('PRAGMA foreign_key_check').all(),[])
  } finally {
    restored.close()
  }
})
