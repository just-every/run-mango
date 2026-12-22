import { defineTool } from '../../../vendor/base/agent-door/index.ts'
import type { MailReadiness } from './mail-readiness'

export const setupStatus = (mail: (senderSaved: boolean) => Promise<MailReadiness>) => defineTool({
  name: 'mango.setup.status',
  title: 'What is set up, and what mail still needs',
  description: 'Start here on a new installation. mail says whether signup pages, signup confirmations and newsletters have what they need in settings. It never shows that mail was sent or delivered. '
    + 'Each mail.missing entry names what is absent, what it stops and what to ask the owner for. '
    + 'mail.sender_check says whether the sender check is in force, the exact moment it ends and how an owner renews it. Ask for the renewal before planning an issue past that moment. '
    + 'before_first_signup is a decision to settle before sharing a signup page, or null.',
  scope: 'setup:read',
  readOnly: true,
  classes: ['standard'],
  clauses: ['MGMT-001'],
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  outputSchema: {
    type: 'object',
    properties: {
      ownerClaimed: { type: 'boolean' },
      senderProfileSaved: { type: 'boolean' },
      mail: { type: 'object' },
    },
    required: ['ownerClaimed', 'senderProfileSaved', 'mail'],
    additionalProperties: false,
  },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  async run(_args, { db }) {
    const state = await db.prepare(`SELECT
      EXISTS(SELECT 1 FROM oa_bootstrap WHERE singleton=1) AS ownerClaimed,
      EXISTS(SELECT 1 FROM sender_settings WHERE id='business') AS senderProfileSaved
    `).first<Record<string, number>>()
    const senderProfileSaved = state?.senderProfileSaved === 1
    return { result: {
      ownerClaimed: state?.ownerClaimed === 1,
      senderProfileSaved,
      mail: await mail(senderProfileSaved),
    } }
  },
})
