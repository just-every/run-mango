import { signupCopyTest, type SignupCopyVariant } from '../audience/signup-copy';

// Conservative two-proportion sample-size calculation (maximum Bernoulli
// variance, two-sided 95% confidence and 80% power for the declared effect).
const critical = 1.96;
const powerQuantile = 0.842;
export const samplePerVariant = Math.ceil(0.5 * ((critical + powerQuantile) / signupCopyTest.minimumEffect) ** 2);

type Sample = {variant: SignupCopyVariant; n: number; conversions: number; lastView: number};

function wilson(successes: number, n: number) {
  const rate = successes / n;
  const factor = critical ** 2;
  const center = (rate + factor / (2 * n)) / (1 + factor / n);
  const radius = critical * Math.sqrt(rate * (1 - rate) / n + factor / (4 * n ** 2)) / (1 + factor / n);
  return [Math.max(0, center - radius), Math.min(1, center + radius)];
}

export function signupCopyResults(rows: Sample[], now: number) {
  const found = (variant: SignupCopyVariant) => {
    const {n, conversions, lastView} = rows.find(row => row.variant === variant) ?? {n:0,conversions:0,lastView:0};
    return {n, conversions, mature:n === samplePerVariant && lastView + signupCopyTest.outcomeDays * 86_400_000 <= now};
  };
  const a = found('a'), b = found('b');
  const ready = a.mature && b.mature;
  if (!a.n || !b.n) return {a,b,ready,difference:null,interval:null,winner:null};

  const rateA = a.conversions / a.n, rateB = b.conversions / b.n;
  const [lowA,highA] = wilson(a.conversions,a.n);
  const [lowB,highB] = wilson(b.conversions,b.n);
  const difference = rateB - rateA;
  // Newcombe's difference-of-proportions interval combines Wilson score bounds.
  const low = difference - Math.hypot(rateB - lowB, highA - rateA);
  const high = difference + Math.hypot(highB - rateB, rateA - lowA);
  const winner: SignupCopyVariant | null = !ready ? null : low > 0 ? 'b' : high < 0 ? 'a' : null;
  return {a,b,ready,difference,interval:[low,high] as const,winner};
}
