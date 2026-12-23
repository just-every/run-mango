# Connect another application

An integration credential lets an application such as Coffer keep contacts and email preferences in step with Mango. Open **Settings → Integration credentials**, give the connection a name and select its scopes. An Owner, Admin or Manager can create or revoke it. Copy the credential when it appears: Mango shows it once and stores only its hash. Keep it in the other application's private settings, never in browser code or a repository.

| Scope | Access |
| --- | --- |
| `contacts:read` | Read contacts, fields, tags and integration lists. |
| `contacts:write` | Upsert contacts into its lists and suppress email. |
| `events:read` | Read unsubscribe, bounce, complaint and suppression changes. |
| `clicks:read` | Read which contacts clicked a sent issue, and which links. |
| `campaigns:send` | Dispatch a due campaign already approved by a person for the credential's exact saved segment. |

A credential grants no operator sign-in, campaign editing or approval. Every request is recorded in **Settings → Integration activity**, including refused requests. Revocation stops the next request. Create a replacement and update the client before revoking an old credential when rotating access.

## Send a contact to Mango

Run these commands on the client server. Set `MANGO_URL` to your installation and `MANGO_TOKEN` to its scoped credential in your private shell environment. Every request uses HTTPS outside local development.

```sh
curl --fail-with-body "$MANGO_URL/api/integrations/v1/contacts" \
  -X PUT -H "Authorization: Bearer $MANGO_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"email":"donor@example.test","displayName":"Alex River","segmentName":"Coffer donors","fields":{"cofferDonorId":"donor-42","lifetimeGifts":125},"tags":["donor"],"subscribe":true,"consent":{"source":"Coffer signup form","evidence":"I agree to receive the monthly fundraising newsletter from River Garden.","brandOrLegalSender":"River Garden","messageCategory":"fundraising","frequencyDisclosure":"Monthly","destinationJurisdiction":"US","consentVersion":"signup-v1","occurredAt":"2026-10-01T12:00:00Z"}}'
```

Use evidence the person actually gave, covering this sender, category and frequency. `subscribe: true` requires every consent field and uses fixed double opt-in for Mango API captures: an eligible new address stays pending until its recipient confirms the one confirmation email. Repeating identical evidence sends no second confirmation. A missing sending connection returns `confirmation_delivery_unavailable`; it never grants subscription. A donor's gift alone is not email permission. Omit `subscribe` to sync a contact without subscribing them. Existing unsubscribes and suppressions always win; this API cannot remove them or resubscribe a person.

Email is normalized and identifies one contact. Repeating the request updates that contact rather than adding another. Fields and tags belong to the profile; they grant no consent. `segmentName` creates or reuses an integration's saved list. Lists remain available when you rotate a credential. The response includes `contact.segmentIds`. Its name, fields and tags come only with `contacts:read`. Later requests can use `segmentId` instead of `segmentName`; choose exactly one. The write scope can update integration lists, but cannot rewrite an operator's dynamic segment.

```sh
curl --fail-with-body "$MANGO_URL/api/integrations/v1/segments" \
  -H "Authorization: Bearer $MANGO_TOKEN"
curl --fail-with-body "$MANGO_URL/api/integrations/v1/contacts?email=donor%40example.test" \
  -H "Authorization: Bearer $MANGO_TOKEN"
```

### Add or remove one tag

`tags` replaces the whole set, including tags another application or a person put there. To change only your own, send `addTags` or `removeTags` instead. The rest stay as they are, and repeating the request changes nothing more.

```sh
curl --fail-with-body "$MANGO_URL/api/integrations/v1/contacts" \
  -X PUT -H "Authorization: Bearer $MANGO_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"email":"donor@example.test","addTags":["in-deal"],"removeTags":["prospect"]}'
```

A tag change needs no list. Without `segmentName` or `segmentId` it only changes a contact Mango already holds: an unknown address returns `404 contact_not_found` and nothing is created. A tag never subscribes anyone.

## See who clicked an issue

An issue's report gives an agent counts, never people. To know who showed interest, use a credential with `clicks:read` and the issue's `campaign_id`:

```sh
curl --fail-with-body "$MANGO_URL/api/integrations/v1/campaigns/CAMPAIGN_ID/clicks?limit=100" \
  -H "Authorization: Bearer $MANGO_TOKEN"
```

Each entry in `clickers` has the contact's `email`, current `emailStatus`, number of `clicks`, first and last click times, and the `links` they opened. Known automated clicks are left out. `unnamedClicks` counts human clicks with no contact left to name. Follow `nextCursor` until it is `null`.

Read `coverage` first. `tracked` means every email handed to the provider was accepted with tracked links. `partial` means some were not, or that a reader was erased since, so others may have clicked unseen. With any other word `clickers` and `unnamedClicks` are `null`: nobody knows who clicked, which is not the same as nobody clicking. The words are `not_sent`, `no_acceptance` (no provider has confirmed taking an email), `tracking_off`, `no_links` and `erased`. A click shows interest. It is not a reply, a request to be contacted or consent.

## Stop email in both applications

When someone chooses no email in Coffer, record that refusal there first, then suppress the destination in Mango. Keep the same idempotency key when retrying the same refusal after a network failure. Suppressions work even before the contact arrives and block every marketing send through Mango's existing eligibility checks.

```sh
curl --fail-with-body "$MANGO_URL/api/integrations/v1/suppressions" \
  -X POST -H "Authorization: Bearer $MANGO_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"email":"donor@example.test","reason":"Email consent withdrawn in Coffer","idempotencyKey":"coffer:donor-42:consent-8","occurredAt":"2026-10-17T10:00:00Z"}'
```

To bring Mango refusals back, read the change feed. Start with cursor `0` and retain the returned `nextCursor` only after applying every event in that page.

```sh
curl --fail-with-body "$MANGO_URL/api/integrations/v1/events?cursor=0&limit=50" \
  -H "Authorization: Bearer $MANGO_TOKEN"
```

Each event has a stable `id`, increasing `sequence`, `type` (`unsubscribe`, `bounce`, `complaint` or `suppression`), `channel`, `email`, `contactId`, `cause` and `occurredAt` in milliseconds since the Unix epoch. An empty page keeps the cursor. Deduplicate by event ID, record no-email against the matching donor, and save the page cursor in the same durable client operation where possible. Re-reading a cursor gives the same events, so interruption is safe. Events erased with a contact disappear; sequence gaps are normal. An unmatched provider event can have no readable email, to preserve Mango's erasure protection; skip it when no destination is available. Email bounces are delivered as facts, including soft bounces: the client can conservatively mark no-email or use the cause to apply its own policy. Mango's own suppression policy still governs its sends.

This feed includes confirmed unsubscribe clicks, mailbox one-click unsubscribes and verified provider events. It is a pull API; Mango does not offer outbound signed webhooks here. Poll it before preparing an audience and before sending from the client. Do not reflect an imported refusal into an endless new refusal event.

## Work beside a CRM

An agent can turn readers into leads by carrying a few facts between Mango and a CRM. Neither product needs to know about the other. The owner issues one credential with `contacts:read`, `contacts:write`, `events:read`, `events:write` and `clicks:read`; the agent keeps it privately, beside its Mango connection. It is a separate permission: pausing or stopping the agent at `/agents` does not end it. To end it, revoke it in **Settings → Integration credentials**.

The CRM calls below are for [Run Orbit](https://github.com/just-every/run-orbit). Another CRM needs the same four facts: the person, where they came from, whether they are in a deal, and any refusal.

1. **Carry refusals first, both ways.** Read `/events` from your saved cursor and record each `unsubscribe`, `complaint` and `suppression` in the CRM. Send each CRM refusal to `/suppressions`. In Orbit, a refusal is a contact with `contactability` set to `do_not_contact`: use `orbit.records.update`, or `orbit.records.create` for someone it does not hold. Orbit then stops all outreach to that person, so for a customer or someone in an open deal who only left the newsletter, follow company policy first.
2. **Find the interested readers.** Read `/campaigns/CAMPAIGN_ID/clicks`. Replies go to the company's own mailbox, not to Mango: match them by subject, then find the reader with `/contacts?email=`.
3. **Add the right ones once.** Call `orbit.prospects.add` with one `source` for the issue. Give it a name no other issue shares, such as `Mango 2026-10-06: Three small offices`, `kind` `newsletter`, and the issue's review URL. Use a stable `deliveryKey` for each person. Orbit answers `added`, `existing`, `duplicate` or `suppressed` for each; only `added` is a new lead.
4. **Hold people in a deal out of the wrong mail.** Send `addTags: ["in-deal"]` for each, and give the segment you mail an exclusion for that tag. Mango checks it again at sending, so a tag added after approval still holds that person out. Use `removeTags` when the deal closes. An issue sent to all newsletter subscribers has no such exclusion, and neither does a welcome series.
5. **Show what an issue started.** `orbit.prospects.list` with `includeLeads: true` groups leads, open deals and won deals by the source name from step 3. To show the sale in Mango too, send one [conversion event](#web-analytics-tagging) for the won deal, with the deal's ID as its `eventId`. The owner first chooses that event's metric as the conversion in Insights. Mango credits an issue only when that person clicked it inside the attribution window, so a deal that began with a reply stays unattributed there. The CRM's source is the record for those.

Before drafting, read `audience_exclusions` in `mango.segments.preview`. It says how many people each rule held out, including your own rule by its reason. One person can count under several reasons.

## Dispatch an approved segment campaign

First a Mango operator saves the campaign against the integration's segment, reviews its exact content and approves its schedule. Then a credential with `campaigns:send` can request dispatch of a due step:

```sh
curl --fail-with-body "$MANGO_URL/api/integrations/v1/campaigns/CAMPAIGN_ID/send" \
  -X POST -H "Authorization: Bearer $MANGO_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"revisionId":"APPROVED_REVISION_ID","segmentId":"SEGMENT_ID"}'
```

This preserves approval, the frozen audience, schedule, provider readiness and last-moment suppression checks. It cannot approve, change a revision, bring a schedule forward or send to an arbitrary address. A request accepted for queueing is not a delivery receipt. See [Approval and sending](approval-and-sending.md).

## Errors and hosting

Missing or revoked credentials return `401`; missing scopes return `403`; invalid input returns `400`; a conflict with approval, consent or a segment returns `409`. Rate-limited requests return `429` with `Retry-After`. Wait before retrying. Do not retry a send with a changed campaign revision to bypass an approval conflict.

On RER Managed, outbound calls to other providers are **not available yet**. Subscriber writes and the inbound change feed need no outbound provider request. Self-hosted installations can use the scoped API with their configured sending connection. A connection cannot grant access to the hosting account or its operator session.

## Stripe

An Owner connects Stripe in Settings with a restricted key granting read access to customers, charges and PaymentIntents (and, for a paid tier, write access to Checkout Sessions and read access to Prices and Subscriptions), and the webhook signing secret. Mango shows test/live mode, the key’s last four characters and the connecting operator/time. Only Owners can connect, replace or disconnect. Both secrets are encrypted under the installation signing key, never returned by the API and excluded from account exports. Restore requires reconnecting Stripe in the destination. Keep the installation signing key safe.

Configure Stripe to send customer, payment-intent, charge, Checkout session, invoice, subscription and refund events to `/webhooks/commerce/stripe` on your Mango origin. Match test/live mode to the key. Mango verifies Stripe-Signature over the exact request bytes with a five-minute tolerance before reading the event, refuses mode mismatches and imports allowlisted facts through `commerce.store.v1`. Event identity is Stripe’s event id; a replay adds no event. Customers resolve by their Stripe customer’s email, without granting marketing consent. A cancellation still applies by subscription id when Stripe has deleted the customer; Mango retains the existing contact association where available and never invents an address or consent. When a verified event needs a Stripe read during a Stripe outage, Mango answers with a retryable failure and records one failed operation carrying Stripe’s error on the Store page; Stripe’s retry after recovery imports it once.

The connection declares customer, payment, checkout-session, subscription and refund sources. Timelines include subscription.started, subscription.renewed, subscription.past_due and subscription.canceled facts; invoice.payment_failed is recorded as a payment failure, and past_due is recorded only from Stripe’s subscription status. Payment Links use the same Checkout event format. These are positive observations, not an exhaustive store snapshot or proof that an absent event did not occur. A [customer flow](agents.md#write-to-a-customer-because-of-an-event-or-a-date) can start from a recorded subscription event such as subscription.canceled. The connection has not yet been tried against a live Stripe account.

### Paid tier

An Owner names a paid topic, the free topic and an active recurring Stripe price; Stripe Tax is always on. With an Owner-saved paid tier, readers open `/subscribe?paid=1` to review its recurring price, Stripe Tax notice and newsletter consent, then continue to Stripe-hosted Checkout. The page calls `/paid/checkout`, which creates a subscription-mode Stripe Checkout session with automatic tax and immediate-confirmation card payments on your own Stripe account and returns its URL. Mango never sees card data and never holds funds; it stores Stripe ids, subscription states and the tax Stripe reports. Every price of the saved price’s Stripe product buys the same tier. To sell a year, add a yearly price to that product and share a Stripe Payment Link for it with automatic tax on; no metadata is needed. The signup page still offers only the saved price, and a subscription to another product does not join the paid topic. Every verified subscription-affecting notification triggers a fresh subscription read: active or trialing joins the paid topic; past_due, unpaid, paused, incomplete, incomplete_expired and canceled leave. A later active or trialing read rejoins. Event delivery order and its created second do not order membership; equally fresh conflicting reads leave the paid topic. A failed read removes paid eligibility, advances the delivery fence and records a retryable failed operation; a successful fresh read on retry can restore membership. Cancellation changes only paid membership, so a canceled reader with confirmed consent can still receive free issues. Payment never creates or widens consent, and unsubscribes and suppression still win. An approved paid-only send rechecks current membership and fences a paid-state change immediately before hand-off. The Settings count uses the same selected-address confirmed-consent and suppression checks as delivery. Paid subscriptions are not finished: a trial against a Stripe sandbox with a restricted key, and the connection to Nectar, are still to come.

Checkout returns to `/subscribe?paid=1&returned=1`, which explains payment confirmation and the next newsletter. Mango has no card or payment-method fields. The unchecked newsletter-consent choice is separate from payment: its explicit submission records consent evidence labelled `paid-checkout` and uses the existing confirmation service once per payer address per Checkout session. A subscribed, confirmed address needs no second confirmation. A payer who never confirms receives no paid or free newsletter beyond that one confirmation; unsubscribed addresses remain unsubscribed until their own confirmation, and suppression always wins. A signed payment notification never creates or widens consent. The existing public erasure job removes the payer address and consent evidence under the audit-fact rule.

## WooCommerce

In Settings, connect the store’s public HTTPS URL (including its WordPress subdirectory, if any) and a WooCommerce REST API consumer key and secret with **Read** permission. Choose a separate, strong webhook secret used exclusively for this store’s Mango connection and confirm that custody in Settings. Credentials stay encrypted in the installation database and do not leave in data exports; reconnect on a restored installation. Only the Owner can connect, replace or disconnect.

In WooCommerce → Settings → Advanced → Webhooks, create active `customer.created`, `customer.updated`, `product.created`, `product.updated`, `order.created` and `order.updated` webhooks. Use the delivery URL displayed in Mango Settings, the exclusive secret, and REST API v3. Mango verifies the exact signed body, store URL and delivery identity, then reads the current object from that connected store. Order updates also refresh refunds. A repeated delivery updates the same source records; conflicting signed bytes under the same delivery identity are refused. No order key, payment/recovery URL, billing address, IP address or arbitrary metadata is imported.

Open Store and sync Customers, Products, Orders and Refunds. Each source retains its last completed sync and shows a failed operation if the provider refuses a page. Retry resumes its saved cursor. Source identifiers include the store identity; source creation and update times remain separate. A new connection requires fresh syncs. Disconnect cancels pending WooCommerce syncs and retains imported records. This connection uses Mango’s existing single-store snapshot authority; disconnect an installation-configured Shopify store before connecting WooCommerce.

WooCommerce orders and refunds use the same financial projection as the existing store adapter. Refunds include merchant-recorded manual refunds; the source record separately retains whether the payment gateway API performed the refund. Install the [Mango WordPress plugin](https://github.com/just-every/run-mango/tree/main/extensions/mango-woocommerce) for onsite observations, checkout detection and the native signup form shortcode. Its [installation guide](https://github.com/just-every/run-mango/blob/main/extensions/mango-woocommerce/INSTALL.md) explains explicit store-owner enablement, consent-manager wiring, GPC, the 30-day first-party cookie and WordPress outbox retention. Tracking is off initially and identifies only signed-in store customers. Enable the verified plugin connection in Mango, then sync Cart and Browsing Event in Store. Save and explicitly activate a checkout flow revision in Settings: an eligible abandoned-checkout observation tags the contact once and exits without sending a message. A store customer remains non-subscribed unless Mango already holds their consent, and existing opt-outs and suppression remain unchanged.

## Web analytics tagging

Settings → Web analytics tagging lets an Owner or Admin save static UTM defaults. New campaign drafts freeze those defaults; copies retain their source policy. Changing defaults never changes an approved revision or an already prepared provider request. A draft can disable tagging in the same Settings group and must be reviewed again.

The adopted `campaign.analytics.v1` defaults are source `mango`, email medium `email`, SMS medium `sms`, campaign name as a bounded slug, and content as the message revision id. Explicit values are at most 64 characters, have no interpolation and cannot contain an email address. Contact fields, names, addresses, ids and consent tokens are never read to generate UTM values. Only HTTP/HTTPS links are tagged; managed unsubscribe, confirmation, preference and contact links and mailto/tel/SMS links retain their original destinations. Existing author UTM keys win. URL encoding preserves the query and fragment. Click reports still identify the original authored link by its position and destination.

A sibling [Vane](https://github.com/just-every/run-vane) goal can use the existing scoped custom-conversion event endpoint: `POST /api/integrations/v1/events`, scope `events:write`, a named metric such as `vane_goal`, a known contact id, immutable event id, occurrence time, kind `conversion`, valueMinor `0` and currency `USD`. Replaying the same event id and body creates no second event; an unknown contact returns `contact_not_found` and stores nothing. Missing contact input is invalid. The credential namespace, rate limit and integration audit apply. Mango makes no call to Vane. General custom-event tracking uses the events API described below. Flow-based reporting is not built yet.

## General custom events and JavaScript

`POST /api/integrations/v1/events` accepts a general fact with `events:write`:

```json
{"name":"sample.requested","contactId":"CONTACT_ID","idempotencyKey":"website:sample:42","occurredAt":"2026-10-23T10:00:00Z","properties":{"sample":"linen","quantity":2}}
```

The contact must already exist. This endpoint never creates a contact, subscribes anyone or sends a message itself. An active [customer flow](agents.md#write-to-a-customer-because-of-an-event-or-a-date) can start from a recorded event (`trial.started`, `trial.ending`, `job.completed`, `subscription.canceled` or another name you use) and stops when its goal event is recorded. Send the true `occurredAt`: a flow counts from it, not from the time of the call. Record `email.replied` when a person answers a message, because Mango cannot read a mailbox. A key and idempotency key identify one immutable fact: retry unchanged to receive `replayed`; different content returns `409 idempotency_conflict`. Facts retain their key source and occurrence time on the contact timeline. Properties are flat strings, finite numbers, booleans or null, at most 50 values and 16 KiB for the complete fact; strings are bounded to 2,000 characters. Future events are refused. Existing source-record merge, export, archive and erasure rules apply.

The same route retains its financial-conversion format. `GET /contacts?email=...` returns a profile's integration `segmentIds`, and `GET /segments` names those lists. `GET /contacts/CONTACT_ID/segments` returns current rule-derived membership using the operator profile matcher, with unavailable source-dependent segments explicitly marked `unavailable`. A subscribe write without evidence returns `400 consent_evidence_required`; full evidence must still pass validation and existing opt-outs and suppressions win. Each key has its own 60-request UTC-minute allowance; `429 rate_limited` includes `Retry-After`.

The machine-readable OpenAPI description is `/api/integrations/v1/openapi.json`. The dependency-free JavaScript module is `/api/integrations/v1/client.mjs`:

```js
import {createMangoClient} from '/api/integrations/v1/client.mjs';
// Server-side: keep this key in your application's private settings.
const mango = createMangoClient({baseUrl: mangoApiUrl, token: serverHeldKey});
await mango.track(event);
```

Methods are `identify`, `profiles`, `memberships`, `segments`, `clicks`, `track`, `changes` and `suppress`. There is no automatic tracking, browser storage or automatic retry. A website must send through its own authenticated, consent-aware server proxy; omit `token` in its browser client and point `baseUrl` at that proxy. Never embed an installation key in public JavaScript. Mango does not grant cross-origin browser admission or collect anonymous visitors through this API. Host and server-proxy authorization are the website operator's responsibility.

## Mailchimp restrictions during a parallel run

The Owner opens **Settings → Mailchimp restrictions**, supplies the account data center, audience ID and API key, and explicitly authorizes audience reads and restrictive writes. Connect each moved audience that still sends. The key is encrypted on this installation, never returned and excluded from account exports; reconnect after a restore.

Import the audience first, then connect. Mango reads every member status before approval and on the minute scheduler, and before each handoff every status changed since its last clean read. A connection with many restrictions Mango has not seen records 50 a minute, and mail waits until it has caught up. Unsubscribed members become locally unsubscribed; cleaned members are suppressed. A later subscribed snapshot never upgrades a Mango restriction. Mango's own unsubscribes and suppressions are written back as `unsubscribed`, including recipient one-click requests. A restriction Mango read from Mailchimp stays there as it was, so a cleaned member remains cleaned. Failed writes leave the local restriction in force and are retried from that ledger on synchronization. Settings shows the failure; approval and delivery wait for recovery. **Synchronize restrictions** retries immediately. **End parallel connection** first synchronizes, refuses while that fails, then deletes the key and stops subsequent reads and writes. If the Mailchimp account is closed or its key was revoked, **End without synchronizing** appears beside the failure. It works only when Mailchimp says that the key or the audience is gone, so a passing error or a slow answer does not end the connection. To end it then, revoke the key in Mailchimp first. Every restriction Mango has recorded stays. Opt-outs made in Mailchimp since the last clean read then stay unknown to Mango, so import a last export first if you still can.

This connection synchronizes email restrictions only. It does not import subscribers, grant new permission, activate a flow or synchronize subscribed state. Other incumbent providers and their synchronization mechanisms remain separate move-in work. Restriction behavior is exercised against a Mailchimp-shaped network fixture; no live provider account qualification is claimed.

## Reviews and loyalty

Owner and Admin can open **Settings → Reviews and loyalty** to connect inbound Judge.me, Okendo and Smile.io observations. Each connection uses the existing `integration.manage` permission plus an Owner/Admin check. Managers cannot read or change it. Configure the displayed HTTPS webhook path in the provider; Mango makes no provider request and creates no provider subscription. Secrets use the installation's existing AES-GCM credential sealer, are never returned and are excluded from account exports. Reconnect after restoration. Replacing or disconnecting revokes the old adapter key.

Use a store-specific Judge.me private API token, not a shared OAuth app secret, and confirm its exclusive store custody. Judge.me's `Judgeme-Hmac-Sha256` hexadecimal HMAC covers the exact body (`X-Judgeme-Hmac-Sha256` is also recognized as documented by Judge.me). The supported review envelope supplies `review.id`, `review.created_at`, `review.reviewer.email` and `review.rating`. Register only review-created notifications for this connection. Unsigned data is refused; unknown payload shapes are refused rather than guessed.

Okendo uses Svix: the `svix-id`, `svix-timestamp` and exact body form the signed message; signatures use the configured `whsec_` secret, and timestamps must be within five minutes. Configure your subscriber ID. Signed `review.create`, completed positive `loyalty_earning_transaction` and `loyalty_customer.update` with its tier-entry date become `review.submitted`, `loyalty.points_earned` and `loyalty.tier_changed`. The signed subscriber ID must match the connection.

Smile verifies the base64 `Smile-Signature` HMAC over `Smile-Timestamp.body`, with a five-minute bound. Configure the app client secret and your Smile account ID; a different signed account is refused. Its documented `customer/updated` notification becomes `loyalty.profile_observed`. A balance is an observation, not proof that points were earned, and this adapter does not infer a tier transition. Smile's partner app registration remains the operator's responsibility.

Yotpo is listed but disabled: its signature protocol has not been verified in this build. Connection and ingestion return `adapter_signature_protocol_unverified`; no unsigned alternative is accepted. This is a known gap, alongside Smile's earned-points and tier-transition coverage, live provider payload confirmation and the review-request flow, which is not built yet.

Every accepted fact goes through the same scoped events API, with its provider source and key attribution. Only an existing contact's exact saved email is matched. Events never create contacts, add consent or send mail. Unknown addresses are counted, never saved; only keyed replay digests remain. Provider event identities and receipts make repeated signed notifications return `409 adapter_webhook_replayed`, including after reconnection and contact erasure. Signed bytes changed under an existing identity return `idempotency_conflict`. Connection secrets stay outside exports; contact facts and address-free receipts follow the native archive/export/import rules. Imported connections stay disconnected.

Signature references: [Judge.me](https://judge.me/help/en/articles/8299679-verifying-webhooks-from-judge-me), [Okendo](https://docs.okendo.io/docs/webhooks/getting-started), [Okendo topics](https://docs.okendo.io/docs/webhooks/topics), [Smile](https://dev.smile.io/guides/apps/webhooks). These were tested with locally signed sample payloads; no provider account, real consent or outbound provider call was used.
