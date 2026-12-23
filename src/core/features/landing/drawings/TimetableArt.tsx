import { copy } from '../copy';
import { Icon } from '../icons/Icon';
import { Paper } from '../../site/paper/Paper';
import { Art } from '../../site/drawings/Art';
import { Envelope } from '../../site/drawings/Envelope';
import { sample } from './sample';

const { title, zone, step, facts, actions } = sample.schedule;

/** A campaign's schedule: one step at a time in the newsletter's zone, its queued letters and the pause and cancel buttons, the stamped letter it will send tucked behind. */
export function TimetableArt() {
  return (
    <Art label={copy.schedule.art} className="band-art timetable-art">
      <Envelope className="t-envelope" seed={63} cancelled={false} lines={false} />
      <Paper w={300} h={218} seed={61} className="t-card">
        <span className="t-title">{title}</span>
        <span className="t-zone"><Icon name="clock" className="t-zone-icon" />{zone}</span>
        <span className="t-step">
          <b className="t-when">{step.when}</b>
          <span className="t-state">{step.state}</span>
        </span>
        {facts.map(([label, value]) => <span key={label} className="t-fact">{label}<b>{value}</b></span>)}
        <span className="t-actions">{actions.map((action) => <span key={action}>{action}</span>)}</span>
      </Paper>
    </Art>
  );
}
