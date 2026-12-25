import { expect } from '@playwright/test'
import { openPage } from '../support/navigation'
import { fresh } from './agent-newsletter'

export const activate = 'mango.flows.activate', pause = 'mango.flows.pause'
export const settings = '/api/settings/welcome'
export const limits = { maxContacts: 6, dailyAttempts: 40, usdCentsPerAttempt: 1, allowClicks: true }
export const messages = [
  { subject:'Welcome', preheader:'What to expect', html:'<p>Welcome to our garden.</p>', delay_hours:0 },
  { subject:'Next steps', preheader:'Growing herbs', html:'<p>Here are your planting tips.</p>', delay_hours:24 },
]
export const save = (site, extra = {}) => site.tool('mango.flows.draft',{name:'Garden',messages,...fresh(),...extra},'flows:write')
export const enable = async (site, choice = limits) => site.api(settings,'PUT',{expectedId:(await site.api(settings)).id,limits:choice})
export const preview = (site,revision_id,extra = {}) => site.tool('mango.flows.preview',
  {revision_id,max_contacts:4,tracking_enabled:false,...extra},'flows:read')
export const report = (site,revision_id) => site.tool('mango.flows.report',{revision_id},'flows:read')
export const start = (site,args) => site.call(activate,args,'flows:activate')
export const control = (site,revision_id,version,action='pause') =>
  site.tool(pause,{revision_id,version,action,...fresh()},'flows:pause')

/** The owner's own browser on this installation. */
export async function ownerBrowser(page, site) {
  await page.unroute('**/*')
  await page.route('**/*', async route => {
    const url = new URL(route.request().url()), path = url.pathname + url.search
    if (url.origin !== site.origin) return route.abort()
    if (route.request().method() === 'POST') return route.fulfill({ json: await site.api(path,'POST',{}) })
    const response = await site.read(path)
    return route.fulfill({ status:response.status, headers:Object.fromEntries(response.headers), body:Buffer.from(await response.arrayBuffer()) })
  })
}

/** The owner follows one letter of a flow from the desk to its schedule. No page may read as if it goes to the whole list. */
export async function followLetter(page, site, name, { kind, who, stop }) {
  const never = /Next send|Sending(?! schedule)|matching all of these|Send by|prior handoff|under reason|Unknown|Incomplete history|dispatch time has passed|No remaining sends|steps? sent/
  await openPage(page,site.origin+'/app')
  const row = page.getByRole('region',{name:'Scheduled'}).getByRole('listitem').filter({hasText:name})
  await expect(row).toContainText(kind)
  await expect(row).toContainText(who)
  await expect(row).not.toContainText(never)
  const follow = async link => openPage(page,site.origin+await link.getAttribute('href'))
  await follow(row.getByRole('link'))
  for (const heading of ['Resolved delivery plan','Every scheduled step']) {
    await expect(page.getByRole('heading',{name:heading})).toBeVisible()
    const main = page.locator('main')
    await expect(main).toContainText(`This letter is part of a ${kind.toLowerCase()}.`)
    await expect(main).toContainText('No fixed send time.')
    await expect(main).not.toContainText(never)
    await expect(main.getByRole('note').getByRole('link',{name:'Flows'})).toHaveAttribute('href','/app/flows')
    await expect(main.getByRole('note')).toContainText(stop)
    if (heading === 'Resolved delivery plan') await follow(page.getByRole('link',{name:'View schedule and results'}))
  }
}

// Advance only synthetic storage timestamps after observing the actual
// scheduler's 24-hour interval. All node and provider transitions stay native.
export async function advance(site) {
  const db = await site.database('DB')
  await db.prepare(`UPDATE recipient_steps SET handed_off_at=handed_off_at-86401000,
    scheduled_at=scheduled_at-86401000,next_attempt_at=next_attempt_at-86401000,send_by_at=send_by_at-86401000`).run()
}
