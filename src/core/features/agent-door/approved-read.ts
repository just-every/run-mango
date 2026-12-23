/** Hands over what an approved read found just now. For one request only. */
export type Release = (evidence: Record<string, unknown>) => void

/** Puts the evidence of an approved read into the answer the door let through. The door compares such a read with what it
 * stored at the yes. These reads are bound by their own arguments and answer with the present state, so they store only
 * that the answer has to be collected, and the evidence travels beside the door for this one request. */
export async function withApprovedRead(response: Response, evidence: Record<string, unknown> | undefined) {
  if (!evidence || !response.headers.get('content-type')?.includes('application/json')) return response
  const body = await response.clone().json<{ result?: { isError?: boolean; structuredContent?: Record<string, unknown>; content?: { type: string; text?: string }[] } }>()
  const { result } = body
  if (!result?.structuredContent || result.isError) return response
  result.structuredContent = { ...result.structuredContent, ...evidence }
  result.content = [{ type: 'text', text: JSON.stringify(result.structuredContent) }, ...(result.content ?? []).slice(1)]
  const headers = new Headers(response.headers)
  headers.delete('content-length')
  return new Response(JSON.stringify(body), { status: response.status, headers })
}
