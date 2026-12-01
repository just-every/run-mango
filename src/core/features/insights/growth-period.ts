import { z } from 'zod';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const instant = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(instant) && new Date(instant).toISOString().slice(0,10) === value;
});
const filters = z.object({from:day.optional(),to:day.optional()}).strict();

export function growthPeriod(query: Record<string,string>) {
  const parsed = filters.safeParse(query);
  if (!parsed.success) return;
  const to = parsed.data.to ?? new Date().toISOString().slice(0,10);
  const from = parsed.data.from ?? new Date(Date.parse(`${to}T00:00:00Z`)-29*86400000).toISOString().slice(0,10);
  const days = (Date.parse(`${to}T00:00:00Z`)-Date.parse(`${from}T00:00:00Z`))/86400000+1;
  if (days>=1 && days<=366) return {from,to};
}
