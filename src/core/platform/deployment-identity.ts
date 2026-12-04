import manifest from '../../../package.json' with { type: 'json' };
import { deploymentHealth } from '@/base/deployment-health';
import type { AppBindings } from '@/core/shared/platform';

export function runtimeDeploymentHealth(env: AppBindings) {
  if (!env.RER_RELEASE_DIGEST && !env.RER_VERSION_METADATA) return deploymentHealth(env);

  // The accepted broker binds the customer commit and release digest. The
  // packaged Worker carries its checkout's release version from package.json.
  const sourceSha = env.RER_DEPLOY_SOURCE ?? null;
  const fingerprint = env.RER_RELEASE_DIGEST ?? null;
  const versionId = env.RER_VERSION_METADATA?.id ?? null;
  const missing = [
    ...(!sourceSha ? ['RER_DEPLOY_SOURCE'] : []),
    ...(!fingerprint ? ['RER_RELEASE_DIGEST'] : []),
    ...(!versionId ? ['RER_VERSION_METADATA.id'] : []),
  ];
  return {
    ok: true as const,
    version: manifest.version,
    // The published smoke reader names this wire field fingerprint for both
    // transports. Managed signs with its own release digest.
    deployment: { sourceSha, fingerprint, versionId, ...(missing.length ? { missing } : {}) },
  };
}
