import { sql } from 'drizzle-orm';
import { bigint, boolean, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { Workspace } from './workflow.ts';

export const workspace = pgTable('harborstep_workspace', {
  id: integer('id').primaryKey(),
  revision: bigint('revision', { mode: 'bigint' }).notNull().default(0n),
  data: jsonb('data').$type<Workspace>().notNull(),
}, table => [check('harborstep_workspace_id_check', sql`${table.id} = 1`)]);

export const leads = pgTable('harborstep_leads', {
  email: text('email').primaryKey(),
  name: text('name').notNull(),
  subject: text('subject'),
  firstPublisher: boolean('first_publisher').notNull().default(false),
}, table => [
  check('harborstep_leads_email_check', sql`${table.email} = lower(${table.email})`),
  uniqueIndex('harborstep_single_publisher').on(table.firstPublisher).where(sql`${table.firstPublisher}`),
  uniqueIndex('harborstep_lead_subject').on(table.subject),
]);

export const sessions = pgTable('harborstep_sessions', {
  id: uuid('id').primaryKey(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, table => [index('harborstep_sessions_expiry').on(table.expiresAt)]);
