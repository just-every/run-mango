import { SegmentPicker } from './segment-picker';
import { ValidationForm } from '@/core/app/client/ui/validation-form';
import type { FieldErrors } from '@/core/app/client/ui/field-errors';
import { authoredBody, authoredLinks } from '../authoring-content';
import { authoredEditorHtml, authoredHtmlTemplate } from './editor-html';
import { AudienceRuleEditor, type NewsletterAudience } from './audience-rule-editor';
import type { DraftComposition, DraftLink, DraftScalarField, DraftStep } from './draft-composition';

import { CompositionContentFields } from './composition-content-fields';
import { CompositionLinkFields } from './composition-link-fields';
import { SubjectTestFields } from './subject-test-fields';
import { CompositionStepFields } from './composition-step-fields';

export function CampaignCompositionEditor({
  campaignId,
  draft,
  savedEmailBody,
  hasSponsorship,
  mediaOrigin,
  busy,
  rechecking,
  newsletter,
  checkBeforeSaving,
  onChange,
  onSave,
  serverErrors,
  validationRequest,
}: {
  campaignId: string;
  draft: DraftComposition;
  /** The saved revision's body, so the design import summary can say whether the import is saved. */
  savedEmailBody: string;
  hasSponsorship?: boolean;
  /** The deployment's own origin, where its campaign images are served (CAMP-012). */
  mediaOrigin: string;
  busy: boolean;
  rechecking: boolean;
  newsletter?: NewsletterAudience;
  checkBeforeSaving: boolean;
  onChange: (draft: DraftComposition) => void;
  onSave: () => void;
  serverErrors?: FieldErrors;
  validationRequest?: number;
}) {
  const setField = (field: DraftScalarField, value: string, imported = false) => {
    if(field!=='emailBody') {onChange({...draft,[field]:value});return;}
    const previous=new Set(authoredLinks(draft.emailBody).map(link=>link.destinationUrl));
    const current=authoredLinks(value),destinations=new Set(current.map(link=>link.destinationUrl));
    const pending=draft.links.filter(link=>!previous.has(link.destinationUrl)&&!destinations.has(link.destinationUrl));
    // The editor omits the managed footer. Undoing the last body edit should
    // restore the actual saved value, including that footer.
    const emailBody = value === authoredBody(savedEmailBody) ? savedEmailBody : value;
    onChange({...draft,...(imported?{designTemplateKey:crypto.randomUUID()}:{}),emailBody,links:[...current,...pending]});
  };
  const setLink = (index: number, field: keyof DraftLink, value: string) => {
    const links = draft.links.map((link, itemIndex) =>
      itemIndex === index ? { ...link, [field]: value } : link,
    );
    const template=authoredHtmlTemplate(draft.emailBody);
    for (const anchor of template.content.querySelectorAll('a')) if (anchor.getAttribute('href')===draft.links[index].destinationUrl) {
      if (field==='destinationUrl') anchor.setAttribute('href',value); else anchor.textContent=value;
    }
    onChange({ ...draft, emailBody:authoredEditorHtml(template), links });
  };


  return (
    <ValidationForm
      id="campaign-composer"
      tabIndex={-1}
      serverErrors={serverErrors}
      validationRequest={validationRequest}
      aria-busy={busy}
      className="panel editor-panel"
      aria-labelledby="editor-title"
      onValidSubmit={onSave}
    >
      <div className="editor-panel__head">
        <h2 id="editor-title">Edit draft</h2>
        <p className="muted-copy">Preview updates when you save.</p>
      </div>
      <fieldset className="draft-fields" disabled={busy}>
      <CompositionContentFields campaignId={campaignId} busy={busy} draft={draft} savedEmailBody={savedEmailBody} mediaOrigin={mediaOrigin} setField={setField} />
      <label><input type="checkbox" checked={draft.trackingEnabled} disabled={hasSponsorship && draft.trackingEnabled}
        onChange={event=>onChange({...draft,trackingEnabled:event.target.checked})}/> Track link clicks</label>
      {hasSponsorship ? <p className="muted-copy">This issue’s sponsor report requires click tracking and an email step.</p> : null}
      <SubjectTestFields test={draft.subjectTest} subject={draft.emailSubject} onChange={subjectTest => onChange({...draft, subjectTest})} />
      <SegmentPicker draft={draft} onChange={onChange} />
      <AudienceRuleEditor draft={draft} onChange={onChange} campaignId={campaignId} rechecking={rechecking} newsletter={newsletter} />
      <CompositionLinkFields links={draft.links} setLink={setLink} busy={busy} addLink={() => onChange({...draft, links: [...draft.links, {label: '', destinationUrl: ''}]})} removeLink={index => {const template=authoredHtmlTemplate(draft.emailBody);for(const anchor of template.content.querySelectorAll('a')) if(anchor.getAttribute('href')===draft.links[index].destinationUrl) anchor.replaceWith(document.createTextNode(anchor.textContent??''));onChange({...draft,emailBody:authoredEditorHtml(template), links: draft.links.filter((_link, itemIndex) => itemIndex !== index)});}} />
      <CompositionStepFields steps={draft.steps} setSteps={steps=>onChange({...draft,steps})} />
      </fieldset>
      <div className="editor-panel__actions">
        <button className="secondary-action" type="submit" disabled={busy || checkBeforeSaving}>
          Save full draft
        </button>
      </div>
    </ValidationForm>
  );
}
