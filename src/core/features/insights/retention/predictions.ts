import { readPurchasePeriods, type PurchasePeriod } from './data';
import {
  predictionFieldNames, predictionWindowDays, purchasePredictionMinimum,
  type PredictionEvidence, type PredictionField, type PredictionValues,
} from './prediction-fields';
import { dayMs, type RetentionDatabase } from './types';

type History = Omit<PurchasePeriod, 'contactId' | 'period'>;
type Periods = [History?, History?, History?];
type Population = Map<string, Periods>;

const windowMs = predictionWindowDays * dayMs;
const yearDays = 365;
const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const round = (value: number) => Math.round(value * 100) / 100;

function combine(before: History | undefined, after: History | undefined): History | undefined {
  if (!before || !after) return before ?? after;
  return {
    first: before.first, last: after.last, orders: before.orders + after.orders,
    usdOrders: before.usdOrders + after.usdOrders, usdMinor: before.usdMinor + after.usdMinor,
  };
}

function riskGroup(last: number, at: number) {
  return at - last <= windowMs ? 0 : 1;
}

function fit(population: Population, at: number, heldOut: boolean) {
  const cohorts = [{ customers: 0, inactive: 0 }, { customers: 0, inactive: 0 }];
  let intervals = 0, elapsed = 0;
  const histories = new Map<string, History>();
  for (const [id, [early, recent, latest]] of population) {
    const before = heldOut ? early : combine(early, recent);
    const after = heldOut ? recent : latest;
    if (before) {
      const cohort = cohorts[riskGroup(before.last, at - windowMs)];
      cohort.customers++;
      if (!after) cohort.inactive++;
    }
    const history = combine(before, after);
    if (!history) continue;
    elapsed += history.last - history.first;
    intervals += history.orders - 1;
    histories.set(id, history);
  }
  const typicalGap = intervals ? elapsed / intervals : null;
  const customers = cohorts[0].customers + cohorts[1].customers;
  const pooledRisk = customers ? (cohorts[0].inactive + cohorts[1].inactive) / customers : null;

  function estimate(history: History, horizon: number): PredictionValues {
    const gap = history.orders > 1 ? (history.last - history.first) / (history.orders - 1) : typicalGap;
    const cohort = cohorts[riskGroup(history.last, at)];
    const risk = cohort.customers ? cohort.inactive / cohort.customers : pooledRisk;
    const observedDays = Math.max(predictionWindowDays, (at - history.first) / dayMs);
    return {
      predictedNextOrderDate: gap === null ? null : date(Math.max(at, history.last + Math.max(dayMs, gap))),
      predictedSpend12mUsd: history.usdOrders ? round(history.usdMinor / 100 / observedDays * horizon) : null,
      predictedChurnRisk: risk === null ? null : round(risk * 100),
      averageDaysBetweenOrders: gap === null ? null : round(gap / dayMs),
    };
  }
  return { histories, estimate };
}

function backtest(population: Population, cutoff: number): PredictionEvidence['errors'] {
  const model = fit(population, cutoff, true);
  const totals = {
    predictedNextOrderDate: { value: 0, customers: 0 },
    predictedSpend12mUsd: { value: 0, customers: 0 },
    predictedChurnRisk: { value: 0, customers: 0 },
    averageDaysBetweenOrders: { value: 0, customers: 0 },
  };
  function add(field: PredictionField, error: number) {
    totals[field].value += error;
    totals[field].customers++;
  }
  for (const [id, history] of model.histories) {
    const actual = population.get(id)?.[2];
    const predicted = model.estimate(history, predictionWindowDays);
    if (predicted.predictedSpend12mUsd !== null)
      add('predictedSpend12mUsd', Math.abs(predicted.predictedSpend12mUsd - (actual?.usdMinor ?? 0) / 100));
    if (predicted.predictedChurnRisk !== null)
      add('predictedChurnRisk', (predicted.predictedChurnRisk / 100 - Number(!actual)) ** 2);
    if (!actual) continue;
    if (predicted.predictedNextOrderDate !== null)
      add('predictedNextOrderDate', Math.abs(Date.parse(predicted.predictedNextOrderDate) - Date.parse(date(actual.first))) / dayMs);
    if (predicted.averageDaysBetweenOrders !== null)
      add('averageDaysBetweenOrders', Math.abs(predicted.averageDaysBetweenOrders - (actual.last - history.last) / dayMs / actual.orders));
  }
  return Object.fromEntries(predictionFieldNames.map(field => {
    const { value, customers } = totals[field];
    return [field, customers ? { value: value / customers, customers } : null];
  })) as PredictionEvidence['errors'];
}

/** A fresh fit and temporal holdout from the same installation's order facts. */
export async function readPurchasePredictions(database: RetentionDatabase, now: Date) {
  const at = now.getTime(), cutoff = at - windowMs;
  const population: Population = new Map();
  let first = at, last = -Infinity;
  for (const period of await readPurchasePeriods(database, at, cutoff, cutoff - windowMs)) {
    const periods = population.get(period.contactId) ?? [];
    periods[period.period] = period;
    population.set(period.contactId, periods);
    first = Math.min(first, period.first);
    last = Math.max(last, period.last);
  }
  const days = population.size ? Math.floor((last - first) / dayMs) : 0;
  if (population.size < purchasePredictionMinimum.customers || days < purchasePredictionMinimum.days) {
    return { status: 'not-enough-history' as const,
      detail: `Not enough history. Predictions need ${purchasePredictionMinimum.customers} purchasing customers and ${purchasePredictionMinimum.days} days of recorded purchase history. Recorded: ${population.size} customers across ${days} days.` };
  }
  const model = fit(population, at, false);
  const values = new Map<string, PredictionValues>(), availableFields = new Set<PredictionField>();
  for (const [id, history] of model.histories) {
    const estimate = model.estimate(history, yearDays);
    values.set(id, estimate);
    for (const field of predictionFieldNames) if (estimate[field] !== null) availableFields.add(field);
  }
  return { status: 'available' as const, values, availableFields, evidence: {
    trainedAt: now.toISOString(), holdoutFrom: new Date(cutoff).toISOString(), errors: backtest(population, cutoff),
  } };
}
