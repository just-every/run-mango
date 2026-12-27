import {useState} from 'react';
import {useResource} from '@/core/app/client/lib/use-resource';
import {requestJson} from '@/core/app/client/lib/api';
import {parseAnalyticsPolicy,type AnalyticsPolicy} from './analytics-policy';

export function AnalyticsSettingsPanel(){
  const {data,error,reload}=useResource<AnalyticsPolicy>('/api/settings/analytics');
  return <section className="panel" aria-labelledby="analytics-settings-title"><h2 id="analytics-settings-title">Web analytics tagging</h2>
    <p>Defaults are frozen into new campaign drafts. Author-provided UTM values win. Contact details and managed links are never tagged.</p>
    {error?<p role="alert">{error}</p>:data?<AnalyticsForm initial={data} saved={reload}/>:<p>Loading analytics defaults…</p>}
    {data?<CampaignAnalyticsSettings defaults={data}/>:null}
  </section>;
}
function AnalyticsForm({initial,saved}:{initial:AnalyticsPolicy;saved:()=>Promise<unknown>}){
  const [policy,setPolicy]=useState(initial),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const fields=[['source','UTM source'],['emailMedium','Email UTM medium'],['smsMedium','SMS UTM medium'],['campaign','UTM campaign (blank uses campaign name slug)'],['content','UTM content (blank uses message id)']] as const;
  return <form className="signup-settings-form" onSubmit={async e=>{e.preventDefault();setBusy(true);setNotice('');try{const result=await requestJson('/api/settings/analytics',{method:'PUT',body:JSON.stringify(policy)});if(result.status>=400){setNotice('Analytics defaults could not be saved. Use static text without contact data.');return;}await saved();setNotice('Analytics defaults saved for new campaigns.');}catch{setNotice('Analytics defaults could not be saved.');}finally{setBusy(false);}}}>
    <label><input type="checkbox" checked={policy.enabled} onChange={e=>setPolicy({...policy,enabled:e.target.checked})}/> Enable tagging for new campaigns</label>
    {fields.map(([key,label])=><label key={key}>{label}<input value={policy[key]} maxLength={64} required={['source','emailMedium','smsMedium'].includes(key)} onChange={e=>setPolicy({...policy,[key]:e.target.value})}/></label>)}
    <p>Only HTTP and HTTPS destinations are tagged. Leave campaign and content empty to derive them from the campaign and message. Flow tagging remains unavailable.</p>
    <button type="submit" className="secondary-action" disabled={busy}>Save analytics defaults</button>
    {notice?<p role="status">{notice}</p>:null}
  </form>;
}

type TaggingDraft = {id: string; name: string; savedAt: number; utmPolicyJson: string | null};
type TaggingReply = {revision?: {id: string}; savedAt?: number; error?: string};

function CampaignAnalyticsSettings({defaults}: {defaults: AnalyticsPolicy}) {
  const {data, error, loading, reload} = useResource<{campaigns: TaggingDraft[]}>('/api/settings/analytics/campaigns');
  const [id, setId] = useState('');
  const [choice, setChoice] = useState<{draft: TaggingDraft; enabled: boolean}>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{saved?: boolean; text: string}>();
  const drafts = data?.campaigns ?? [];
  const draft = id ? drafts.find(row => row.id === id) : drafts[0];
  const policy = draft?.utmPolicyJson ? parseAnalyticsPolicy(JSON.parse(draft.utmPolicyJson)) : undefined;
  const tagged = policy?.enabled ?? false;
  // Never carry a pending toggle onto another draft or a refreshed save time.
  const enabled = choice && choice.draft === draft ? choice.enabled : tagged;
  const stamped = draft && Number.isSafeInteger(draft.savedAt) && draft.savedAt >= 0;

  const save = async () => {
    if (busy || !draft || !stamped || enabled === tagged) return;
    setBusy(true);
    setNotice(undefined);
    const utmPolicyJson = JSON.stringify({...(policy ?? defaults), enabled});
    try {
      const reply = await requestJson<TaggingReply>(`/api/campaign-revisions/${draft.id}`, {
        method: 'PATCH', body: JSON.stringify({savedAt: draft.savedAt, utmPolicyJson}),
        signal: AbortSignal.timeout(60_000),
      }).catch(() => undefined);
      // Read the same revision, even if another draft has moved to the top.
      // A late or missing answer must never retry the change on a newer copy.
      const current = (await reload())?.campaigns?.find(row => row.id === draft.id);
      setChoice(undefined);
      if (reply?.status === 409 && reply.data?.error === 'separate_plain_text') {
        setNotice({text: 'Tagging was not saved. Open this draft in Campaigns and compare its separate plain text first.'});
      } else if (reply?.status === 409 || reply?.status === 404) {
        setNotice({text: 'This draft changed. Tagging was not saved. Check the latest draft and choose again.'});
      } else if (reply?.status === 200 && reply.data?.revision?.id === draft.id && current
        && reply.data.savedAt === current.savedAt && current.savedAt > draft.savedAt && current.utmPolicyJson === utmPolicyJson) {
        setNotice({saved: true, text: 'Campaign tagging saved. Review this draft before sending.'});
      } else if (reply?.status === 400 || reply?.status === 403) {
        setNotice({text: 'Campaign tagging could not be saved.'});
      } else {
        setNotice({text: 'Could not confirm campaign tagging. Check the saved choice before trying again.'});
      }
    } finally {
      setBusy(false);
    }
  };

  return <form className="signup-settings-form" aria-busy={busy} onSubmit={event => {event.preventDefault(); void save();}}>
    <h3>Campaign tagging</h3>
    <p>Change link tagging for one draft. This keeps its saved wording and leaves the defaults alone.</p>
    {error || (!loading && !data?.campaigns) ? <p role="alert">Could not load campaign drafts. Reload Settings to check them.</p>
      : !drafts.length ? <p>{loading ? 'Loading campaign drafts…' : 'No campaign drafts.'}</p> : <>
        <label>Campaign draft
          <select aria-label="Campaign draft" aria-describedby={draft ? 'tagging-revision' : undefined}
            disabled={busy} value={draft?.id ?? ''} onChange={event => {
              setId(event.target.value);
              setChoice(undefined);
              setNotice(undefined);
            }}>
            {!draft ? <option disabled value="">Choose another draft</option> : null}
            {drafts.map(row => <option key={row.id} value={row.id}>{row.name || 'Untitled campaign'} · …{row.id.slice(-6)}</option>)}
          </select>
        </label>
        {draft ? <p id="tagging-revision" className="draft-revision">Revision ID <bdi>{draft.id}</bdi></p> : null}
        {draft && !stamped ? <p role="alert">Reload Settings to get the latest draft before changing tagging.</p> : null}
        <label><input type="checkbox" checked={enabled} disabled={busy || !stamped} onChange={event => {
          if (!draft) return;
          setId(draft.id);
          setChoice({draft, enabled: event.target.checked});
          setNotice(undefined);
        }}/> Tag this campaign's links</label>
        <button type="submit" className="secondary-action" disabled={busy || !stamped || enabled === tagged}>Save campaign tagging</button>
      </>}
    {notice ? <p role={notice.saved ? 'status' : 'alert'}>{notice.text}</p> : null}
  </form>;
}
