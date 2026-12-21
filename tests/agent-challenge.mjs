// Only the network response is synthetic. The production Worker validates
// action, hostname, age and one-time use before accepting a submission.
export default {
  async fetch(request) {
    if (request.url !== 'https://challenges.cloudflare.com/turnstile/v0/siteverify' || request.method !== 'POST') {
      return new Response(null, {status: 502})
    }
    const form = new URLSearchParams(await request.text())
    return Response.json({
      success: Boolean(form.get('response') && form.get('remoteip') && form.get('secret')),
      hostname: 'rer-hosted-check.invalid', action: 'newsletter-signup', challenge_ts: new Date().toISOString(),
    })
  },
}
