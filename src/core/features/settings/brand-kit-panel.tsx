import {useState} from 'react';
import {useRouter} from '@tanstack/react-router';
import {requestJson} from '@/core/app/client/lib/api';
import {useResource} from '@/core/app/client/lib/use-resource';
import {Can} from '@/core/features/auth/ui/permissions';
import {brandKitSchema, emptyBrandKit, publicBrandUrl, storefrontUrl, type BrandKit, type BrandKitSettings} from './brand-kit';

const endpoint = '/api/settings/brand-kit';
const textFields = [
  ['logo','Logo URL'], ['primaryColor','Primary color'], ['secondaryColor','Secondary color'],
  ['headingFont','Heading font stack'], ['bodyFont','Body font stack'], ['linkColor','Link color'],
] as const;

export function BrandKitPanel() {
  return <Can permission="settings.manage"><BrandKitSettingsPanel/></Can>;
}

function BrandKitSettingsPanel() {
  const {data,error} = useResource<BrandKitSettings>(endpoint);
  return <section className="panel" aria-labelledby="brand-kit-title">
    <h2 id="brand-kit-title">Brand kit</h2>
    <p>Built-in email templates use these defaults when you start a campaign or a flow email.</p>
    {error ? <p role="alert">{error}</p> : data ? <BrandKitForm initial={data}/> : <p>Loading brand defaults…</p>}
  </section>;
}

function BrandKitForm({initial}: {initial: BrandKitSettings}) {
  const router = useRouter();
  const [kit,setKit] = useState(initial.kit ?? emptyBrandKit);
  const [version,setVersion] = useState(initial.version);
  const [busy,setBusy] = useState(false);
  const [status,setStatus] = useState('');
  const [error,setError] = useState('');

  function change<K extends keyof BrandKit>(key: K, value: BrandKit[K]) {
    setKit(current => ({...current,[key]:value}));
    setError('');
    setStatus('');
  }

  async function propose() {
    const website = storefrontUrl.safeParse(kit.website);
    if (!website.success) {
      setStatus('');
      setError(website.error.issues[0].message);
      return;
    }
    setBusy(true);
    setError('');
    setStatus('');
    try {
      const result = await requestJson<{proposal?: Partial<BrandKit>;error?: string}>(endpoint + '/proposal', {
        method:'POST', body:JSON.stringify({website:website.data}),
      });
      if (result.status !== 200 || !result.data.proposal) {
        setError(result.data.error === 'no_storefront_branding'
          ? 'No logo, colors or email fonts were found in this page. Enter your defaults below.'
          : 'Could not read the storefront. Use the direct address of a public HTTPS page, or enter your defaults below.');
        return;
      }
      setKit(current => ({...current,...result.data.proposal}));
      setStatus('Review the suggested fields, edit them as needed, and save to apply them.');
    } catch {
      setError('Could not read the storefront. Try again or enter your defaults below.');
    } finally { setBusy(false); }
  }

  async function save() {
    const parsed = brandKitSchema.safeParse(kit.logo.trim() ? kit : {
      ...kit, logo:'', logoWidth:emptyBrandKit.logoWidth, logoHeight:emptyBrandKit.logoHeight,
    });
    setStatus('');
    setError('');
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const label = textFields.find(([key]) => key === issue.path[0])?.[1] ?? ({
        website:'Storefront page URL', logoWidth:'Logo width', logoHeight:'Logo height', footer:'Brand footer', socialLinks:'Social links',
      } as Record<string,string>)[String(issue.path[0])] ?? 'Brand kit';
      setError(`${label}. ${issue.message}`);
      return;
    }
    setBusy(true);
    try {
      const result = await requestJson<BrandKitSettings>(endpoint, {
        method:'PUT', body:JSON.stringify({kit:parsed.data,version}),
      });
      if (result.status !== 200 || !result.data.kit) {
        setError(result.status === 409 ? 'Someone changed these defaults. Reload Settings to see the latest kit before saving.' : 'Brand kit could not be saved.');
        return;
      }
      setKit(result.data.kit);
      setVersion(result.data.version);
      setStatus('Brand kit saved.');
      void router.invalidate().catch(() => undefined);
    } catch {
      setError('Brand kit could not be saved.');
    } finally { setBusy(false); }
  }

  const logo = publicBrandUrl(kit.logo);
  return <form className="signup-settings-form" onSubmit={event => {event.preventDefault(); void save();}}>
    <label>Storefront page URL<input type="url" value={kit.website} maxLength={2048} disabled={busy} onChange={event => change('website',event.target.value)}/></label>
    <p>Mango reads the page once to find a logo, colors and email fonts. Review the suggestions before saving.</p>
    <button type="button" className="secondary-action" disabled={busy || !kit.website.trim()} onClick={() => void propose()}>Suggest from storefront</button>
    {textFields.map(([key,label])=><label key={key}>{label}<input
      type={key === 'logo' ? 'url' : 'text'} value={kit[key]} disabled={busy}
      maxLength={key === 'logo' ? 2048 : key.endsWith('Color') ? 7 : 120}
      onChange={event => change(key,event.target.value)}/></label>)}
    {logo && <>
      <a href={logo.href} target="_blank" rel="noreferrer">Open logo in a new tab</a>
      {([['logoWidth','Logo width (px)'],['logoHeight','Logo height (px)']] as const).map(([key,label])=><label key={key}>{label}
        <input type="number" min={2} max={320} required value={Number.isNaN(kit[key]) ? '' : kit[key]} disabled={busy}
          onChange={event => change(key,event.target.valueAsNumber)}/>
      </label>)}
    </>}
    <p>Use hex colors and end font stacks with serif, sans-serif or monospace.</p>
    <label>Website button style<select value={kit.buttonStyle} disabled={busy}
      onChange={event => change('buttonStyle',event.target.value === 'square' ? 'square' : 'rounded')}>
      <option value="rounded">Rounded</option><option value="square">Square</option>
    </select></label>
    <label>Brand footer<textarea value={kit.footer} maxLength={500} disabled={busy} onChange={event => change('footer',event.target.value)}/></label>
    <h3>Social links</h3>
    {kit.socialLinks.map((link,index)=><div className="signup-settings-form" key={index}>
      <label>Social link {index+1} label<input required value={link.label} maxLength={40} disabled={busy} onChange={event =>
        change('socialLinks',kit.socialLinks.map((item,i) => i === index ? {...item,label:event.target.value} : item))}/></label>
      <label>Social link {index+1} URL<input type="url" required value={link.url} maxLength={2048} disabled={busy} onChange={event =>
        change('socialLinks',kit.socialLinks.map((item,i) => i === index ? {...item,url:event.target.value} : item))}/></label>
      <button type="button" className="secondary-action" disabled={busy} onClick={() => change('socialLinks',kit.socialLinks.filter((_,i) => i !== index))}>Remove social link {index+1}</button>
    </div>)}
    <button type="button" className="secondary-action" disabled={busy || kit.socialLinks.length >= 5}
      onClick={() => change('socialLinks',[...kit.socialLinks,{label:'',url:''}])}>Add social link</button>
    <button type="submit" className="secondary-action" disabled={busy}>Save brand kit</button>
    {error && <p role="alert">{error}</p>}
    {status && <p role="status">{status}</p>}
  </form>;
}
