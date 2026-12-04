import branding from '@/branding.json' with { type: 'json' };
import { createDependencies } from '@runeditrun/rer/modules/dependencies';
import { createOperatorAuth, type AuthOptions } from '@runeditrun/rer/modules/operator-auth';
import { createIdpOwnerClaimHandler } from '@runeditrun/rer/modules/owner-claim';
import type { AppBindings } from '@/core/shared/platform';

export function dependencyRequest(pathname: string) {
  return pathname === '/.well-known/rer-dependencies' || pathname.startsWith('/.well-known/rer-link/')
    || pathname.startsWith('/auth/dependencies/');
}

export async function linkedIdentityResponse(request: Request, env: AppBindings, options: AuthOptions) {
  if (env.MANGO_RESTORE_MODE === '1') return Response.json({ error: 'restore_in_progress' }, { status: 503 });
  const { db, config, clientIp } = options;
  return createDependencies({
    db, origin: config.origin, name: branding.name, provider: env.IDENTITY_PROVIDER,
    local: config.local, INSTALLATION_KEY: env.INSTALLATION_KEY, INSTALLATION_KEY_PREVIOUS: env.INSTALLATION_KEY_PREVIOUS,
    auth: createOperatorAuth(options),
    claimOwner: async token => {
      const url = new URL('/auth/owner-claim', config.origin);
      const claim = createIdpOwnerClaimHandler({ db, authConfig: config, clientIp: () => clientIp(request) });
      return claim(new Request(url, {
        method: 'POST', headers: { Host: url.host, Origin: url.origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      }));
    },
  }).handle(request);
}
