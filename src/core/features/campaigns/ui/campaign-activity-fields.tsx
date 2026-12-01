import { Field } from '@/core/app/client/ui/validation-form';
import { useResource } from '@/core/app/client/lib/use-resource';
import type { ActivityCampaign, ActivityLink } from '@/core/features/audience/campaign-activity-facts';
import { campaignActivities, maxRecentCampaigns, recentCampaignActivities } from '@/core/features/lifecycle/rules';
import { campaignActivityLabels } from '../audience-rule-labels';
import type { Predicate } from './audience-predicate-fields';

type Props = { predicate: Predicate; onChange: (predicate: Predicate) => void; label: string };
const path = '/api/audience/campaign-activity';

function NamedCampaign({ predicate, onChange, label }: Props) {
  const {data, error, loading} = useResource<{campaigns: ActivityCampaign[]}>(path);
  const id = String(predicate.value);
  const selected = data?.campaigns.some(campaign => campaign.id === id);
  const empty = data?.campaigns.length === 0;
  return <>
    <label>{label} campaign
      <Field name={`${label}.campaign`} label={`${label} campaign`} required
        validate={() => id && selected === false ? 'Choose an available sent campaign.' : undefined}>
        <select value={id} onChange={event => {
          const campaign = data?.campaigns.find(item => item.id === event.target.value);
          onChange({...predicate, value: event.target.value, campaignName: campaign?.name.slice(0, 250), linkId: undefined, linkLabel: undefined});
        }}>
          <option value="">{loading ? 'Loading campaigns…' : empty ? 'No sent campaigns yet' : 'Choose a sent campaign'}</option>
          {id && !selected && <option value={id}>{predicate.campaignName || id}</option>}
          {data?.campaigns.map(campaign => <option key={campaign.id} value={campaign.id}>
            {campaign.name} · {new Date(campaign.sentAt).toISOString().slice(0, 10)} UTC
          </option>)}
        </select>
      </Field>
    </label>
    {error && <p role="alert">Sent campaigns could not be loaded.</p>}
    {predicate.activity === 'clicked-link' && id && <CampaignLink predicate={predicate} label={label} onChange={onChange}/>}
  </>;
}

function CampaignLink({ predicate, onChange, label }: Props) {
  const {data, error, loading} = useResource<{links: ActivityLink[]}>(`${path}/${encodeURIComponent(String(predicate.value))}/links`);
  const selected = data?.links.some(link => link.id === predicate.linkId);
  return <>
    <label>{label} link
      <Field name={`${label}.link`} label={`${label} link`} required
        validate={() => predicate.linkId && selected === false ? 'Choose an available link from this campaign.' : undefined}>
        <select value={predicate.linkId ?? ''} onChange={event => {
          const link = data?.links.find(item => item.id === event.target.value);
          onChange({...predicate, linkId: link?.id, linkLabel: link && `${link.sequence}. ${link.label.slice(0, 450)} (revision ${link.revision})`});
        }}>
          <option value="">{loading ? 'Loading links…' : data?.links.length === 0 ? 'No links available' : 'Choose a link'}</option>
          {predicate.linkId && !selected && <option value={predicate.linkId}>{predicate.linkLabel || predicate.linkId}</option>}
          {data?.links.map(link => <option key={link.id} value={link.id}>{link.sequence}. {link.label} (revision {link.revision})</option>)}
        </select>
      </Field>
    </label>
    {error && <p role="alert">Campaign links could not be loaded.</p>}
  </>;
}

export function CampaignActivityFields({ predicate, onChange, label }: Props) {
  const recent = predicate.field === 'recentActivity';
  return <>
    <label>{label} activity
      <select aria-label={`${label} activity`} value={predicate.activity} onChange={event => onChange({
        ...predicate, activity: event.target.value as Predicate['activity'], linkId: undefined, linkLabel: undefined,
      })}>
        {(recent ? recentCampaignActivities : campaignActivities).map(activity =>
          <option key={activity} value={activity}>{campaignActivityLabels[activity]}</option>)}
      </select>
    </label>
    {recent ? <>
      <label>{label} match campaigns
        <select aria-label={`${label} match campaigns`} value={predicate.campaignMatch} onChange={event => onChange({...predicate, campaignMatch: event.target.value as 'any' | 'all'})}>
          <option value="all">All of the latest campaigns</option>
          <option value="any">Any of the latest campaigns</option>
        </select>
      </label>
      <label>{label} number of campaigns
        <Field name={`${label}.campaignCount`} label={`${label} number of campaigns`} required
          validate={() => !Number.isInteger(Number(predicate.value)) || Number(predicate.value) < 1 || Number(predicate.value) > maxRecentCampaigns
            ? `Enter a whole number from 1 to ${maxRecentCampaigns}.` : undefined}>
          <input type="number" min={1} max={maxRecentCampaigns} value={String(predicate.value)}
            onChange={event => onChange({...predicate, value: event.target.value === '' ? '' : event.target.valueAsNumber})}/>
        </Field>
      </label>
      {predicate.campaignMatch === 'all' && <p className="muted-copy">Requires a match for each campaign and at least this many sent campaigns.</p>}
    </> : <NamedCampaign predicate={predicate} label={label} onChange={onChange}/>}
    {predicate.activity === 'did-not-click' && <p className="muted-copy">Matches recipients with a recorded send and no recorded human click.</p>}
  </>;
}
