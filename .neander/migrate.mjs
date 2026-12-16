import { Client } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import config from '../drizzle.config.ts';

export async function migrateDatabase() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 120_000,
  });
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('neander_schema_migrations'))");
    const { rows: [schema] } = await client.query('SELECT current_schema() AS name');
    if (!schema?.name || !/^[a-z_][a-z0-9_]*$/.test(schema.name)) throw new Error('Invalid migration schema.');
    await migrate(drizzle(client), { migrationsFolder: config.out, migrationsSchema: schema.name });
  } finally {
    await client.end();
  }
}

if (import.meta.main) await migrateDatabase();
