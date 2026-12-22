import { agentResponse } from '@/core/features/agent-door/index.ts'
import {safeReturnTo} from '@/vendor/base/operator-auth/policy.mjs';
import { loadSignupSettings, popupAllowed } from '@/core/features/audience/signup-settings';
import { approvalReviewReturnTo } from '@/core/features/auth/approval-review-link';
import { requestPlatform, requestApi, documentAdmission } from './request-platform';
import { createAppServices } from './app';
import type { AppBindings, Platform } from '@/core/shared/platform';
import { senderSetupComplete } from '@/core/features/settings/sender-persistence';
import {configuredEditor} from '@/core/features/editor/config';
import { lobbyResponse } from '@/base/lobby';
import { claimedWhen, setupStateResponse } from '@/base/setup-state';
import { identity } from '@/identity';

const honoPrefixes = ['/api', '/auth', '/.well-known/rer-dependencies', '/.well-known/rer-link', '/unsubscribe', '/preferences', '/consent', '/sender-check', '/l', '/o', '/links', '/media', '/webhooks', '/signin/verify', '/__dev'];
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
    ? async () => senderSetupComplete(platform)
    : claimedWhen('SELECT singleton FROM oa_bootstrap WHERE singleton = 1');
  const state = await setupStateResponse(request, claim, claimed);
  if (state) return state;
  const lobby = await lobbyResponse(request, claim, identity, claimed);
  if (lobby) return lobby;
  const path = url.pathname;
  const landing = path.startsWith('/join/');
  if (landing && (request.method === 'POST' || /^\/join\/[^/]+\/(?:info|download(?:\/|$))/.test(path))) {
    await prepareRequest?.();
    return hono.fetch(request, environment, executionContext);
  }
  // Start decodes URI letters and accepts case/trailing-slash aliases. Only a
  // complete signup match is canonicalized; encoded separators stay encoded.
  let signupPath=path;
  try { signupPath=decodeURI(path); } catch { /* Malformed encodings are not a signup alias. */ }
  if (path !== '/subscribe' && /^\/+subscribe\/*$/i.test(signupPath) && ['GET','HEAD'].includes(request.method)) {
    return new Response(null,{status:308,headers:{Location:`/subscribe${url.search}`,'Cache-Control':'no-store'}});
  }
  if (path.startsWith('/__dev') && platform.config.local !== true) return Response.json({error: 'not_found'}, {status: 404});
  if (path !== '/health') await prepareRequest?.();
  const signupDocument = path === '/subscribe' && ['GET','HEAD'].includes(request.method);
  const popupOrigin = signupDocument ? url.searchParams.get('popup') : null;
  const signupSettings = signupDocument ? await loadSignupSettings(platform) : undefined;
  if (popupOrigin !== null && (!signupSettings || !popupAllowed(signupSettings, popupOrigin))) {
    return new Response('Signup popup is unavailable.', {status:404,headers:{'Cache-Control':'no-store','Content-Security-Policy':"frame-ancestors 'none'"}});
  }
  if (path === '/subscribe' && popupOrigin === null && url.searchParams.get('paid') === '1') {
    const available = await platform.database.$client.prepare('SELECT id FROM paid_tier WHERE id=1 AND EXISTS(SELECT 1 FROM stripe_connection WHERE id=1)').first();
    if (!available) return new Response('Paid signup is unavailable.', {status:404,headers:{'Cache-Control':'no-store'}});
  }
  if (path === '/archive/feed.xml' || path === '/archive/data' || path.startsWith('/archive/data/') || path === '/subscribe/info' || path === '/subscribe/popup.js' || path === '/paid/info' || ((path === '/subscribe' || path === '/subscribe/sms' || path === '/paid/checkout') && request.method === 'POST') || path === '/health' || honoPrefixes.some(prefix => path === prefix || path.startsWith(`${prefix}/`))) {
    return hono.fetch(request, environment, executionContext);
  }
  if (path === '/signin' && ['GET','HEAD'].includes(request.method) && await createAppServices(platform).authService.authenticate(request)) {
    const target = safeReturnTo(url.searchParams.get('returnTo'), '/app');
    return new Response(null, {status:303,headers:{Location:new URL(target,url).pathname === '/signin' ? '/app' : target,'Cache-Control':'no-store'}});
  }
  let admission: ReturnType<typeof documentAdmission.getStore>;
  if (path === '/setup' || path === '/app' || path.startsWith('/app/')) {
    const operator = await createAppServices(platform).authService.authenticate(request);
    if (!operator) {
      const signIn = new URLSearchParams({reason: 'session-required'});
      const returnTo = path === '/setup' ? path : approvalReviewReturnTo(url);
      if (returnTo) signIn.set('returnTo', returnTo);
      return new Response(null, {status: 303, headers: {Location: `/signin?${signIn}`, 'Cache-Control': 'no-store'}});
    }
    admission = {operator};
    const complete = await senderSetupComplete(platform);
    if (path === '/setup' ? complete : !complete) return new Response(null, {status: 303, headers: {Location: complete ? '/app' : '/setup', 'Cache-Control': 'no-store'}});
  }
  const {default: start} = path === '/setup' || path === '/app' || path.startsWith('/app/')
    ? await import('./private-server') : await import('@tanstack/react-start/server-entry');
  let closed = false;
  const response = await requestPlatform.run(platform, () => requestApi.run(
    async path => {
      const read = await hono.fetch(new Request(new URL(path, url), {headers: request.headers}), environment, executionContext);
      closed ||= landing && read.status === 503;
      return read;
    },
    () => admission ? documentAdmission.run(admission, () => start.fetch(request)) : start.fetch(request),
  ));
  const headers = new Headers(response.headers);
  if (path === '/signin' || path === '/setup' || path === '/app' || path.startsWith('/app/') || path.startsWith('/_serverFn/')) headers.set('Cache-Control', 'no-store');
  let frameOrigin = '';
  try { frameOrigin = configuredEditor(environment)?.managementOrigin ?? ''; } catch { /* A broken editor configuration grants no frame origin. */ }
  // CSP checks every ancestor, including a hostile host around an allowed embed.
  const origins = popupOrigin === null ? signupSettings?.embedOrigins ?? [] : [popupOrigin];
  const ancestors = `frame-ancestors ${landing ? "'none'" : path === '/subscribe' ? (origins.length ? origins.join(' ') : "'none'") : "'self'"}; `;
  if (landing) headers.set('Referrer-Policy', 'no-referrer');
  if (landing || path === '/subscribe' || path === '/archive' || path.startsWith('/archive/')) headers.set('Cache-Control', 'no-store');
  headers.set('Content-Security-Policy', `frame-src 'self' ${frameOrigin} ${(landing || path === '/subscribe') && platform.config.signupTurnstile ? 'https://challenges.cloudflare.com' : ''}; ${ancestors}object-src 'none'; base-uri 'self'`);
  // Start renders a page it could read with 200. A closed signup page must say it is temporary, or search engines drop or index it.
  if (closed) return new Response(response.body, {status: 503, headers});
  return new Response(response.body, {status: response.status, statusText: response.statusText, headers});
}
