import { prepareBearerWrite, ToolRefusal, type ToolContext } from '../../../vendor/base/agent-door/index.ts'
import { effectiveRole } from '../auth/product-roles'

export type NativeBatch = (statements: D1PreparedStatement[]) => Promise<D1Result[]>

// Keep the native primary and its dependents together. A failed final
// assertion rolls back the whole D1 transaction, including the door marker.
// SELECT preserves changes() for receipts immediately following the primary.
export function nativeBatch(ctx: ToolContext): NativeBatch {
  return async ([primary, ...rest]) => {
    const owner = ctx.db.prepare(`SELECT json_extract('[]','$[mango_authority_lost') WHERE NOT EXISTS (
      SELECT 1 FROM oa_operators n LEFT JOIN operator_product_roles r ON r.operator_id=n.id
      WHERE n.id=? AND n.role='owner' AND n.status='active' AND ${effectiveRole}='owner')`).bind(ctx.person.id)
    const bearer = prepareBearerWrite(ctx, "SELECT json_extract('[]','$[mango_authority_lost') WHERE NOT")
    const dependents = [...rest, owner, bearer]
    try {
      const rows = ctx.approvalBatch ? await ctx.approvalBatch(primary, dependents)
        : await ctx.db.batch([primary, ...dependents])
      return rows.slice(0, -2)
    } catch (error) {
      if (error instanceof Error && error.message.includes('$[mango_authority_lost')) {
        throw new ToolRefusal('unauthenticated', 'The original access no longer permits this change.')
      }
      throw error
    }
  }
}
