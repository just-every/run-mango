import { and, asc, desc, eq, isNull, lte, sql } from 'drizzle-orm';
import type { Database } from '@/core/platform/db/client';
import { resolveLocalInstant } from '@/core/features/lifecycle/schedule';
import { createDraft } from './create-draft';
import type { DraftComposition } from './draft-composition';
import { EmailTooLargeError, type EmailSizeOptions } from './email-size';
import { nextOccurrence, occurrence, recurringSendBy, type Cadence } from './recurrence-time';
import { campaignRecurrenceDrafts as drafts, campaignRecurrences as schedules } from './reuse-schema';

type Schedule = typeof schedules.$inferSelect;
type Source = { composition: DraftComposition; updatedAt: Date; dormancyPolicyJson: string; stepSettings: { channel: string }[] };
type RecurrenceInput = { cadence: Cadence; timezone: string; firstLocalSend: string };

export function createRecurrenceService(database: Database, snapshot: (revisionId: string) => Promise<Source | undefined>, sizeOptions: EmailSizeOptions) {
  const db = database.$client;
  const bySource = (id: string) => eq(schedules.sourceCampaignId, id);
  const current = (id: string) => database.select().from(schedules).where(bySource(id)).get();
  const activeRevision = (id: string) => db.prepare('SELECT active_revision_id FROM campaigns WHERE id=?').bind(id).first<string>('active_revision_id');
  async function source(id: string) {
    const revisionId = await activeRevision(id);
    const saved = revisionId && await snapshot(revisionId);
    if (!saved || saved.composition.messageCategory !== 'newsletter' || saved.stepSettings.length > 1
      || saved.stepSettings.some(step => step.channel !== 'email')) return;
    // Read after the revision, so that a save in between is caught by the guard on its updated_at.
    const step = await db.prepare('SELECT timezone, scheduled_at scheduledAt, send_by_at sendByAt FROM campaign_steps WHERE revision_id=?')
      .bind(revisionId).first<{ timezone: string; scheduledAt: number; sendByAt: number }>();
    return { ...saved, revisionId, step };
  }

  async function read(id: string) {
    const [schedule, letter, latest] = await Promise.all([
      current(id), source(id),
      database.select({ campaignId: drafts.campaignId, sendAt: drafts.sendAt }).from(drafts)
        .where(eq(drafts.sourceCampaignId, id)).orderBy(desc(drafts.sendAt)).get(),
    ]);
    return {
      schedule: schedule ? {
        cadence: schedule.cadence, timezone: schedule.timezone, enabled: schedule.enabled, pausedReason: schedule.pausedReason,
        nextSendAt: new Date(schedule.nextSendAt).toISOString(),
        nextSendByAt: letter ? new Date(recurringSendBy(schedule.nextSendAt, schedule.timezone, letter.step)).toISOString() : null,
        prepareAt: new Date(schedule.prepareAt).toISOString(),
      } : null,
      latestDraft: latest ? { campaignId: latest.campaignId, sendAt: new Date(latest.sendAt).toISOString() } : null,
    };
  }

  async function configure(id: string, input: RecurrenceInput, operatorId: string) {
    if (!await source(id)) return { kind: 'unavailable' as const, detail: 'Use a saved newsletter with one email step or no delivery steps.' };
    const resolution = resolveLocalInstant(input.firstLocalSend, input.timezone);
    if (resolution.status !== 'resolved') return { kind: 'invalid' as const, detail: `${resolution.detail} Choose another local time.` };
    const next = occurrence(input.firstLocalSend, Date.parse(resolution.instant));
    const now = Date.now();
    if (next.nextSendAt <= now) return { kind: 'invalid' as const, detail: 'Choose a future local send date.' };
    const settings = { ...next, cadence: input.cadence, timezone: input.timezone, anchorDay: Number(input.firstLocalSend.slice(8, 10)),
      enabled: true, pausedReason: null, updatedBy: operatorId, updatedAt: now };
    // Keep the occurrence history when replacing or restarting a cadence.
    const result = await database.insert(schedules).values({ sourceCampaignId: id, generation: 1, ...settings })
      .onConflictDoUpdate({ target: schedules.sourceCampaignId, set: { ...settings, generation: sql`${schedules.generation} + 1` },
        setWhere: sql`NOT EXISTS (SELECT 1 FROM campaign_recurrence_drafts WHERE source_campaign_id=${id} AND send_at>=${next.nextSendAt})` }).run();
    return result.meta.changes ? { kind: 'saved' as const, ...await read(id) }
      : { kind: 'conflict' as const, detail: 'Choose a first send after the most recent occurrence already drafted.' };
  }

  const stillDue = (schedule: Schedule) => and(bySource(schedule.sourceCampaignId), eq(schedules.generation, schedule.generation),
    eq(schedules.nextSendAt, schedule.nextSendAt), eq(schedules.enabled, true), isNull(schedules.pausedReason));

  async function prepare(schedule: Schedule) {
    const saved = await source(schedule.sourceCampaignId);
    if (!saved) {
      await database.update(schedules).set({ pausedReason: 'source-unavailable' }).where(stillDue(schedule)).run();
      return;
    }
    const next = nextOccurrence(schedule);
    const steps = [{ channel: 'email' as const, scheduleMode: 'fixed' as const, timezone: schedule.timezone,
      scheduledAt: new Date(schedule.nextSendAt).toISOString(), sendByAt: new Date(recurringSendBy(schedule.nextSendAt, schedule.timezone, saved.step)).toISOString(),
      whyThisTime: 'Newsletter recurrence.' }];
    const title = (saved.composition.name || 'Newsletter').slice(0, 147);
    const name = `${title} · ${schedule.nextLocalSend.slice(0, 10)}`;
    try {
      await createDraft(database, { ...saved.composition, name, steps }, 'newsletter-recurrence', ({ campaignId }) => [
        // A missing match produces NULL and rolls back the entire batch. This
        // guards both the cursor and the content read before rendering the draft.
        database.insert(drafts).values({ sourceCampaignId: sql`(
          SELECT s.source_campaign_id FROM campaign_recurrences s
          JOIN campaigns c ON c.id=s.source_campaign_id JOIN campaign_revisions r ON r.id=c.active_revision_id
          WHERE s.source_campaign_id=${schedule.sourceCampaignId} AND s.generation=${schedule.generation}
            AND s.next_send_at=${schedule.nextSendAt} AND s.enabled=1 AND s.paused_reason IS NULL
            AND r.id=${saved.revisionId} AND r.updated_at=${saved.updatedAt.getTime()} AND r.state<>'erasure-invalidated'
        )`, sendAt: schedule.nextSendAt, campaignId }),
        database.update(schedules).set(next).where(stillDue(schedule)),
      ], sizeOptions, { dormancyPolicyJson: saved.dormancyPolicyJson });
    } catch (error) {
      const [latest, revision] = await Promise.all([current(schedule.sourceCampaignId), source(schedule.sourceCampaignId)]);
      if (!latest?.enabled || latest.pausedReason || latest.generation !== schedule.generation || latest.nextSendAt !== schedule.nextSendAt
        || revision?.revisionId !== saved.revisionId || revision.updatedAt.getTime() !== saved.updatedAt.getTime()) return;
      if (!(error instanceof EmailTooLargeError)) throw error;
      await database.update(schedules).set({ pausedReason: 'email-too-large' }).where(stillDue(schedule)).run();
    }
  }

  return {
    read, configure,
    async stop(id: string, operatorId: string) {
      await database.update(schedules).set({ enabled: false, pausedReason: null, generation: sql`${schedules.generation} + 1`,
        updatedBy: operatorId, updatedAt: Date.now() }).where(bySource(id)).run();
      return read(id);
    },
    async prepareDue(tick: number) {
      const due = await database.select().from(schedules).where(and(eq(schedules.enabled, true),
        isNull(schedules.pausedReason), lte(schedules.prepareAt, tick))).orderBy(asc(schedules.prepareAt), asc(schedules.sourceCampaignId)).limit(25).all();
      const errors: unknown[] = [];
      for (const schedule of due) {
        try {
          const now = Math.max(tick, Date.now());
          let upcoming = schedule;
          if (schedule.nextSendAt <= now) {
            const next = nextOccurrence(schedule, now);
            const moved = await database.update(schedules).set(next).where(stillDue(schedule)).run();
            if (!moved.meta.changes) continue;
            upcoming = { ...schedule, ...next };
          }
          if (upcoming.prepareAt <= tick) await prepare(upcoming);
        }
        catch (error) { errors.push(error); }
      }
      if (errors.length) throw new AggregateError(errors, 'Recurring newsletter draft preparation failed.');
    },
  };
}
