import { useDateFormatter } from '@/core/app/client/lib/use-date-formatter';
import type { SubjectTest, SubjectTestResult } from '../subject-test';
import { subjectTestMethod, subjectTestSampleSize } from '../subject-test-statistics';

const defaultReasons = {
  'below-threshold': 'No subject reached the approved click rate.',
  'missing-handoffs': 'At least one subject had no confirmed handoffs during the test.',
  tied: 'The leading subjects had the same click rate.',
  unplanned: 'The approved test did not include a sample-size plan.',
  underpowered: 'At least one subject fell short of the planned number of accepted emails.',
  uncertain: 'At least one confidence interval for the leading subject includes zero.',
};

const number = new Intl.NumberFormat(undefined, {maximumFractionDigits: 3});

function percentagePoints(rate: number) {
  const points = rate * 100;
  if (points !== 0 && Math.abs(points) < 0.001) return points < 0 ? '−<0.001' : '+<0.001';
  return `${points > 0 ? '+' : ''}${number.format(points)}`;
}

export function SubjectTestSummary({test, endsAt, result, closed = false, showOutcome = true}: {
  test: SubjectTest;
  endsAt?: string | null;
  result?: SubjectTestResult;
  closed?: boolean;
  showOutcome?: boolean;
}) {
  const formatDate = useDateFormatter();
  const evidence = result?.evidence;
  const required = evidence?.requiredPerSubject ?? subjectTestSampleSize(test);
  return <section className="panel subject-test-summary" aria-label="Subject-line test">
    <h2>Subject-line test</h2>
    <p>{test.audiencePercent}% of the eligible audience tests these subjects for {test.durationMinutes} minutes. At the cutoff, the remainder receives the leading subject if it meets the sample size, reaches {test.minimumClickPercent}% click rate, and reliably beats every other subject. Otherwise the default sends.</p>
    <p>Click rate counts recipients with a recorded human click out of accepted test emails.</p>
    {required !== undefined && <>
      <p>{subjectTestMethod}.</p>
      <p>Minimum detectable effect {test.minimumDetectableEffect} percentage points at a {test.baselineClickPercent}% baseline. Plan requires {number.format(required)} accepted emails per subject, with estimated 80% power per comparison.</p>
    </>}
    {endsAt && <p>Test cutoff <time dateTime={endsAt}>{formatDate(endsAt)}</time></p>}
    <ol>
      {test.subjects.map((subject, variant) => {
        const counts = result?.counts.find(row => row.variant === variant);
        return <li key={variant}>{subject}{variant === test.defaultVariant && ' (default)'}
          {counts && <span> · {counts.clicked} of {counts.accepted} accepted recipients clicked
            {counts.accepted > 0 && ` (${number.format(100 * counts.clicked / counts.accepted)}%)`}</span>}
        </li>;
      })}
    </ol>
    {evidence && evidence.comparisons.length > 0 && <div>
      <h3>Observed click-rate differences</h3>
      <p>Subject {evidence.leader + 1} compared with each other subject that had accepted emails.</p>
      <ul aria-label="Click-rate differences and confidence intervals">
        {evidence.comparisons.map(comparison => <li key={comparison.variant}>
          Subject {comparison.variant + 1} · {percentagePoints(comparison.difference)} percentage points
          {' · 95% confidence interval '}{percentagePoints(comparison.lower)} to {percentagePoints(comparison.upper)} percentage points
        </li>)}
      </ul>
    </div>}
    {result && !evidence?.comparisons.length && <p>Confidence intervals are unavailable for this result.</p>}
    {showOutcome && (result
      ? <p><strong>{result.reason === 'winner'
        ? evidence ? 'Winner selected' : 'Selected by observed click rate'
        : 'No reliable difference'}</strong> · {result.reason !== 'winner' && 'Default selected with subject '}{test.subjects[result.variant]}.
        {result.reason !== 'winner' && ` ${defaultReasons[result.reason]}`}
      </p>
      : endsAt && <p>{closed ? 'The campaign closed before a subject was selected.' : 'The remainder waits for the recorded result.'}</p>)}
  </section>;
}
