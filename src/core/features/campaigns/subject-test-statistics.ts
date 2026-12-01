import type { SubjectTest, SubjectTestCount, SubjectTestResult } from './subject-test';

// Standard normal quantiles at 1 - 0.05 / (2 × number of possible pairs).
// Adjusting for all pairs covers comparisons chosen after seeing the results.
const criticalValues = [1.959964, 2.393980, 2.638257, 2.807034, 2.935199, 3.038074, 3.123735];
const powerQuantile = 0.841621; // Standard normal 80th percentile.

export const subjectTestMethod = 'Two-proportion comparison with simultaneous 95% confidence intervals (Newcombe with Bonferroni adjustment)';

export function subjectTestSampleSize(test: SubjectTest) {
  const {baselineClickPercent, minimumDetectableEffect} = test;
  const critical = criticalValues[test.subjects.length - 2];
  if (!critical || baselineClickPercent == null || minimumDetectableEffect == null ||
    baselineClickPercent < 0.01 || minimumDetectableEffect < 0.01 || baselineClickPercent + minimumDetectableEffect >= 100) return;
  const baseline = baselineClickPercent / 100;
  const alternative = (baselineClickPercent + minimumDetectableEffect) / 100;
  const mean = (baseline + alternative) / 2;
  const nullDeviation = Math.sqrt(2 * mean * (1 - mean));
  const alternativeDeviation = Math.sqrt(baseline * (1 - baseline) + alternative * (1 - alternative));
  return Math.ceil(((critical * nullDeviation + powerQuantile * alternativeDeviation) / (minimumDetectableEffect / 100)) ** 2);
}

function wilsonInterval(count: SubjectTestCount, critical: number) {
  const n = count.accepted;
  const rate = count.clicked / n;
  const zSquared = critical ** 2;
  const center = (rate + zSquared / (2 * n)) / (1 + zSquared / n);
  const width = critical * Math.sqrt(rate * (1 - rate) / n + zSquared / (4 * n ** 2)) / (1 + zSquared / n);
  return {rate, lower: Math.max(0, center - width), upper: Math.min(1, center + width)};
}

export function subjectTestOutcome(test: SubjectTest, counts: SubjectTestCount[]): SubjectTestResult {
  const requiredPerSubject = subjectTestSampleSize(test);
  if (requiredPerSubject === undefined) return {variant: test.defaultVariant, reason: 'unplanned', counts};

  const observed = counts.filter(count => count.accepted > 0);
  const [leader] = [...observed].sort((a, b) => b.clicked * a.accepted - a.clicked * b.accepted || a.variant - b.variant);
  if (!leader) return {variant: test.defaultVariant, reason: 'missing-handoffs', counts};
  const critical = criticalValues[test.subjects.length - 2];
  const best = wilsonInterval(leader, critical);
  const comparisons = observed.filter(count => count.variant !== leader.variant).map(count => {
    const other = wilsonInterval(count, critical);
    const difference = best.rate - other.rate;
    return {
      variant: count.variant,
      difference,
      lower: Math.max(-1, difference - Math.hypot(best.rate - best.lower, other.upper - other.rate)),
      upper: Math.min(1, difference + Math.hypot(best.upper - best.rate, other.rate - other.lower)),
    };
  });
  let reason: SubjectTestResult['reason'] = 'winner';
  if (observed.length !== counts.length) reason = 'missing-handoffs';
  else if (counts.some(count => count.accepted < requiredPerSubject)) reason = 'underpowered';
  else if (leader.clicked * 100 < test.minimumClickPercent * leader.accepted) reason = 'below-threshold';
  else if (comparisons.some(comparison => comparison.lower <= 0)) reason = 'uncertain';

  return {
    variant: reason === 'winner' ? leader.variant : test.defaultVariant,
    reason,
    counts,
    evidence: {method: 'newcombe-bonferroni', requiredPerSubject, leader: leader.variant, comparisons},
  };
}
