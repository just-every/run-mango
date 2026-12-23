import {runScheduledReports} from '@/core/features/insights/scheduled-reports';
import {loadSendingConnection} from '@/core/features/sending/load-connection';
import {loadWooCommerce} from '@/core/features/store/woocommerce/connection';
import { runScheduled } from './scheduled';
import { dispatchDocuments } from './document-dispatch';
import { createApp, createAppServices } from './app';
import { syncRelayConfirmations } from '@/core/features/audience/relay-confirmations';
import { runCompanyMailSync } from '@/core/features/company-mail/sync';
import { reportConfirmedSignups } from '@/core/features/audience/signup-reports';
import { resumeSignupConfirmations } from '@/core/features/audience/confirmation-resume';
import type { AppBindings, Platform } from '@/core/shared/platform';
import { meterStatements } from '@/core/platform/db/statement-meter';
import { createProductionPlatform } from '@/core/platform/runtime';
import { loadSenderSettings } from '@/core/features/settings/sender-persistence';
import { loadLinkHosts } from '@/core/features/settings/link-hosts';
import { staticAssetResponse } from '@/base/static-assets';
import { acknowledgeHealthProbe } from '@/core/features/health/queue-probe';
import { misconfiguredHealth } from '@/core/features/health/misconfigured';
import { consumeLifecycleQueue, type LifecycleQueueBatch } from '@/core/features/lifecycle';

export function createWorker(platformFor = createProductionPlatform) {
async function appServices(platform: Platform) {
  await loadSenderSettings(platform);
  await loadWooCommerce(platform);
  await loadSendingConnection(platform);
  await loadLinkHosts(platform);
  return createAppServices(platform);
}
const lifecycleRuntime = async (environment: AppBindings) => (await appServices(platformFor(environment))).lifecycleRuntime;

/** Sends confirmations that waited for the sending pace, a hold or a restart. With RER's relay it ends them unsent. */
async function runWaitingConfirmations(environment: AppBindings) {
  if (environment.MANGO_RESTORE_MODE === '1') return;
  const platform = platformFor(environment);
  await resumeSignupConfirmations(platform, async () => (await appServices(platform)).audienceService);
}

/** Reads back visitor confirmations RER's relay mailed (a Business tool's relay key only); restore mode reads nothing. */
async function runRelayConfirmations(environment: AppBindings) {
  if (environment.MANGO_RESTORE_MODE === '1') return;
  const platform = platformFor(environment), relay = platform.config.authMail;
  if (!relay?.subscribeSiteKey) return;
  const {audienceService} = createAppServices(platform);
  await syncRelayConfirmations(environment.DB, {apiKey: relay.apiKey, relayUrl: relay.relayUrl}, (id, now) => audienceService.confirmRelayConsent(id, now));
}

/** Reports confirmed opt-ins to the Business as company numbers (MAIL_PROVIDER=rer only); restore mode reports nothing. */
async function runSignupReports(environment: AppBindings, scheduledTime: number) {
  if (environment.MANGO_RESTORE_MODE === '1') return;
  const relay = platformFor(environment).config.authMail;
  if (relay) await reportConfirmedSignups(environment.DB, {apiKey: relay.apiKey, relayUrl: relay.relayUrl}, scheduledTime);
}

return {
  async fetch(request, environment, executionContext) {
    // Hosted deploys run this Worker before static assets; built files come from env.ASSETS.
    const asset = await staticAssetResponse(request, environment);
    if (asset) {
      // Vite changes these URLs whenever their content changes. Returning pages
      // can reuse them without revalidating every chunk across the network.
      if (/^\/assets\/[^/]+-[\w-]{8}\.(?:js|css)$/.test(new URL(request.url).pathname)
        && (asset.status === 200 || asset.status === 304)) {
        const headers = new Headers(asset.headers);
        headers.set('Cache-Control', 'public, max-age=31536000, immutable');
        return new Response(asset.body, {status: asset.status, statusText: asset.statusText, headers});
      }
      return asset;
    }
    const bindings = environment as AppBindings;
    let platform: Platform;
    try { platform = platformFor(bindings); }
    catch (error) {
      const answer = misconfiguredHealth(request, error);
      if (answer) return answer;
      throw error;
    }
    // Admit the host and reject local-only routes before reading connection
    // authority. Construct services only after that authority has been loaded.
    const transport = {fetch: (incoming: Request, env: AppBindings, context: ExecutionContext) => createApp(bindings, platform).fetch(incoming, env, context)};
    return dispatchDocuments(request, bindings, executionContext, platform, transport, async () => {await loadWooCommerce(platform);await loadSendingConnection(platform);});
  },
  async queue(batch, environment) {
    const messages = (batch as unknown as LifecycleQueueBatch).messages.filter(message => !acknowledgeHealthProbe(message));
    if (!messages.length) return;
    if (environment.MANGO_RESTORE_MODE === '1') throw new Error('Mango restore maintenance is active; retry the queue later.');
    const meter = meterStatements(environment.DB);
    const runtime = await lifecycleRuntime({ ...environment as AppBindings, DB: meter.db });
    return consumeLifecycleQueue({ messages }, { ...runtime, statementsLeft: meter.left });
  },
  scheduled(controller, environment, executionContext) {
    // Both Cron consumers must finish their durable outcomes before this tick
    // rejects. A fast report configuration failure must not cut off the
    // lifecycle consumer while it is still recording scheduler failure.
    executionContext.waitUntil(Promise.allSettled([
      runScheduled(controller, environment, lifecycleRuntime),
      runScheduledReports(controller, environment, platformFor),
      runRelayConfirmations(environment),
      runWaitingConfirmations(environment),
      runSignupReports(environment, controller.scheduledTime),
      runCompanyMailSync(environment, lifecycleRuntime, platformFor),
    ]).then(results => {
      const failure = results.find(result => result.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
    }));
  },
} satisfies ExportedHandler<AppBindings>;
}

export default createWorker();
