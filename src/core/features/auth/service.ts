import branding from '@/branding.json' with { type: 'json' };
import {
  createAuthHandler as createVerifiedAuthHandler,
  createOperatorAuth as createVerifiedOperatorAuth,
  createOwnerMailProofHandler,
} from '@runeditrun/rer/modules/operator-auth';
import type { InferSelectModel } from 'drizzle-orm';
import { createOperatorAuth, createAuthHandler, AuthError, securityHeaders, OWNER_KEY_PATH, OWNER_KEY_SIGNIN_PATH, type AuthOptions, type Operator } from '@/vendor/base/operator-auth/index.mjs';
// @ts-expect-error Base's shared wire parser is portable ESM without declarations.
import { readInput, readParameters } from '@/vendor/base/operator-auth/input.mjs';
import { businessOpenProof } from '@/vendor/base/owner-claim/business-open.mjs';
import { createBaseMailSender } from '@/core/platform/adapters/base-mail';
import { runtimeDeploymentHealth } from '@/core/platform/deployment-identity';
import { renderMessagePage } from '@/core/features/site/message-page';
import type { AppBindings, Platform } from '@/core/shared/platform';
import type { createAuthRepository } from './repository';
import type { operators } from './schema';
import { completeLocalSetup } from './setup-complete';
import { ownerSignin } from './owner-signin';
import { dependencyRequest, linkedIdentityResponse } from './dependencies';
import { productAuthority, assignProductRole } from './product-roles';
import { hasPermission, type ProductRole } from './permissions';

export type AuthenticatedOperator = InferSelectModel<typeof operators> & {role: ProductRole; unmaskedContacts: boolean};

function mailProofBindings(env: AppBindings) {
  const { MAIL_PROVIDER, MAIL_RELAY_URL, RER_DEMO } = env;
  const { version, deployment: { fingerprint, versionId } } = runtimeDeploymentHealth(env);
  return {
    MAIL_PROVIDER, MAIL_RELAY_URL, RER_DEMO,
    RER_DEPLOY_FINGERPRINT: fingerprint ?? undefined,
    RER_DEPLOY_VERSION: version ?? undefined,
    RER_VERSION: versionId ? { id: versionId } : undefined,
  };
}

async function requestNativeMagicLink(auth: ReturnType<typeof createOperatorAuth>, request: Request) {
  try {
    // Mango returns a message document instead of Base's form-notice redirect.
    // Keep Base's query/body validation and pass the original request to its
    // operation so origin, cookies, return paths and rate limits stay intact.
    const query = readParameters(new URL(request.url).searchParams);
    if (Object.hasOwn(query, 'token')) throw new AuthError('invalid_input');
    const result = await auth.requestMagicLink(request, await readInput(request));
    return Response.json(result, { status: 202, headers: securityHeaders() });
  } catch (error) {
    return Response.json({ error: error instanceof AuthError ? error.code : 'auth_unavailable' }, {
      status: error instanceof AuthError ? error.status : 503, headers: securityHeaders(),
    });
  }
}

/** Product projection and policy only. Base owns credentials, sessions, limits and transactions. */
export function createAuthService(repository: ReturnType<typeof createAuthRepository>, platform: Pick<Platform, 'config' | 'mailer' | 'businessTrust'>) {
  const { config } = platform;
  const local = config.local === true;
  const db = repository.database.$client;
  async function project(operator: Operator) {
    const profile = (await repository.projectOperator(operator.id, config.initialOperatorEmails.includes(operator.email)))!;
    const authority = await productAuthority(db,operator.id);
    if(!authority)throw new AuthError('unauthenticated',401);
    return {...profile,role:authority.role,unmaskedContacts:Boolean(authority.unmaskedContacts)};
  }
  function normalize(request: Request, includeBody = false) {
    if (!local) return request;
    const headers = new Headers(request.headers), url = new URL(request.url);
    if (!headers.has('Host')) headers.set('Host', url.host);
    // Mango's operator routes have already parsed their body. Session and
    // policy checks need request metadata; only Base's wire handler reads it.
    return includeBody ? new Request(request.clone() as Request, { headers })
      : new Request(request.url, { method: request.method, headers });
  }
  const authConfig = (request: Request, deployment?: AppBindings) => ({
    dependencies: Boolean(deployment?.INSTALLATION_KEY),
    INSTALLATION_KEY: deployment?.INSTALLATION_KEY, INSTALLATION_KEY_PREVIOUS: deployment?.INSTALLATION_KEY_PREVIOUS,
    origin: local ? new URL(request.url).origin : config.publicBaseUrl.origin,
    OWNER_EMAIL: config.initialOperatorEmails[0] ?? 'local@example.test',
    SESSION_SECRET: config.sessionSigningKey, SETUP_TOKEN: config.authSetupToken,
    sessionSeconds: 30 * 86400, // an owner key is for daily use: a sign-in lasts 30 days
    MAIL_FROM: config.mailAuthFrom || undefined, local,
    branding: { productName: branding.name, accentColor: '#ffcf47', signInPath: '/signin', theme: '/rer-theme.css' },
  });
  const mailSender = () => local || config.demo
    ? { async send() { return { status: 'accepted' as const, provider: 'development', providerMessageId: null }; } }
    : createBaseMailSender(config, repository.database);
  const ownerMailProof = createOwnerMailProofHandler(({ request, deployment }: { request: Request; deployment: AppBindings }) => ({
    db, config: authConfig(request), mailSender: mailSender(), mailProofDeployment: mailProofBindings(deployment),
  }));
  // RER's relay delivers to the owner alone, so somebody else's new sign-in address there is an owner's decision.
  const relayed = (config.authMail?.provider ?? config.mailProvider) === 'rer';
  function authOptions(request: Request, deployment?: AppBindings, waitUntil?: AuthOptions['waitUntil']): AuthOptions {
    const settings = authConfig(request, deployment), trust = platform.businessTrust?.(settings.origin);
    return { db, config: settings, mailSender: mailSender(), ...(waitUntil ? { waitUntil } : {}),
      hooks: { mailReaches: ({ email }) => !config.mailOff && (!relayed || config.initialOperatorEmails.includes(email)) },
      // The owner who opens Mango from the Business can answer an agent at once, without mail.
      ...(trust ? { businessOpenProof: businessOpenProof({ db, trust }) } : {}),
      clientIp: req => local ? new URL(req.url).hostname : req.headers.get('CF-Connecting-IP') ?? '',
      rolePolicy: async ({ actor, action, target, role }) => {
        const profile = await project(actor);
        if (action === 'operators:role') return false;
        if (['providers:manage','domains:manage'].includes(action)) return profile.role === 'owner';
        if (action.startsWith('operators:') && !hasPermission(profile.role,'operators.manage')) return false;
        if (action === 'operators:invite') return role === 'owner';
        if (action === 'operators:deactivate' && target) {
          const original = await repository.getOperator(target.id);
          if (original?.isInitial && target.id !== actor.id) return false;
          if ((await productAuthority(db,target.id))?.role==='owner' && profile.role!=='owner') return false;
        }
        if(!action.startsWith('operators:')&&!action.startsWith('sessions:'))return profile.role==='owner';
        return true;
      },
    };
  }
  const core = (request: Request, waitUntil?: AuthOptions['waitUntil']) => createOperatorAuth(authOptions(request, undefined, waitUntil));
  /** A new session projects its operator into Mango's own profile before the first page. */
  async function entered(auth: ReturnType<typeof createOperatorAuth>, request: Request, response: Response | null) {
    if (response?.status === 303 && response.headers.has('Set-Cookie')) {
      const cookie = response.headers.getSetCookie()[0].split(';')[0];
      const session = await auth.getSession(new Request(request.url, { headers: { Host: new URL(request.url).host, Cookie: cookie } }));
      if (session) await project(session.operator);
    }
    return response;
  }
  // The owner key (Base): the signed-in owner makes it at /auth/owner-key and signs in with it at /auth/owner-key/signin,
  // with mail off and no rer signin link. Base knows every colleague as an owner, so the product role decides here.
  async function ownerKeyResponse(request: Request, waitUntil?: AuthOptions['waitUntil']) {
    const auth = core(request, waitUntil);
    try {
      const session = await auth.getSession(request);
      if (session && (await project(session.operator).catch(() => null))?.role !== 'owner') {
        const headers = new Headers(request.headers);
        headers.delete('Cookie');
        return await auth.ownerKey(new Request(request, { headers }));
      }
      return await auth.ownerKey(request);
    } catch (error) {
      if (error instanceof AuthError) return Response.json({ error: error.code }, { status: error.status, headers: securityHeaders() });
      throw error;
    }
  }
  return {
    async handle(request: Request, deployment: AppBindings, waitUntil?: AuthOptions['waitUntil']) {
      const { pathname } = new URL(request.url);
      if (pathname === '/auth/environment') return Response.json({ local });
      // Administrative APIs are mediated by Mango's operator policy.
      if (['/auth/review-session', '/auth/invite', '/auth/invite/cancel', '/auth/operators', '/auth/operator/status', '/auth/operator/role', '/auth/sessions', '/auth/session/revoke'].includes(pathname)) return new Response(null, { status: 404 });
      const normalized = normalize(request, true);
      if (pathname === '/auth/signin/providers' && request.method === 'GET') {
        const auth = deployment.INSTALLATION_KEY && deployment.MANGO_RESTORE_MODE !== '1'
          ? createVerifiedOperatorAuth(authOptions(normalized, deployment)) : null;
        const providers = await auth?.providers?.list() ?? [];
        return Response.json(providers.filter(provider => provider.visible).map(({ label, startPath }) => ({ label, startPath })), {
          headers: { 'Cache-Control': 'no-store' },
        });
      }
      const proof = await ownerMailProof(normalized, { request: normalized, deployment });
      if (proof) return proof;
      if (dependencyRequest(pathname)) return linkedIdentityResponse(normalized, deployment, authOptions(normalized, deployment));
      if (pathname.startsWith('/auth/oidc/')) {
        return createVerifiedAuthHandler(createVerifiedOperatorAuth(authOptions(normalized, deployment)))(normalized);
      }
      if (pathname === '/auth/setup-complete') return completeLocalSetup(normalized, db, config);
      if (pathname === '/auth/owner-signin') {
        // Local rer preview redeems a one-time grant in the JSON body. Base validates
        // the origin, owner and grant and consumes it in the native session transaction.
        if (local && normalized.method === 'POST' && normalized.headers.get('Content-Type')?.split(';')[0] === 'application/json') {
          return createAuthHandler(core(normalized))(normalized);
        }
        // The page of an Open from the Business posts here without a token of rer signin.
        if (normalized.method === 'POST' && !new URL(normalized.url).search
          && normalized.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() === 'application/x-www-form-urlencoded') {
          const auth = core(normalized);
          return entered(auth, normalized, await createAuthHandler(auth)(normalized));
        }
        return ownerSignin(normalized, db, authConfig(normalized), core(normalized));
      }
      if (pathname === OWNER_KEY_PATH || pathname === OWNER_KEY_SIGNIN_PATH) return (await ownerKeyResponse(normalized, waitUntil))!;
      const auth = core(normalized, waitUntil);
      const nativeMagicLink = pathname === '/auth/magic-link'
        && request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() === 'application/x-www-form-urlencoded';
      const response = nativeMagicLink && request.method === 'POST'
        ? await requestNativeMagicLink(auth, normalized)
        : pathname === '/auth/confirm' && !local && !config.demo
          ? await createVerifiedAuthHandler(createVerifiedOperatorAuth(authOptions(normalized, deployment)))(normalized)
          : await createAuthHandler(auth)(normalized);
      if (pathname === '/auth/signout' && request.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded') && response?.status === 204) {
        // Headers keeps both cookies: the session and what an Open from the Business left here.
        const headers = new Headers(response.headers);
        headers.set('Location', '/signin');
        return new Response(null, {status: 303, headers});
      }
      if (nativeMagicLink && response) {
        const ok = response.status === 202;
        const mailProblem = !ok && (await response.clone().json().catch(() => ({})) as {error?: string}).error === 'mail_unavailable';
        await response.body?.cancel();
        const { html, headers } = await renderMessagePage(ok
          ? { title: 'Mango sign-in', heading: 'Check your sign-in message', text: 'If this address has access, open your message and press Confirm.', mark: 'stamp',
              links: [{ href: '/signin', label: 'Return to sign-in' }] }
          : { title: 'Mango sign-in', heading: 'Sign-in unavailable', text: mailProblem
              ? local ? 'Local email is unavailable. Open the private RER_OPEN link from rer dev to sign in on this computer.' : config.mailOff ? 'Email is off for this installation. The owner signs in with their owner key; without one, by running rer signin from the checkout that deployed it.' : 'Email could not be sent. Check the mail connection in RER or the operations guide, then request a new sign-in link.'
              : 'Return to sign-in and try again, or check the operations guide.', links: [{ href: '/signin', label: 'Return to sign-in' }] });
        const answer = new Headers(response.headers);
        for (const [name, value] of Object.entries(headers)) answer.set(name, value); // the page's own policy replaces the JSON answer's
        answer.set('Content-Type', 'text/html; charset=utf-8');
        return new Response(html, {status: response.status, headers: answer});
      }
      return entered(auth, normalized, response);
    },
    /** Whether this session shows that its person is there. A claim, rer signin or the owner key shows only who holds the deployment. */
    async provesPerson(request: Request) {
      const normalized = normalize(request);
      return await core(normalized).provesPerson?.(normalized) ?? false;
    },
    async authenticate(request: Request) {
      const normalized = normalize(request);
      const session = await core(normalized).getSession(normalized);
      return session ? project(session.operator) : undefined;
    },
    async isNativeOwner(request: Request) {
      const normalized = normalize(request);
      const session = await core(normalized).getSession(normalized);
      return session ? session.operator.role === 'owner' && (await project(session.operator)).role === 'owner' && session.operator.status === 'active' : false;
    },
    async setProductRole(request: Request,targetId: string,role: ProductRole,unmaskedContacts: boolean) {
      const actor=await this.authenticate(request);
      if(!actor)throw new AuthError('unauthenticated',401);
      await assignProductRole({config,database:repository.database},request,actor.id,targetId,role,unmaskedContacts);
    },
    async listOperators(request: Request) {
      const normalized = normalize(request);
      const auth = core(normalized);
      return Promise.all((await auth.listOperators(normalized)).filter(row => row.status !== 'inactive')
        .map(async row => ({ ...await project(row), status: row.status })));
    },
    async inviteOperator(request: Request, email: string) {
      const normalized = normalize(request), actor = await this.authenticate(normalized);
      const auth = core(normalized);
      await auth.invite(normalized, { email, displayName: email.split('@')[0], role: 'owner' });
      const row = (await auth.listOperators(normalized)).find(operator => operator.email === email.trim().toLowerCase());
      if (!row) throw new Error('operator_invitation_failed');
      return { ...await project(row), status: row.status };
    },
    async removeOperator(request: Request, targetId: string) {
      const normalized = normalize(request), actor = await this.authenticate(normalized);
      const target = await repository.getOperator(targetId);
      if((await productAuthority(db,targetId))?.role==='owner' && actor?.role!=='owner')throw new AuthError('owner_required',403);
      if (target?.isInitial && target.id !== actor?.id) throw new Error('The initial operator can remove themselves only.');
      const post = new Request(normalized, { method: 'POST' });
      const auth = core(post);
      const authority = (await auth.listOperators(post)).find(operator => operator.id === targetId);
      if (!authority) throw new AuthError('operator_not_found', 404);
      let updated;
      try {updated = authority.status === 'invited'
        ? await auth.cancelInvitation(post, targetId)
        : await auth.setOperatorStatus(post, targetId, 'inactive');}
      catch(error) {
        if(error instanceof Error&&error.message.includes('last_product_owner'))throw new AuthError('last_owner',409);
        throw error;
      }
      await repository.projectOperator(updated.id,config.initialOperatorEmails.includes(updated.email));
    },
    async signOut(request: Request) { return core(normalize(request)).signOut(normalize(request)); },
  };
}
