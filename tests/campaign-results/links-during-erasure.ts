import { expect } from '@playwright/test'

/** While one reader is deleted, everybody else's newsletter links work, stop included. The deleted reader's own links stay closed. */
export async function linksDuringErasure(site: any, erased: { email: string; id: string }, reader: { email: string; id: string }) {
  const db = await site.database('DB')
  const links = (email: string) => {
    const { body } = site.marketing().find((send: { to: string }) => send.to === email)
    const mail = JSON.stringify(body)
    const find = (path: string) => new RegExp(`https?://[\\w.:-]+(${path}/[\\w-]+\\.[\\w-]+\\.[\\w-]+)`).exec(mail)![1]
    return { stop: find('/unsubscribe/one-click'), preferences: find('/preferences'), click: find('/l') }
  }
  const visit = (path: string, init = {}) => site.request(site.origin + path, { redirect: 'manual', ...init })
  const stop = (path: string) => visit(path, { method: 'POST', body: 'List-Unsubscribe=One-Click', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })
  const count = async (sql: string, ...values: string[]) => (await db.prepare(sql).bind(...values).first()).n
  const clicks = (id: string) => count('SELECT count(*) n FROM link_click_facts f JOIN recipient_steps r ON r.id=f.recipient_step_id WHERE r.contact_id=?', id)
  const theirs = links(erased.email), own = links(reader.email)
  expect((await visit(theirs.preferences)).status).toBe(200)

  let { receipt } = await site.api('/api/contacts/' + erased.id, 'DELETE')
  expect(receipt.state).toBe('pending')
  for (const response of [await visit(theirs.preferences), await visit(theirs.click), await stop(theirs.stop)]) {
    expect([response.status, response.headers.get('Retry-After')]).toEqual([503, '60'])
    expect(await response.text()).toContain('This page is closed for a moment')
  }
  expect((await visit('/subscribe/info')).status).toBe(503)

  const clicked = await visit(own.click)
  expect([clicked.status, clicked.headers.get('Location')]).toEqual([302, expect.stringMatching(/^https:\/\/shop\.example\.test\/market\?/)])
  expect((await visit(own.preferences)).status).toBe(200)
  expect((await visit('/archive/data')).status).toBe(200)
  const stopped = await stop(own.stop)
  expect(stopped.status).toBe(200)
  expect(await stopped.text()).toContain('You are unsubscribed')
  expect([await clicks(reader.id), await clicks(erased.id)]).toEqual([1, 0])
  expect(await count('SELECT count(*) n FROM audience_erasures WHERE state=?', 'pending')).toBe(1)

  // The deletion still finishes, takes everything along, and leaves the other reader's stop in force.
  for (let page = 0; receipt.state === 'pending' && page < 500; page++) receipt = (await site.api('/api/audience/erasures/' + receipt.reference + '/resume', 'POST')).receipt
  expect(receipt.state).toBe('complete')
  const { results: tables } = await db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`).all()
  const left: string[] = []
  for (const { name } of tables) if (JSON.stringify((await db.prepare(`SELECT * FROM "${name}"`).all()).results).includes(erased.id)) left.push(name)
  expect(left).toEqual([])
  expect(await count(`SELECT count(*) n FROM contacts WHERE id=? AND email_status='unsubscribed'`, reader.id)).toBe(1)
}
