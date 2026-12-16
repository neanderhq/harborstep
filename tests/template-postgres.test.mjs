import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { verifyFreshWorkspace } from '../scripts/staging-evidence.mjs';

const databaseUrl = process.env.HARBORSTEP_TEST_POSTGRES_URL;
const run = promisify(execFile);

test('the declared seed command migrates and safely retries on isolated PostgreSQL', {
  skip: !databaseUrl && 'Set HARBORSTEP_TEST_POSTGRES_URL to a disposable loopback PostgreSQL database.',
}, async () => {
  const url = new URL(databaseUrl);
  assert.ok(['postgresql:', 'postgres:'].includes(url.protocol) && ['127.0.0.1', '[::1]'].includes(url.hostname));
  const schema = 'harborstep_test_' + randomBytes(12).toString('hex');
  const database = new Client({ connectionString: url.href });
  await database.connect();
  try {
    await database.query(`CREATE SCHEMA ${schema}`);
    await database.query(`SET search_path TO ${schema}`);
    url.searchParams.set('options', '-c search_path=' + schema);
    const initialize = () => run(process.execPath, ['.neander/seed.mjs', '--initialize'], {
      env: { ...process.env, DATABASE_URL: url.href }, timeout: 30_000,
    });
    const workspace = async () => (await database.query('SELECT data FROM harborstep_workspace WHERE id = 1')).rows[0].data;
    await initialize();
    const baseline = await workspace();
    verifyFreshWorkspace(baseline);
    assert.deepEqual([baseline.invites, baseline.mail], [[], []]);
    assert.equal((await database.query('SELECT email FROM harborstep_leads')).rowCount, 0);
    await initialize();
    assert.deepEqual(await workspace(), baseline);
    await database.query(`UPDATE harborstep_workspace SET data = jsonb_set(data, '{plans,0,name}', '"Saved edit"')`);
    await initialize();
    assert.deepEqual(await workspace(), { ...baseline, plans: [{ ...baseline.plans[0], name: 'Saved edit' }] });
  } finally {
    try {
      await database.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      await database.end();
    }
  }
});
