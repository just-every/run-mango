import { setTimeZone, useTimeZone, useZoneChoices } from '../lib/time-zone';

/** This person's own display choice. It never times a newsletter, so it says which zone does. */
export function TimeZonePicker({ newsletterZone }: { newsletterZone: string }) {
  const zone = useTimeZone();
  const choices = useZoneChoices(zone);
  return <div className="time-zone-picker"><label>Times shown in
    <select value={zone} onChange={event => setTimeZone(event.target.value)}>
      {choices.map(name => <option key={name} value={name}>{name.replaceAll('_', ' ')}</option>)}
    </select>
  </label><span>Only for you, in this browser. The newsletter time zone is {newsletterZone.replaceAll('_', ' ')}.</span></div>;
}
