import { defineTool } from '../../../vendor/base/agent-door/index.ts'

export const setupStatus = defineTool({
  name: 'mango.setup.status',
  title: 'Mango setup status',
  description: 'Read which native setup steps are complete.',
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
    },
    required: ['ownerClaimed', 'senderProfileSaved'],
    additionalProperties: false,
  },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  async run(_args, { db }) {
    const state = await db.prepare(`SELECT
      EXISTS(SELECT 1 FROM oa_bootstrap WHERE singleton=1) AS ownerClaimed,
      EXISTS(SELECT 1 FROM sender_settings WHERE id='business') AS senderProfileSaved
    `).first<Record<string, number>>()
    return { result: {
      ownerClaimed: state?.ownerClaimed === 1,
      senderProfileSaved: state?.senderProfileSaved === 1,
    } }
  },
})
