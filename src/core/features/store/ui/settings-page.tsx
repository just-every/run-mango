import {SettingsProperties} from './settings-properties';
import {SettingsIncumbentRestrictions} from './settings-incumbent-restrictions';
import {SettingsSending} from './settings-sending';
import {SettingsWooCommerce} from './settings-woocommerce';
import {SettingsAudienceExclusions} from './settings-audience-exclusions';
import {GlobalHoldoutSettings} from '@/core/features/audience/ui/global-holdout-settings';
import {SettingsDomainGuide} from './settings-domain-guide';
import {SettingsStripe} from './settings-stripe';
import {Can} from '@/core/features/auth/ui/permissions';
import type { Provider } from '@/core/app/client/lib/types';
import { useResource } from '@/core/app/client/lib/use-resource';
import { LoadState } from '@/core/app/client/ui/layout';
import { KeepTogether } from '@/core/features/site/BodyText';
import { SettingsNewsletterZone } from '@/core/features/settings/newsletter-zone-fields';

import { ProviderStatus } from './store-page';
import type { SettingsOperator } from './settings-operator-actions';
import { SettingsOperators } from './settings-operators';
import { SettingsSender } from './settings-sender';
import { SettingsLinkHosts } from './settings-link-hosts';
import { SettingsIntegrations } from './settings-integrations';

type ProviderResponse = { providers: Provider[]; off: string[] };

export function SettingsPage() {
  const operator = useResource<{ operator: SettingsOperator }>('/api/operator');
  const providers = useResource<ProviderResponse>('/api/settings/providers');
  if (operator.loading) return <LoadState />;
  if (!operator.data) return <LoadState error={operator.error} />;
  return (
    <div className="page-flow settings-page">
      <header className="page-head">
        <div className="page-head__text">
          <h1>Settings</h1>
          <p className="page-head__lead">Operator identity and sending connections.</p>
          {operator.data.operator.role === 'owner' ? <p><a href="#own-agent-title">Your own agent</a></p> : null}
        </div>
      </header>
      <Can permission="provider.connect"><SettingsSending /></Can>
      <Can permission="settings.manage"><SettingsSender operatorEmail={operator.data.operator.email} /></Can>
      <Can permission="settings.manage"><SettingsNewsletterZone /></Can>
      <Can permission="settings.manage"><SettingsLinkHosts /></Can>
      <Can permission="settings.manage"><SettingsAudienceExclusions /></Can>
      <Can permission="holdout.manage"><GlobalHoldoutSettings /></Can>
      <Can permission="integration.manage"><SettingsIntegrations /></Can>
      <Can permission="integration.manage"><SettingsProperties /></Can>
      <Can permission="settings.manage"><SettingsStripe /></Can>
      <Can permission="settings.manage"><SettingsWooCommerce /></Can>
      <Can permission="settings.manage"><SettingsIncumbentRestrictions /></Can>
      <Can permission="settings.manage"><SettingsDomainGuide /></Can>
      {operator.data.operator.role === 'owner' ? <section className="panel" aria-labelledby="own-agent-title">
        <p className="eyebrow">Agents</p>
        <h2 id="own-agent-title">Your own agent</h2>
        <p>Let the agent on your own computer work in Mango. You make a key, choose <strong>Look only</strong> or <strong>Look and work</strong>, and can stop it at any time. You need no Business account and no mail set-up for it.</p>
        <p><a href="/agents/keys">Let your own agent in</a></p>
        <p><a href="/agents">See what agents did and what waits for you</a></p>
      </section> : null}
      <div className="settings-grid">
        <section className="panel settings-current" aria-labelledby="current-operator-title">
          <p className="eyebrow">Current operator</p>
          <h2 id="current-operator-title"><KeepTogether text={operator.data.operator.displayName} /></h2>
          <p>{operator.data.operator.email}</p><p>Role: {operator.data.operator.role}</p>
          {operator.data.operator.role === 'owner' ? <p className="muted-copy">Sign in without email and without anyone else: make an owner key, keep it in your password manager, and use <strong>Sign in with your owner key</strong> on the sign-in page. <a href="/auth/owner-key">Owner key</a></p> : null}
        </section>
        <Can permission="operators.manage"><SettingsOperators current={operator.data.operator} /></Can>
      </div>
      <Can permission="settings.manage">{providers.error ? <p className="inline-error settings-providers-error" role="alert">Unable to load delivery connections. <button className="secondary-action" onClick={() => void providers.reload()}>Try again</button></p> : null}
      {providers.data ? <ProviderStatus providers={providers.data.providers} /> : null}
      {providers.data?.off.length ? <p className="muted-copy settings-note">Off in this setup: {providers.data.off.join(', ')}. <a href="/docs/going-live">The going-live guide</a> explains the optional modules.</p> : null}</Can>
    </div>
  );
}
