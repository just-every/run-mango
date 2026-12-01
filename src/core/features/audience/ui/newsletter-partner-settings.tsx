import { useState, type FormEvent } from 'react';
import { requestJson } from '@/core/app/client/lib/api';
import { useResource } from '@/core/app/client/lib/use-resource';
import { randomToken } from '@/core/platform/crypto';
import type { NewsletterPartner } from '../newsletter-partners';

const path = '/api/audience/signup/partners';
const emptyPartner: NewsletterPartner = {name: '', origin: '', offered: false, disconnected: false};

export function NewsletterPartnerSettings() {
  const {data, error, reload} = useResource<{partners: NewsletterPartner[]}>(path);
  const [partner, setPartner] = useState(emptyPartner);
  const [editing, setEditing] = useState(false);
  const [pairing, setPairing] = useState('');
  const [showPairing, setShowPairing] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');

  function reset(next = emptyPartner) {
    setPartner(next);
    setPairing('');
    setShowPairing(false);
    setConfirmDisconnect(false);
    setEditing(Boolean(next.origin));
    setNotice('');
    setFailure('');
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setFailure('');
    setNotice('');
    try {
      const response = await requestJson(path, {
        method: 'PUT',
        body: JSON.stringify({name:partner.name,origin:partner.origin,offered:partner.offered,...(pairing ? {pairing} : {})}),
      });
      if (response.status !== 200) {
        setFailure('Unable to save this partner. Use a public HTTPS origin and a unique pairing code. Each installation supports up to ten connected partners.');
        return;
      }
      reset();
      setNotice('Partner saved.');
      await reload();
    } catch {
      setFailure('Unable to reach the server. Check the saved partners before trying again.');
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    setFailure('');
    try {
      const response = await requestJson(`${path}?${new URLSearchParams({origin:partner.origin})}`, {method:'DELETE'});
      if (response.status !== 204) {
        setFailure('Unable to disconnect this partner. Reload the saved partners and try again.');
        return;
      }
      reset();
      setNotice('Partner disconnected.');
      await reload();
    } catch {
      setFailure('Unable to reach the server. Check the saved partners before trying again.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="signup-settings-form" aria-labelledby="newsletter-partners-title">
    <h3 id="newsletter-partners-title">Partner newsletters</h3>
    <p className="muted-copy">Add each other’s newsletter origin in both Mango installations and save the same pairing code in each. Turn on the signup link only where you want to recommend the other newsletter.</p>
    {error && <p role="alert">{error}</p>}
    {!!data?.partners.length && <ul>
      {data.partners.map(item => <li key={item.origin}>
        <button type="button" className="text-action" disabled={busy} onClick={() => reset(item)}>Edit {item.name}</button>
        {' · '}{item.origin}{' · '}{item.disconnected ? 'Disconnected' : item.offered ? 'Signup link on' : 'Signup link off'}
      </li>)}
    </ul>}
    {data && <form aria-label="Partner newsletter settings" onSubmit={event => void save(event)}>
      <div className="signup-settings-form__row">
        <label>Newsletter name <input required maxLength={100} value={partner.name} onChange={event => setPartner({...partner,name:event.target.value})} disabled={busy}/></label>
        <label>Newsletter origin <input type="url" required maxLength={300} placeholder="https://newsletter.example.com" value={partner.origin} onChange={event => setPartner({...partner,origin:event.target.value})} readOnly={editing} disabled={busy}/></label>
      </div>
      <div className="signup-settings-form__row">
        <label>{editing && !partner.disconnected ? 'Replace pairing code (optional)' : 'Pairing code'} <input type={showPairing ? 'text' : 'password'} autoComplete="off" required={!editing || partner.disconnected} minLength={43} maxLength={43} value={pairing} onChange={event => setPairing(event.target.value)} disabled={busy}/></label>
        <button type="button" className="secondary-action" disabled={busy} onClick={() => {setPairing(randomToken());setShowPairing(true);}}>Generate pairing code</button>
        <button type="button" className="secondary-action" disabled={busy || !pairing} onClick={() => setShowPairing(!showPairing)}>{showPairing ? 'Hide code' : 'Show code'}</button>
      </div>
      <p className="muted-copy">Generate a new code for each partner and share it privately before saving. Saved codes are hidden. Replacing a code requires saving the new code in both installations.</p>
      <label><input type="checkbox" checked={partner.offered} onChange={event => setPartner({...partner,offered:event.target.checked})} disabled={busy}/> Offer this link after email signup</label>
      <div className="audience-signup-actions">
        <button type="submit" className="secondary-action" disabled={busy}>Save partner</button>
        {editing && <button type="button" className="text-action" disabled={busy} onClick={() => reset()}>Cancel edit</button>}
        {editing && !partner.disconnected && !confirmDisconnect && <button type="button" className="text-action" disabled={busy} onClick={() => setConfirmDisconnect(true)}>Disconnect partner</button>}
      </div>
      {confirmDisconnect && <div>
        <p>Disconnecting stops this link, new referral attribution and report sharing. Confirmed gains here stay in Insights.</p>
        <button type="button" className="secondary-action" disabled={busy} onClick={() => void disconnect()}>Confirm disconnection</button>
        <button type="button" className="text-action" disabled={busy} onClick={() => setConfirmDisconnect(false)}>Keep connection</button>
      </div>}
    </form>}
    {notice && <p role="status">{notice}</p>}
    {failure && <p role="alert">{failure}</p>}
  </section>;
}
