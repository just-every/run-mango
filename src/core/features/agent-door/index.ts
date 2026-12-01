import branding from '@/branding.json' with { type: 'json' }
import type { AppBindings, Platform } from '@/core/shared/platform'
import { createAppServices } from '@/core/app/app'
import { effectiveRole } from '@/core/features/auth/product-roles'
import { createBusinessSettings } from '../../../vendor/base/business-settings/index.ts'
import { CORE_CAPABILITIES, createAgentDoor, operatorAuthPeople, type Trust } from '../../../vendor/base/agent-door/index.ts'
import { setupStatus } from './setup-status.ts'

export async function agentResponse(request: Request, bindings: AppBindings, platform: Platform): Promise<Response | null> {
  const { pathname } = new URL(request.url)
  if (!/^\/(?:mcp$|agents(?:\/|$)|api\/rer\/|\.well-known\/oauth-protected-resource(?:\/|$)|rer-business(?:-logo|\.css)$)/.test(pathname)) return null
  const env = bindings
  if (env.MANGO_RESTORE_MODE === '1') return Response.json({ error: 'restore_in_progress' }, { status: 503 })
  const origin = platform.config.local ? new URL(request.url).origin : platform.config.publicBaseUrl.origin
  const ownerEmail = platform.config.initialOperatorEmails[0]
  const { RER_OWNER_CLAIM_ISSUER: issuer, RER_OWNER_CLAIM_INSTALLATION_ID: installationId, RER_OWNER_CLAIM_PUBLIC_KEYS: keys } = env
  const trust: Trust | null = issuer && installationId && keys
    ? { issuer, installationId, appOrigin: origin, publicKeys: JSON.parse(keys) }
    : null
  const settings = createBusinessSettings({
    db: env.DB, business: { settings: 1, values: ['display_name'] },
    trust: trust && { v: 1, issuer: trust.issuer, subject: trust.installationId, audience: origin, email: ownerEmail, keys: trust.publicKeys },
  })
  const businessResponse = await settings.handle(request)
  if (businessResponse) return businessResponse

  // Business setup is delegated by the installation owner. Native staff and
  // service credentials keep their existing routes and permissions.
  const native = operatorAuthPeople({ db: env.DB, async session(request) {
    const operator = await createAppServices(platform).authService.authenticate(request)
    return operator?.role === 'owner' ? { operator: { ...operator, status: 'active' } } : null
  } })
  const owner = async (person: Awaited<ReturnType<typeof native.person>>) => {
    if (!person?.active || person.role !== 'owner') return null
    // The signed owner claim sets the product owner before any browser session
    // projects the operator profile. Apply Mango's current role rule directly.
    const authority = await env.DB.prepare(`SELECT ${effectiveRole} AS role FROM oa_operators n
      LEFT JOIN operator_product_roles r ON r.operator_id=n.id
      WHERE n.id=? AND n.role='owner' AND n.status='active'`).bind(person.id).first<{ role: string }>()
    return authority?.role === 'owner' ? person : null
  }
  return createAgentDoor({
    seed: 'mango', name: branding.name, specialist: 'marketing', db: env.DB, origin, trust,
    capabilities: CORE_CAPABILITIES, tools: [setupStatus],
    notTools: [{ clauses: ['MAIL-001'], reason: 'installation' }],
    people: {
      ...native,
      async person(id) { return owner(await native.person(id)) },
      async sponsor(claims) { return owner(await native.sponsor(claims)) },
      async session(request) { return owner(await native.session(request)) },
    },
  }).handle(request)
}
