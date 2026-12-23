/** A Worker that cannot start for want of a setting names that setting in /health, never a value.
 * Every other path still fails: only the Worker's log has the full message. */
export function misconfiguredHealth(request: Request, error: unknown): Response | undefined {
  if (new URL(request.url).pathname !== '/health' || !(error instanceof Error)) return;
  const settings = [...new Set(error.message.match(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g))];
  if (!settings.length) return;
  console.error(error);
  return Response.json({ ok: false, status: 'misconfigured', settings },
    { status: 503, headers: { 'Cache-Control': 'no-store' } });
}
