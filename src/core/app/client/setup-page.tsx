import { useState } from 'react';
import { productConfig } from '@/ext/config';
import { MangoMark } from '@/core/features/site/brand/MangoMark';
import { Art } from '@/core/features/site/drawings/Art';
import { Envelope } from '@/core/features/site/drawings/Envelope';
import { SettingsSenderForm } from '@/core/features/store/ui/settings-sender-form';
import { NewsletterZoneSelect, saveNewsletterZone } from '@/core/features/settings/newsletter-zone-fields';
import type { NewsletterZone } from '@/core/features/settings/newsletter-zone';
import type { SenderProfile } from '@/core/features/settings/sender-validation';
import { browserZone, useHydrated } from './lib/time-zone';

/**
 * First-run setup in the landing's own manner: the lockup, a serif title and the sender form on the cream ground, beside
 * the letter that identity ends up on. The form is the Settings form; its saved callback opens the desk. Page styles:
 * styles/pages/setup.css. The owner's own address stands in for the sender and reply-to until they type another.
 */
export function SetupPage({ identity, ownerEmail, newsletterZone }: { identity: SenderProfile; ownerEmail: string; newsletterZone: NewsletterZone }) {
  const hydrated = useHydrated();
  const [picked, setPicked] = useState<string>();
  // The browser's zone is offered, not saved: it counts only once the owner submits this form.
  const zone = picked ?? (newsletterZone.chosen || !hydrated ? newsletterZone.timeZone : browserZone());
  const start = { ...identity, fromEmail: identity.fromEmail || ownerEmail, replyToEmail: identity.replyToEmail || ownerEmail };
  return (
    <div className="mango-app app-standalone setup-page">
      <header className="simple-page__header">
        <a href="/" aria-label={`Back to ${productConfig.productName}`}>
          <span className="app-brand"><MangoMark className="app-brand__mark" /><span className="app-brand__name" data-rer-name>{productConfig.productName}</span></span>
        </a>
      </header>
      <main className="setup-main">
        <section className="setup-copy" aria-labelledby="setup-title">
          <p className="eyebrow">Welcome to {productConfig.productName}</p>
          <h1 id="setup-title" className="standalone-title">Set up your sender identity</h1>
          <p className="setup-lede">Tell readers who you are. Save these details to open your newsletter desk; you can edit them later in Settings. No postal address yet? Leave it empty: you can write, preview and build your list now, and sending waits for it.</p>
          <SettingsSenderForm identity={start} before={() => saveNewsletterZone(zone)} saved={async () => {window.location.assign('/app');}}>
            <NewsletterZoneSelect value={zone} change={setPicked} />
            <p className="muted-copy">Send times you or your agent enter are read in this one zone. You can change it later in Settings.</p>
          </SettingsSenderForm>
          <p className="standalone-note">Saving your identity sends no email. Provider configuration and sender authentication are checked separately before sending.</p>
          <p className="standalone-note">Only here to let the agent on your computer in? You can do that first: <a href="/agents/keys">make its key</a>.</p>
        </section>
        <Art label="Two letters, stamped with the mango and postmarked approved" className="setup-art">
          <Envelope className="setup-envelope setup-envelope--sent" seed={61} postmark={{ rim: 'APPROVED' }} />
          <Envelope className="setup-envelope setup-envelope--next" seed={67} cancelled={false} />
        </Art>
      </main>
    </div>
  );
}
