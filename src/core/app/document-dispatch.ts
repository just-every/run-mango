import { agentResponse } from '@/core/features/agent-door/index.ts'
import {safeReturnTo} from '@/vendor/base/operator-auth/policy.mjs';
import { loadSignupSettings } from '@/core/features/audience/signup-settings';
import { requestPlatform, requestApi, documentAdmission } from './request-platform';
import { createAppServices } from './app';
import type { AppBindings, Platform } from '@/core/shared/platform';
import { loadSenderSettings } from '@/core/features/settings/sender-persistence';
import { senderIdentitySchema } from '@/core/features/settings/sender-validation';
import {configuredEditor} from '@/core/features/editor/config';
import { lobbyResponse } from '@/base/lobby';
import { claimedWhen, setupStateResponse } from '@/base/setup-state';
import { identity } from '@/identity';
import { firstRunContent } from '@/core/features/first-run/content';

const honoPrefixes = ['/api', '/auth', '/unsubscribe', '/consent', '/sender-check', '/l', '/o', '/links', '/media', '/webhooks', '/signin/verify', '/__dev'];
export async function dispatchDocuments(
  request: Request, environment: AppBindings, executionContext: ExecutionContext,
  platform: Platform, hono: {fetch: (request: Request, environment: AppBindings, executionContext: ExecutionContext) => Response | Promise<Response>},
  prepareRequest?: () => Promise<void>,
) {
  const url = new URL(request.url);
  let host: string;
  try { host = new URL(`http://${request.headers.get('Host') ?? url.host}`).hostname; }
  catch { return Response.json({error: 'not_found'}, {status: 404}); }
  const permitted = platform.config.local === true
    ? ['localhost', '127.0.0.1', '[::1]'].includes(host)
    : host === platform.config.publicBaseUrl.hostname;
  if (!permitted) {
    // A branded host exposes only the existing public token redirect and a
    // cookie-free HTTPS probe. It grants no app, API, setup or session surface.
    const publicLink = /^\/l\/[^/]+$/.test(url.pathname) && ['GET', 'HEAD'].includes(request.method);
    const probe = url.pathname === '/' && request.method === 'HEAD';
    if (!publicLink && !probe) return Response.json({error: 'not_found'}, {status: 404});
    let branded: {host: string} | null;
    try {branded = await platform.database.$client.prepare('SELECT host FROM tracking_domain WHERE id=1').first<{host: string}>();}
    catch {return Response.json({error: 'not_found'}, {status: 404});}
    if (branded?.host === host) {
      if (probe) return new Response(null, {status: 204, headers: {'Cache-Control': 'no-store'}});
      if (publicLink) return hono.fetch(request, environment, executionContext);
    }
    return Response.json({error: 'not_found'}, {status: 404});
  }
  const agent = await agentResponse(request, environment, platform)
  if (agent) return agent
  // Hosted deploy claims the native owner before they save a sender profile.
  // Local first-run setup still leads its automatic owner through that profile.
  // The signed-in /setup and /app gates below check sender completeness separately.
  const claim = {DB: environment.DB, AUTH_ORIGIN: ''};
  const claimed = platform.config.local === true
    ? async () => senderIdentitySchema.safeParse(await loadSenderSettings(platform)).success
    : claimedWhen('SELECT singleton FROM oa_bootstrap WHERE singleton = 1');
  const state = await setupStateResponse(request, claim, claimed);
  if (state) return state;
  if (firstRunContent && !platform.config.demo && environment.MANGO_RESTORE_MODE !== '1'
    && url.pathname === '/' && ['GET','HEAD'].includes(request.method)
    && await environment.DB.prepare('SELECT 1 FROM oa_bootstrap WHERE singleton=1').first()
    && senderIdentitySchema.safeParse(await loadSenderSettings(platform)).success) {
    const operator = request.headers.has('cookie') && await createAppServices(platform).authService.authenticate(request);
    return new Response(null,{status:303,headers:{Location:operator?'/app':'/subscribe','Cache-Control':'no-store','Vary':'Cookie'}});
  }
  const lobby = await lobbyResponse(request, claim, identity, claimed);
  if (lobby) return lobby;
  const path = url.pathname;
  // Start decodes URI letters and accepts case/trailing-slash aliases. Only a
  // complete signup match is canonicalized; encoded separators stay encoded.
  let signupPath=path;
  try { signupPath=decodeURI(path); } catch { /* Malformed encodings are not a signup alias. */ }
  if (path !== '/subscribe' && /^\/+subscribe\/*$/i.test(signupPath) && ['GET','HEAD'].includes(request.method)) {
    return new Response(null,{status:308,headers:{Location:`/subscribe${url.search}`,'Cache-Control':'no-store'}});
  }
  if (path.startsWith('/__dev') && platform.config.local !== true) return Response.json({error: 'not_found'}, {status: 404});
  if (path !== '/health') await prepareRequest?.();
  if (path === '/subscribe' && url.searchParams.get('paid') === '1') {
    const available = await platform.database.$client.prepare('SELECT id FROM paid_tier WHERE id=1 AND EXISTS(SELECT 1 FROM stripe_connection WHERE id=1)').first();
    if (!available) return new Response('Paid signup is unavailable.', {status:404,headers:{'Cache-Control':'no-store'}});
  }
  if (path === '/archive/feed.xml' || path === '/archive/data' || path.startsWith('/archive/data/') || path === '/subscribe/info' || path === '/paid/info' || ((path === '/subscribe' || path === '/subscribe/sms' || path === '/paid/checkout') && request.method === 'POST') || path === '/health' || honoPrefixes.some(prefix => path === prefix || path.startsWith(`${prefix}/`))) {
    return hono.fetch(request, environment, executionContext);
  }
  if (path === '/signin' && ['GET','HEAD'].includes(request.method) && await createAppServices(platform).authService.authenticate(request)) {
    const target = safeReturnTo(url.searchParams.get('returnTo'), '/app');
    return new Response(null, {status:303,headers:{Location:new URL(target,url).pathname === '/signin' ? '/app' : target,'Cache-Control':'no-store'}});
  }
  let admission: ReturnType<typeof documentAdmission.getStore>;
  if (path === '/setup' || path === '/app' || path.startsWith('/app/')) {
    const operator = await createAppServices(platform).authService.authenticate(request);
    if (!operator) return new Response(null, {status: 303, headers: {Location: path === '/setup' ? '/signin?reason=session-required&returnTo=%2Fsetup' : '/signin?reason=session-required'}});
    admission = {operator};
    const complete = senderIdentitySchema.safeParse(await loadSenderSettings(platform)).success;
    if (path === '/setup' ? complete : !complete) return new Response(null, {status: 303, headers: {Location: complete ? '/app' : '/setup', 'Cache-Control': 'no-store'}});
  }
  const {default: start} = path === '/setup' || path === '/app' || path.startsWith('/app/')
    ? await import('./private-server') : await import('@tanstack/react-start/server-entry');
  const response = await requestPlatform.run(platform, () => requestApi.run(
    async path => hono.fetch(new Request(new URL(path, url), {headers: request.headers}), environment, executionContext),
    () => admission ? documentAdmission.run(admission, () => start.fetch(request)) : start.fetch(request),
  ));
  const headers = new Headers(response.headers);
  if (path === '/setup' || path === '/app' || path.startsWith('/app/') || path.startsWith('/_serverFn/')) headers.set('Cache-Control', 'no-store');
  let frameOrigin = '';
  try { frameOrigin = configuredEditor(environment)?.managementOrigin ?? ''; } catch { /* A broken editor configuration grants no frame origin. */ }
  // CSP checks every ancestor, including a hostile host around an allowed embed.
  const origins = path === '/subscribe' ? (await loadSignupSettings(platform)).embedOrigins : [];
  const ancestors = `frame-ancestors ${path === '/subscribe' ? (origins.length ? origins.join(' ') : "'none'") : "'self'"}; `;
  if (path === '/subscribe' || path === '/archive' || path.startsWith('/archive/')) headers.set('Cache-Control', 'no-store');
  headers.set('Content-Security-Policy', `frame-src 'self' ${frameOrigin} ${path === '/subscribe' && platform.config.signupTurnstile ? 'https://challenges.cloudflare.com' : ''}; ${ancestors}object-src 'none'; base-uri 'self'`);
  return new Response(response.body, {status: response.status, statusText: response.statusText, headers});
}
