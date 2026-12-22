/** The owner's one time zone for the newsletter, as pages and services read it. */
export type NewsletterZone = {
  timeZone: string;
  /** False while the installation still uses the starting value in src/ext/config.ts. */
  chosen: boolean;
  /** Zones this setting held before. */
  former: string[];
};

/** What a change leaves exactly as it was. */
export type ZoneKept = { scheduledLetters: number; timedDrafts: number; recurringSchedules: number };
export type ZoneChange = NewsletterZone & { previous: string; kept: ZoneKept };

/** A step with no time yet follows the newsletter. A zone someone picked for that step alone stays. */
export function untimedZone(zone: NewsletterZone, saved?: string) {
  return !saved || zone.former.includes(saved) ? zone.timeZone : saved;
}

const count = (value: number, one: string, many: string) => value === 1 ? `1 ${one}` : `${value} ${many}`;

/** The answer to a change, in the same words on the page and through an agent. */
export function zoneChangeWords({ timeZone, previous, kept }: ZoneChange) {
  const letters = kept.scheduledLetters;
  return [
    timeZone === previous ? `The newsletter time zone is ${timeZone}.` : `The newsletter time zone is now ${timeZone}. It was ${previous}.`,
    letters ? `${count(letters, 'scheduled or approved letter keeps', 'scheduled or approved letters keep')} the exact moment ${letters === 1 ? 'it was' : 'they were'} approved for.`
      : 'No letter is scheduled or approved, so no send moved.',
    kept.timedDrafts ? `${count(kept.timedDrafts, 'draft with a proposed time keeps', 'drafts with a proposed time keep')} that moment and time zone until someone changes it on the review page.` : '',
    kept.recurringSchedules ? `${count(kept.recurringSchedules, 'recurring schedule keeps its', 'recurring schedules keep their')} own time zone, including for drafts not made yet, until someone updates the recurrence.` : '',
    `Drafts without a time, and everything timed from now on, use ${timeZone}.`,
  ].filter(Boolean).join(' ');
}
