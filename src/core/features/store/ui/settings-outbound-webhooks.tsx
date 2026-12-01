import { useState, type FormEvent } from 'react';
import { requestJson } from '@/core/app/client/lib/api';
import { useResource } from '@/core/app/client/lib/use-resource';
import { useDateFormatter } from '@/core/app/client/lib/use-date-formatter';
import { webhookEvents, webhookEventTypes, type WebhookDelivery, type WebhookEvent, type WebhookSubscription } from '@/core/features/integrations/outbound-webhooks/events';

const endpoint = '/api/settings/outbound-webhooks';
const deliveryStates = {pending: 'Pending', delivered: 'Delivered', expired: 'Retry window expired', disabled: 'Subscription disabled'};
const outcomes: Record<string, string> = {
  started: 'In progress',
  delivered: 'Accepted',
  interrupted: 'Interrupted',
  http_error: 'Receiver returned an error',
  redirect_refused: 'Redirect refused',
  dns_error: 'DNS lookup failed',
  destination_refused: 'Destination refused',
  delivery_error: 'Connection or signing failed',
  window_expired: 'Retry window expired',
  authority_changed: 'Delivery cancelled',
};
const createErrors: Record<string, string> = {
  invalid_webhook_url: 'Enter a public HTTPS endpoint.',
  webhook_dns_unavailable: 'Mango could not resolve that host. Check the address and try again.',
  webhook_already_subscribed: 'This endpoint already has an active subscription.',
};

function DeliveryLog({subscription}: {subscription: WebhookSubscription}) {
  const [pages, setPages] = useState<number[]>([]);
  const before = pages.at(-1);
  const resource = useResource<{deliveries: WebhookDelivery[]; nextBefore: number | null}>(endpoint + '/' + subscription.id + '/deliveries' + (before ? '?before=' + before : ''));
  const format = useDateFormatter();
  return <div>
    <div className="settings-actions">
      <button className="secondary-action" type="button" disabled={resource.loading} onClick={() => {
        if (before) setPages([]);
        else void resource.reload();
      }}>Refresh deliveries</button>
      {before ? <button className="secondary-action" type="button" onClick={() => setPages(current => current.slice(0, -1))}>Newer deliveries</button> : null}
      {resource.data?.nextBefore ? <button className="secondary-action" type="button" onClick={() => {
        const next = resource.data?.nextBefore;
        if (next) setPages(current => [...current, next]);
      }}>Older deliveries</button> : null}
    </div>
    {resource.loading ? <p role="status">Loading deliveries…</p> : null}
    {resource.error ? <p className="inline-error" role="alert">Delivery history is unavailable.</p> : null}
    {resource.data?.deliveries.length === 0 ? <p>No deliveries yet.</p> : null}
    {resource.data?.deliveries.map(delivery => <article key={delivery.id} className="settings-operator">
      <h4>{webhookEvents[delivery.type]} · {deliveryStates[delivery.state]}</h4>
      <p><code>{delivery.eventId}</code> · {format(delivery.occurredAt)}</p>
      {delivery.state === 'pending' ? <p>Next check {format(delivery.nextAt)} · Retry window ends {format(delivery.expiresAt)}</p> : null}
      {delivery.attempts.length ? <ol aria-label="Delivery attempts">
        {delivery.attempts.map(attempt => <li key={attempt.number}>
          {format(attempt.startedAt)} · {outcomes[attempt.outcome] ?? attempt.outcome}{attempt.httpStatus ? ' · HTTP ' + attempt.httpStatus : ''}
        </li>)}
      </ol> : null}
    </article>)}
  </div>;
}

export function SettingsOutboundWebhooks() {
  const resource = useResource<{subscriptions: WebhookSubscription[]}>(endpoint);
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<WebhookEvent[]>([]);
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState<string>();
  const [disable, setDisable] = useState<string>();

  async function subscribe(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const response = await requestJson<{signingSecret?: string; error?: string}>(endpoint, {method: 'POST', body: JSON.stringify({url, events})});
      if (response.status !== 201 || !response.data.signingSecret) {
        setError(createErrors[response.data.error ?? ''] ?? 'Mango could not create the subscription. Try again.');
        return;
      }
      setSecret(response.data.signingSecret);
      setUrl('');
      setEvents([]);
      await resource.reload();
    } catch {
      setError('Mango could not confirm creation. Refresh the subscription list.');
    } finally {
      setBusy(false);
    }
  }

  async function disconnect(id: string) {
    setBusy(true);
    setError('');
    try {
      const {status} = await requestJson(endpoint + '/' + id, {method: 'DELETE'});
      if (status !== 200) throw new Error('Subscription disable failed');
      setDisable(undefined);
      await resource.reload();
    } catch {
      setError('Mango could not confirm that the subscription was disabled. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return <section aria-labelledby="outbound-webhooks-title">
    <h3 id="outbound-webhooks-title">Outbound webhooks</h3>
    <p>Send selected events, including Mango contact IDs, to an HTTPS endpoint you trust. <a href="/docs/integrations#outbound-webhooks">See signing and retry details</a>.</p>
    {resource.loading ? <p role="status">Loading subscriptions…</p> : null}
    {resource.error ? <p role="alert">Subscriptions are unavailable. <button type="button" className="secondary-action" onClick={() => void resource.reload()}>Refresh subscriptions</button></p> : null}
    {secret ? <div className="notice-warning integration-secret">
      <h4>Save the signing secret</h4>
      <p>Copy it to your receiver’s private settings. Mango shows it once.</p>
      <label htmlFor="outbound-webhook-secret">Webhook signing secret</label>
      <textarea id="outbound-webhook-secret" value={secret} readOnly rows={2} spellCheck={false} autoComplete="off" />
      <button type="button" className="secondary-action" onClick={() => setSecret('')}>Hide signing secret</button>
    </div> : <form className="integration-create" onSubmit={event => void subscribe(event)}>
      <label htmlFor="outbound-webhook-url">Webhook endpoint
        <input id="outbound-webhook-url" type="url" required maxLength={2048} placeholder="https://example.com/mango/events"
          value={url} onChange={event => setUrl(event.target.value)} />
      </label>
      <fieldset disabled={busy}>
        <legend>Events to send</legend>
        {webhookEventTypes.map(choice => <label key={choice} className="integration-scope">
          <input type="checkbox" checked={events.includes(choice)} onChange={event =>
            setEvents(current => event.target.checked ? [...current, choice] : current.filter(value => value !== choice))} />
          <span>{webhookEvents[choice]}</span>
        </label>)}
      </fieldset>
      <button className="primary-action" disabled={busy || !events.length} type="submit">Subscribe endpoint</button>
    </form>}
    {error ? <p className="inline-error" role="alert">{error}</p> : null}
    {resource.data?.subscriptions.length === 0 ? <p>No webhook subscriptions yet.</p> : null}
    <ul className="webhook-subscriptions">{resource.data?.subscriptions.map(subscription => <li key={subscription.id}>
      <div className="settings-operator">
        <p className="settings-operator__name"><strong>{subscription.url}</strong><span>{subscription.disabledAt ? 'Disabled' : 'Active'}</span></p>
        <small>{subscription.events.map(event => webhookEvents[event]).join(' · ')}</small>
        <div className="settings-actions">
          <button type="button" className="secondary-action" aria-expanded={expanded === subscription.id}
            onClick={() => setExpanded(expanded === subscription.id ? undefined : subscription.id)}>Delivery log</button>
          {!subscription.disabledAt && disable !== subscription.id ?
            <button type="button" className="secondary-action" disabled={busy} onClick={() => setDisable(subscription.id)}>Disable endpoint</button> : null}
        </div>
        {disable === subscription.id ? <div className="settings-removal notice-warning">
          <p>Stop new deliveries and retries to this endpoint?</p>
          <div className="settings-actions">
            <button type="button" className="danger-action" disabled={busy} onClick={() => void disconnect(subscription.id)}>Confirm disable</button>
            <button type="button" className="secondary-action" onClick={() => setDisable(undefined)}>Keep endpoint</button>
          </div>
        </div> : null}
        {expanded === subscription.id ? <DeliveryLog key={subscription.id} subscription={subscription} /> : null}
      </div>
    </li>)}</ul>
  </section>;
}
