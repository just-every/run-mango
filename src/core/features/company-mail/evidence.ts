import type { Database } from '@/core/platform/db/client';
import { RelayCallError } from '@/core/platform/adapters/rer-company-mail';
import type { AppConfig } from '@/core/shared/platform';
import { observationStatements } from '@/core/features/sender-verification/challenges';
import { configuredFrom, digest, senderBinding } from '@/core/features/sender-verification/identity';
import { createVerificationRepository, type AuthorityState } from '@/core/features/sender-verification/repository';
import { unavailableInspection } from '@/core/features/sender-verification/service';
import { relaySignedReason, type SenderInspection } from '@/core/features/sender-verification/types';
import type { RelayState } from './relay-state';

const day = 86_400_000, answerLifetimeMs = 5 * 60_000;

/** The relay signs as the company's own domain and refuses while it cannot, so its current answer to this key is the
 * evidence. Mango observed no received message and claims no SPF, DKIM or DMARC result of its own. */
export function createRelayInspection(config: AppConfig, database: Database, relay: RelayState) {
  const repository = createVerificationRepository(database);
  async function observed(state: AuthorityState, now: number): Promise<{ state: AuthorityState; at: number; expiresAt: number } | undefined> {
    const current = state.observation_id && !state.revoked_at ? await repository.observation(state.observation_id) : null;
    if (current && current.binding_digest === state.binding_digest && current.configuration_digest === state.configuration_digest && current.expires_at > now + day)
      return { state, at: current.observed_at, expiresAt: current.expires_at };
    const id = crypto.randomUUID(), source = `relay:${id}`, expiresAt = now + 30 * day;
    const resultJson = JSON.stringify({ reason: relaySignedReason });
    await repository.db.batch(observationStatements(repository.db, state, { id, challengeId: source, receiptKey: source, receiptDigest: await digest([source, resultJson]),
      resultJson, reason: relaySignedReason, observedAt: now, expiresAt, now, promote: true }));
    const next = await repository.state(state.id);
    return next?.observation_id === id ? { state: next, at: now, expiresAt } : undefined;
  }
  return async (sender: string): Promise<SenderInspection> => {
    const now = Date.now();
    try {
      if (sender !== configuredFrom(config)) return unavailableInspection('configured-from-mismatch', now);
      await relay.outside(answerLifetimeMs);
      const binding = await senderBinding(config), configuration = { relay: new URL(config.authMail!.relayUrl).origin, signedBy: 'rer' };
      const initial = await repository.bind(await digest(['marketing-sender', binding.deployment]), await digest(binding), now);
      const configured = await repository.configuration(initial, await digest(configuration), now);
      const evidence = configured && await observed(configured, now);
      if (!evidence) return unavailableInspection('inspection-superseded', now);
      const status = { state: 'passed' as const, reason: relaySignedReason, observedAt: evidence.at, expiresAt: evidence.expiresAt };
      const inspection: SenderInspection = { ready: true, reason: relaySignedReason, checkedAt: now, expiresAt: now + 2 * answerLifetimeMs,
        provider: status, dns: status, observation: status, authentication: { spf: false, dkim: false, dmarc: false, aligned: false } };
      inspection.lease = await repository.inspection(evidence.state, inspection, now, { binding, configuration });
      return inspection.lease ? inspection : unavailableInspection('inspection-superseded', now);
    } catch (error) {
      return unavailableInspection(error instanceof RelayCallError && error.status === 401 ? 'relay-key-refused' : 'relay-unreachable', now);
    }
  };
}
