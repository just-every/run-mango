import { useDateFormatter } from '@/core/app/client/lib/use-date-formatter';
import {
  predictionFieldNames, predictionFields, predictionWindowDays,
  type ContactPredictions as PredictionResult, type PredictionField,
} from '@/core/features/insights/retention/prediction-fields';

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const days = (value: number) => `${number.format(value)} days`;
const metrics: Record<PredictionField, { method: string; error: string; formatError: (value: number) => string }> = {
  predictedNextOrderDate: {
    method: 'Adds the average order interval (at least one day) to the last purchase. Overdue estimates show today.',
    error: 'Mean absolute date error among customers who ordered again',
    formatError: days,
  },
  predictedSpend12mUsd: {
    method: `Projects recorded net USD spend per day over 365 days. Uses at least ${predictionWindowDays} days of exposure. Other currencies are excluded.`,
    error: 'Mean absolute USD error',
    formatError: value => usd.format(value),
  },
  predictedChurnRisk: {
    method: `Estimates the chance of no purchase in the next ${predictionWindowDays} days from past outcomes, grouping customers by whether they last purchased within ${predictionWindowDays} days. Uses the overall rate if that group has no observations.`,
    error: 'Brier score (mean squared probability error, 0 is best)',
    formatError: value => value.toPrecision(3),
  },
  averageDaysBetweenOrders: {
    method: 'Averages the intervals between recorded orders. Uses this installation’s average interval when the contact has one order.',
    error: 'Mean absolute interval error among customers who ordered again',
    formatError: days,
  },
};

function formatValue(field: PredictionField, value: number | string | null) {
  if (value === null) return 'Unavailable with the recorded orders';
  if (typeof value === 'string') return <time dateTime={value}>{value}</time>;
  if (field === 'predictedSpend12mUsd') return usd.format(value);
  if (field === 'predictedChurnRisk') return `${number.format(value)}%`;
  return days(value);
}

export function ContactPredictions({ predictions }: { predictions?: PredictionResult }) {
  const formatDate = useDateFormatter();
  return <section className="panel" aria-label="Contact predictions">
    <h2>Predictions</h2>
    {!predictions ? <p>Predictions are restricted for this role.</p>
      : predictions.status === 'not-enough-history' ? <p>{predictions.detail}</p>
      : predictions.status === 'no-orders' ? <p>No qualifying orders are recorded for this contact.</p>
      : <>
          <p>Trained <time dateTime={predictions.evidence.trainedAt}>{formatDate(predictions.evidence.trainedAt)}</time> on this installation’s orders using the latest recorded payment and refund state.</p>
          <p className="muted-copy">Date, interval and churn errors use the {predictionWindowDays} days of orders starting <time dateTime={predictions.evidence.holdoutFrom}>{formatDate(predictions.evidence.holdoutFrom)}</time>. Each backtest omits customers whose earlier orders or refunds were revised after its cutoff.</p>
          <dl>
            {predictionFieldNames.map(field => {
              const metric = metrics[field], error = predictions.evidence.errors[field];
              const errorLabel = field === 'predictedSpend12mUsd'
                ? `${metric.error} over ${predictions.evidence.spendValidationDays} days` : metric.error;
              return <div key={field}>
                <dt><strong>{predictionFields[field]}</strong></dt>
                <dd>{formatValue(field, predictions.values[field])}</dd>
                <dd className="muted-copy">{metric.method}</dd>
                {field === 'predictedSpend12mUsd' && predictions.evidence.spendValidationDays === predictionWindowDays && error &&
                  <dd>A full year of held-out USD spend is unavailable. The shorter check validates the daily spending rate.</dd>}
                <dd className="muted-copy">{error ? `${errorLabel} · ${metric.formatError(error.value)} (${error.customers} ${error.customers === 1 ? 'customer' : 'customers'})` : 'Held-out error unavailable with the recorded orders.'}</dd>
              </div>;
            })}
          </dl>
        </>}
  </section>;
}
