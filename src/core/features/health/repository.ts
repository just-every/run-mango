import { sql } from 'drizzle-orm';

import type { Database } from '@/core/platform/db/client';
import { observedSchedule, type SchedulerObservation, type SchedulerRow } from '@/core/features/lifecycle/scheduler-observation';

export interface HealthRepository {
  /** Reaches the database and reads the last scheduled run with the same statement. */
  schedule(): Promise<SchedulerObservation | undefined>;
}

export function createHealthRepository(database: Database): HealthRepository {
  return {
    async schedule() {
      const answer = await database.run(sql`SELECT scheduled_at,entered_at,finished_at,outcome FROM scheduler_observation WHERE id=1`);
      // An answer without rows proves the database reachable and says nothing about the schedule.
      return answer?.results && observedSchedule(answer.results[0] as SchedulerRow | undefined);
    },
  };
}
