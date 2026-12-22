# Selected Managed transactional mail

The owner's Managed mail direction supersedes **BASE-DATA-005** only for the explicitly selected `MAIL_PROVIDER=rer` mail connection. Every relay key permits transactional sign-in and subscription confirmation messages to the RER-assigned HTTPS `MAIL_RELAY_URL`. The relay receives one recipient address, subject, text and optional HTML, authenticated with the private installation credential; it owns the sending identity. These are the declared `mail-sender` external's messages under BASE-DATA-004, not telemetry or general workspace access. Free and Assisted installations retain their own-provider choices and no RER mail dependency.

Managed mail depends on active Managed service and a valid relay credential. Revocation, inactive access or service failure can prevent mail; Mango reports the problem through its normal delivery policy and never changes to another provider or a local outbox. The credential remains server-side. For an installation key this exception grants no newsletter sender, authentication, unsubscribe, deduplication or delivery-evidence authority: MSG-001/002/003 and SEND-001/008 retain their existing requirements.

## Newsletters with a Business tool's key

A Business tool's key (`mail.sender`'s answer, recognised by its `MAIL_SUBSCRIBE_SITE_KEY`) also sends newsletters and campaigns as the company's own domain. A complete SendGrid or Resend marketing connection takes its place.

- **Who receives what.** The relay also receives a message key, a reply-to address, the addresses of people who opted out, and the addresses whose opt-out or subscription Mango checks before writing to them.
- **What the relay supplies.** It chooses From on the company's proved and signed domain, adds the postal footer and one-click unsubscribe, and refuses while its owner has not turned on mail to people outside the company. These stand in for MSG-001's From and footer, MSG-002's evidence and MSG-003's headers. Mango records the relay's answer and claims no SPF, DKIM or DMARC observation of its own.
- **Deduplication.** The relay keeps a message key for 30 days. Mango saves the route and key before each request, and repeats only that request.
- **Evidence.** A relay `202` is acceptance. The relay's later status can turn an accepted outside message into a failure, never into a delivery. A list message has no status to read.
