export const predictionWindowDays = 60;

export const predictionFields = {
  predictedNextOrderDate: 'Expected next order date (UTC)',
  predictedSpend12mUsd: 'Predicted 12-month spend (USD)',
  predictedChurnRisk: `Churn risk (%, next ${predictionWindowDays} days)`,
  averageDaysBetweenOrders: 'Average days between orders',
} as const;

export type PredictionField = keyof typeof predictionFields;
export const predictionFieldNames = Object.keys(predictionFields) as PredictionField[];
export function isPredictionField(field: string): field is PredictionField {
  return Object.hasOwn(predictionFields, field);
}

export const predictionDateComparisons = ['on', 'before', 'after'] as const;
export const predictionNumberComparisons = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte'] as const;

export const purchasePredictionMinimum = { customers: 500, days: 180 } as const;

export type PredictionValues = {
  predictedNextOrderDate: string | null;
  predictedSpend12mUsd: number | null;
  predictedChurnRisk: number | null;
  averageDaysBetweenOrders: number | null;
};

export type PredictionError = { value: number; customers: number };

export type PredictionEvidence = {
  trainedAt: string;
  holdoutFrom: string;
  spendValidationDays: number;
  errors: Record<PredictionField, PredictionError | null>;
};

export type ContactPredictions =
  | { status: 'not-enough-history'; detail: string }
  | { status: 'no-orders' }
  | { status: 'available'; values: PredictionValues; evidence: PredictionEvidence };
