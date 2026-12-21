import assert from 'node:assert/strict'
import { DatabaseSync, backup } from 'node:sqlite'
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { test } from 'node:test'
import { scratchDirectory } from '../tests/support/artifacts.mjs'
import { autonomousPolicy } from '../src/vendor/base/agent-door/conformance/crypto.mjs'
import { queueInstallation, revocableAccess } from './fixtures/agent-queues.mjs'

test('apply 0127 once to retained .35 drafts and retired access, return with no enrollment', async t => {
  const previous = process.env.MANGO_PREVIOUS_DIST
  assert.ok(previous, 'Supply the unmodified .35 dist')
  const { protocol: c, database, migrate, returnTo, restart } = await queueInstallation(t, { through:'0126' })
  await returnTo(previous)
  await c.adopt(autonomousPolicy())
  const path = '/api/flow-drafts'
  const { starters } = await c.personJson(path + '/starters')
  const graph = starters.find(item => item.id === 'welcome').graph
  const saved = await c.personRequest(path, { method:'POST', body:JSON.stringify(graph) })
  assert.equal(saved.status,201)
  const { revisionId } = await saved.json()
  const before = await c.personJson(path)
  assert.deepEqual(before.revisions[0].graph,graph)
  const access = await revocableAccess(c,'forms:read')
  const report = () => c.tool('mango.forms.report',{},access.grant)
  assert.ok((await report()).result.structuredContent)
  await access.revoke()
  const old = await database()
  assert.equal(await old.prepare("SELECT name FROM sqlite_master WHERE name='welcome_runs'").first(),null)
  await migrate('0127')
  const retained = async () => {
    assert.deepEqual(await c.personJson(path),before)
    assert.equal((await report()).status,401)
    const db = await database()
    assert.equal(await db.prepare('SELECT count(*) n FROM welcome_runs').first('n'),0)
    assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results,[])
  }
  await restart()
  await retained()
  const inspect = () => c.tool('mango.flows.report',{revision_id:revisionId})
  assert.equal((await inspect()).result.structuredContent.state,'draft')
  await returnTo(previous)
  await retained()
  await restart()
  await retained()
  assert.equal((await inspect()).result.structuredContent.state,'draft')
})

test('restore schema 0126 with a retired form before applying 0127', async t => {
  const root = scratchDirectory('welcome-restore')
  await mkdir(root,{recursive:true})
  const dir = await mkdtemp(root + '/db-')
  t.after(() => rm(dir,{recursive:true,force:true}))
  const source = new DatabaseSync(':memory:')
  const sql = file => readFile('migrations/core/' + file,'utf8')
  for (const name of (await readdir('migrations/core')).sort()) {
    if (name.endsWith('.sql') && name.slice(0,4) <= '0126') source.exec(await sql(name))
  }
  source.exec(`INSERT INTO signup_form_revisions VALUES
    ('revision','form_test',1,'garden','{}',NULL,'business','owner','manager','operation',1,2,'decision');
    INSERT INTO signup_landing_pages VALUES
    ('form_test','garden','event','Garden','Tips','https://example.test/privacy','image',0,1,2,3);`)
  const inventory = db => db.prepare('SELECT * FROM signup_form_revisions JOIN signup_landing_pages ON form_id=signup_landing_pages.id').all()
  const before = inventory(source)
  assert.equal(before[0].unpublished_at,3)
  const path = dir + '/restored.db'
  await backup(source,path)
  source.close()
  const restored = new DatabaseSync(path)
  try {
    restored.exec(await sql('0127_welcome.sql'))
    assert.deepEqual(inventory(restored),before)
    assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    assert.deepEqual(restored.prepare('PRAGMA foreign_key_check').all(),[])
  } finally { restored.close() }
})
