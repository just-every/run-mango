import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** Channel settings without instants: these records never enter the scheduler. */
export const draftStepSettings = sqliteTable('campaign_draft_step_settings', {
  revisionId: text('revision_id').primaryKey(),
  settingsJson: text('settings_json').notNull(),
});

/** Saved library entries; imports use their custody row id for atomic undo. */
export const campaignTemplates = sqliteTable('campaign_templates', {
  id:text('id').primaryKey(), name:text('name').notNull(), compositionJson:text('composition_json').notNull(),
  createdBy:text('created_by').notNull(), updatedBy:text('updated_by').notNull(),
  createdAt:integer('created_at').notNull(), updatedAt:integer('updated_at').notNull(),
});

export const campaignRecurrences = sqliteTable('campaign_recurrences', {
  sourceCampaignId: text('source_campaign_id').notNull().primaryKey(),
  cadence: text('cadence', { enum: ['daily', 'weekly', 'monthly'] }).notNull(),
  timezone: text('timezone').notNull(),
  anchorDay: integer('anchor_day').notNull(),
  nextLocalSend: text('next_local_send').notNull(),
  nextSendAt: integer('next_send_at').notNull(),
  prepareAt: integer('prepare_at').notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull(),
  pausedReason: text('paused_reason', { enum: ['source-unavailable', 'email-too-large'] }),
  generation: integer('generation').notNull(),
  updatedBy: text('updated_by').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const campaignRecurrenceDrafts = sqliteTable('campaign_recurrence_drafts', {
  sourceCampaignId: text('source_campaign_id').notNull(),
  sendAt: integer('send_at').notNull(),
  campaignId: text('campaign_id').notNull().unique(),
}, table => [primaryKey({ columns: [table.sourceCampaignId, table.sendAt] })]);
