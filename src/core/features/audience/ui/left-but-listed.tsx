import { useState } from 'react';
import { Link } from '@tanstack/react-router';

import { useDateFormatter } from '@/core/app/client/lib/use-date-formatter';
import type { Listed, ListedGroup } from '../listed-elsewhere';

export type LeftPerson = Listed & { id?: string; email: string };
export type SignupPage = { signup_url: string; ask_owner?: string };
const shown = 10;
const number = (value: number) => value.toLocaleString('en-US');

const groups: Array<{ group: ListedGroup; title: string; meaning: string }> = [
  { group: 'signed_up_again', title: 'Signed up again in the old tool', meaning: 'The files show that they left and were subscribed there again later. The old tool told them that they are on the list, but they get no letters from Mango. Only they can join again: send them your sign-up page yourself and ask them to confirm.' },
  { group: 'still_listed', title: 'Left, and still subscribed in the old tool', meaning: 'The files do not show that they signed up there again after they left, and cannot rule it out. Unsubscribe them there, unless you know that they came back.' },
  { group: 'leave_alone', title: 'Do not ask these people', meaning: 'They complained, asked never to be written to again, were blocked or deleted, or mail to them failed. Take them off in the old tool too.' },
];

/** People Mango keeps off whom the old tool calls subscribed: in a preview, and after the import until it is settled. */
export function LeftButListed({ id, title, people, more, signup }: { id: string; title: string; people: LeftPerson[]; more?: boolean; signup?: SignupPage }) {
  if (!people.length) return null;
  return <section className="panel audience-import-panel audience-import-left" aria-labelledby={id}>
    <h2 id={id}>{title}</h2>
    <p className="muted-copy">Every opt-out stays. Mango writes to none of them and never puts them back by itself.</p>
    {groups.map(item => <Group key={item.group} {...item} people={people.filter(person => person.group === item.group)} signup={signup} />)}
    {more ? <p className="quiet-caption">These are the newest of them. More follow once these are settled.</p> : null}
  </section>;
}

function Group({ group, title, meaning, people, signup }: (typeof groups)[number] & { people: LeftPerson[]; signup?: SignupPage }) {
  const [all, setAll] = useState(false), date = useDateFormatter();
  if (!people.length) return null;
  const why = ({ before, signedUp, left, file, at }: LeftPerson) => signedUp ? `Left by ${date(left)}. Signed up there ${date(signedUp)}, says ${file}.`
    : before ? `Unsubscribed in ${before.file}, read ${date(before.at)}. Subscribed in ${file}, read ${date(at)}.`
      : `Left by ${date(left)}. Subscribed in ${file}, read ${date(at)}.`;
  return <section aria-label={title}>
    <h3>{title} <span>({number(people.length)})</span></h3>
    <p>{meaning}</p>
    {group === 'signed_up_again' && signup ? <p>{signup.ask_owner ?? <>Your sign-up page: <a className="text-link" href={signup.signup_url}>{signup.signup_url}</a></>}</p> : null}
    <ul>{(all ? people : people.slice(0, shown)).map(person => <li key={person.id ?? person.email}>{person.id ? <Link className="text-link" to="/app/audience/$id" params={{ id: person.id }}>{person.email}</Link> : <strong>{person.email}</strong>}<small>{why(person)}</small></li>)}</ul>
    {people.length > shown && !all ? <button className="secondary-action" type="button" onClick={() => setAll(true)}>Show all {number(people.length)}</button> : null}
  </section>;
}
