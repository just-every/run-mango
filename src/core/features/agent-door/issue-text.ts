import { defineTool, ToolRefusal } from '../../../vendor/base/agent-door/index.ts'
import { flowMessage } from '../lifecycle/flow-revisions'

export const issueText = defineTool({
  name: 'mango.campaigns.read',
  title: 'Read the saved plain text of one newsletter draft',
  description: 'Pass the exact campaign_id for the current draft. Read subject, preheader and body_text as saved, including placeholders and line breaks. '
    + 'Keep revision_id and saved_at together. An edit can keep the same revision_id. This read never renders HTML or runs approval checks.',
  scope: 'campaigns:read',
  readOnly: true,
  untrusted: true,
  classes: ['standard'],
  clauses: ['CAMP-001', 'CAMP-003', 'CAMP-022'],
  inputSchema: {
    type: 'object', required: ['campaign_id'], additionalProperties: false,
    properties: {
      campaign_id: { type: 'string', minLength: 1, maxLength: 200, description: 'The campaign_id from the draft save. Ask the editor if you only have a subject.' },
    },
  },
  outputSchema: {
    type: 'object', additionalProperties: false,
    required: ['campaign_id', 'revision_id', 'saved_at', 'subject', 'preheader', 'body_text'],
    properties: {
      campaign_id: { type: 'string' }, revision_id: { type: 'string' }, saved_at: { type: 'integer' },
      subject: { type: 'string' }, preheader: { type: 'string' }, body_text: { type: 'string' },
    },
  },
  summary: () => ({ items: ['Read one newsletter draft as plain text'] }),
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  async run(args, ctx) {
    // A save can update a revision in place. Read its stamp and all three fields together.
    const copy = await ctx.db.prepare(`
      SELECT c.id AS campaign_id, r.id AS revision_id, r.updated_at AS saved_at,
        r.email_subject AS subject, r.preheader, r.email_text AS body_text
      FROM campaigns c JOIN campaign_revisions r ON r.campaign_id = c.id AND r.id = c.active_revision_id
      WHERE c.id = ? AND c.state = 'draft' AND r.state = 'draft' AND r.message_category = 'newsletter'
        AND NOT ${flowMessage('r.id')}
        AND NOT EXISTS (SELECT 1 FROM campaign_steps WHERE revision_id = r.id AND channel <> 'email')
        AND NOT EXISTS (SELECT 1 FROM campaign_draft_step_settings d, json_each(d.settings_json) step
          WHERE d.revision_id = r.id AND json_extract(step.value, '$.channel') <> 'email')
    `).bind(args.campaign_id).first<{
      campaign_id: string; revision_id: string; saved_at: number
      subject: string; preheader: string; body_text: string
    }>()
    if (!copy) throw new ToolRefusal('invalid_arguments', 'No current email newsletter draft matches this campaign_id.', {
      field: 'campaign_id', next: 'Confirm the draft ID with the editor. A subject alone cannot identify a draft.',
    })
    if (!copy.body_text.trim()) throw new ToolRefusal('invalid_arguments', 'This draft has no saved plain text.', {
      field: 'campaign_id', next: 'Ask the editor to check the draft. Do not recreate the text from HTML.',
    })
    return { result: copy }
  },
})
