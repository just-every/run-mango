import { useDateFormatter } from '@/core/app/client/lib/use-date-formatter';
import type { SubjectTest, SubjectTestResult } from '../subject-test';

const defaultReasons = {
  'below-threshold': 'No subject reached the approved click rate.',
  'missing-handoffs': 'At least one subject had no confirmed handoffs during the test.',
  tied: 'The leading subjects had the same click rate.',
};

export function SubjectTestSummary({test, endsAt, result, closed = false, showOutcome = true}: {
  test: SubjectTest;
  endsAt?: string | null;
  result?: SubjectTestResult;
  closed?: boolean;
  showOutcome?: boolean;
}) {
  const formatDate = useDateFormatter();
  return <section className="panel subject-test-summary" aria-label="Subject-line test">
    <h2>Subject-line test</h2>
    <p>{test.audiencePercent}% of the eligible audience tests these subjects for {test.durationMinutes} minutes. The rest are scheduled to receive the unique leader if it reaches {test.minimumClickPercent}% click rate, or the default if it falls short or ties.</p>
    <p>Click rate counts recipients with a recorded human click out of accepted test emails. The selection uses observed rates and does not measure statistical confidence.</p>
    {endsAt && <p>Test cutoff <time dateTime={endsAt}>{formatDate(endsAt)}</time></p>}
    <ol>
      {test.subjects.map((subject, variant) => {
        const counts = result?.counts.find(row => row.variant === variant);
        return <li key={variant}>{subject}{variant === test.defaultVariant && ' (default)'}
          {counts && <span> · {counts.clicked} of {counts.accepted} accepted recipients clicked</span>}
        </li>;
      })}
    </ol>
    {showOutcome && (result
      ? <p><strong>{result.reason === 'winner' ? 'Selected by observed click rate' : 'Default selected'}</strong> · {test.subjects[result.variant]}.
        {result.reason !== 'winner' && ` ${defaultReasons[result.reason]}`}
      </p>
      : endsAt && <p>{closed ? 'The campaign closed before a subject was selected.' : 'The remainder waits for the recorded result.'}</p>)}
  </section>;
}
