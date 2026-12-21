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

// Advance only synthetic storage timestamps after observing the actual
// scheduler's 24-hour interval. All node and provider transitions stay native.
export async function advance(site) {
  const db = await site.database('DB')
  await db.prepare(`UPDATE recipient_steps SET handed_off_at=handed_off_at-86401000,
    scheduled_at=scheduled_at-86401000,next_attempt_at=next_attempt_at-86401000,send_by_at=send_by_at-86401000`).run()
}
