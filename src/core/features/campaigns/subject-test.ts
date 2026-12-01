import { z } from 'zod';
import { foreignMergeTags } from './message-content';

export const subjectTestLineSchema = z.string().trim().min(1, 'Enter a subject line.').max(250)
  .refine(subject => !/[\u0000-\u001f\u007f]|\{\{|\}\}/.test(subject) && foreignMergeTags(subject).length === 0,
    'Use a single line of plain text without personalisation tags.');

export const subjectTestSchema = z.object({
  subjects: z.array(subjectTestLineSchema).min(2).max(8)
    .refine(subjects => new Set(subjects).size === subjects.length, 'Enter distinct subject lines.'),
  audiencePercent: z.number().int().min(1).max(99),
  durationMinutes: z.number().int().min(1).max(43_200),
  minimumClickPercent: z.number().gt(0).max(100),
  defaultVariant: z.number().int().min(0).max(7),
}).strict().refine(test => test.defaultVariant < test.subjects.length, {
  path: ['defaultVariant'], message: 'Choose one of the subject lines as the default.',
});

export type SubjectTest = z.infer<typeof subjectTestSchema>;

export type SubjectTestResult = {
  variant: number;
  reason: 'winner' | 'missing-handoffs' | 'below-threshold' | 'tied';
  counts: Array<{variant: number; accepted: number; clicked: number}>;
};

export function subjectTestSize(test: SubjectTest, eligibleCount: number) {
  return Math.floor(eligibleCount * test.audiencePercent / 100);
}

export function subjectTestEnd(test: SubjectTest, scheduledAt: Date, approvedAt: Date) {
  return Math.max(scheduledAt.getTime(), approvedAt.getTime()) + test.durationMinutes * 60_000;
}
