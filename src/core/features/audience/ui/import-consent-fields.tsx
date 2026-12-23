import { useId } from 'react';
import { BodyText } from '@/core/features/site/BodyText';
import type { ImportConsent } from './audience-import-types';

/** What people saw when they opted in: asked once for the owner's own import and for one an agent prepared. */
export function ImportConsentFields({ consent, categories, disabled, held = false, onChange }: { consent: ImportConsent; categories: string[]; disabled: boolean; /** The owner attests for people whose consent the old tool holds. */ held?: boolean; onChange: (field: keyof ImportConsent, value: string) => void }) {
  const help = useId();
  return (
    <div className="audience-import-consent-grid">
      <label>
        <span>Brand or legal sender</span>
        <input value={consent.brandOrLegalSender} onChange={(event) => onChange('brandOrLegalSender', event.currentTarget.value)} autoComplete="organization" disabled={disabled} />
      </label>
      <label>
        <span>Message category</span>
        <select aria-label="Message category" value={consent.messageCategory} onChange={(event) => onChange('messageCategory', event.currentTarget.value)} disabled={disabled} aria-describedby={help}>
          <option value="">Choose the original consent category</option>
          {categories.map(category => <option key={category} value={category}>{category}</option>)}
        </select>
        <small id={help}>Choose the category people agreed to receive. It must exactly match the draft’s Consent message category. These categories come from this Mango’s drafts and consent records; newsletter is used by its signup form. To add a category, save it in a draft first.</small>
      </label>
      <label>
        <span>Disclosed frequency</span>
        <input value={consent.frequencyDisclosure} onChange={(event) => onChange('frequencyDisclosure', event.currentTarget.value)} disabled={disabled} />
      </label>
      <label>
        <span>Destination jurisdiction</span>
        <input value={consent.destinationJurisdiction} onChange={(event) => onChange('destinationJurisdiction', event.currentTarget.value)} autoComplete="country-name" disabled={disabled} aria-label="Destination jurisdiction" aria-describedby={`${help}-place`} />
        <small id={`${help}-place`}>The country or countries where the people who agreed live.</small>
      </label>
      <label>
        <span>Consent version</span>
        <input value={consent.consentVersion} onChange={(event) => onChange('consentVersion', event.currentTarget.value)} disabled={disabled} {...(held ? { 'aria-label': 'Consent version', 'aria-describedby': `${help}-version` } : {})} />
        {held ? <small id={`${help}-version`}>Your own name for that sign-up wording. Leave it empty if there is none.</small> : null}
      </label>
      <label className="audience-import-consent-grid__wide">
        <span>Original consent text</span>
        <textarea rows={3} value={consent.consentText} onChange={(event) => onChange('consentText', event.currentTarget.value)} disabled={disabled} />
        <small><BodyText text={`Enter the disclosure that was shown at the time of opt-in.${held ? ' If people saw different wordings, enter each one and where it was shown. If only the old tool holds the wording, leave this empty. The statement below then says so.' : ''}`} /></small>
      </label>
    </div>
  );
}
