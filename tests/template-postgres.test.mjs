import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { revokeSession, session, sessionValue } from '../lib/identity.ts';
import { verifyFreshWorkspace } from '../scripts/staging-evidence.mjs';
import { freePort } from '../scripts/test-server.mjs';

const run = promisify(execFile);

async function postgresBin() {
  if (process.env.PGBIN) return process.env.PGBIN;
  const configured = await run('pg_config', ['--bindir']).catch(() => null);
  const installed = await readdir('/usr/lib/postgresql').catch(() => []);
  for (const dir of [configured?.stdout.trim(), ...installed.sort().reverse().map(version => join('/usr/lib/postgresql', version, 'bin'))]) {
    if (!dir) continue;
    try {
      await access(join(dir, 'initdb'));
      await access(join(dir, 'pg_ctl'));
      return dir;
    } catch { /* This installation only supplies PostgreSQL client tools. */ }
  }
}

async function startPostgres(t, bin) {
  const directory = await mkdtemp(join(tmpdir(), 'harborstep-pg-'));
  const data = join(directory, 'data');
  const passwordFile = join(directory, 'password');
  const password = randomBytes(24).toString('hex');
  let initialized = false;
  t.after(async () => {
    if (initialized) {
      const running = await run(join(bin, 'pg_ctl'), ['-D', data, 'status']).catch(() => null);
      if (running) await run(join(bin, 'pg_ctl'), ['-D', data, '-m', 'immediate', '-w', 'stop'], { timeout: 15_000 });
    }
    await rm(directory, { recursive: true, force: true });
  });
  await writeFile(passwordFile, password + '\n', { mode: 0o600 });
  await run(join(bin, 'initdb'), ['-D', data, '-U', 'harborstep', '--auth=scram-sha-256',
    '--pwfile=' + passwordFile, '--no-locale'], { timeout: 30_000 });
  initialized = true;
  await rm(passwordFile);
  const port = await freePort();
  await run(join(bin, 'pg_ctl'), ['-D', data, '-l', join(directory, 'server.log'), '-w', '-t', '15',
    '-o', `-h 127.0.0.1 -p ${port} -c unix_socket_directories=''`, 'start'], { timeout: 20_000 });
  return `postgresql://harborstep:${password}@127.0.0.1:${port}/postgres`;
}

test('the declared seed command migrates and safely retries on isolated PostgreSQL', async t => {
  let databaseUrl = process.env.HARBORSTEP_TEST_POSTGRES_URL;
  if (!databaseUrl) {
    const bin = await postgresBin();
    if (!bin && process.env.GITHUB_ACTIONS !== 'true') {
      t.skip('PostgreSQL server tools are unavailable. Set PGBIN or HARBORSTEP_TEST_POSTGRES_URL.');
      return;
    }
    assert.ok(bin, 'Require the Ubuntu runner’s installed PostgreSQL server tools.');
    databaseUrl = await startPostgres(t, bin);
  }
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
    const concurrent = await Promise.allSettled([initialize(), initialize()]);
    const failed = concurrent.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    const baseline = await workspace();
    verifyFreshWorkspace(baseline);
    assert.deepEqual([baseline.invites, baseline.mail], [[], []]);
    assert.equal((await database.query('SELECT email FROM harborstep_leads')).rowCount, 0);
    await initialize();
    assert.deepEqual(await workspace(), baseline);
    await database.query(`UPDATE harborstep_workspace SET data = jsonb_set(data, '{plans,0,name}', '"Saved edit"')`);
    await initialize();
    assert.deepEqual(await workspace(), { ...baseline, plans: [{ ...baseline.plans[0], name: 'Saved edit' }] });

    // Replay the session migration against a database already on the preceding revision.
    await database.query(`DROP TABLE harborstep_sessions;
      DELETE FROM __drizzle_migrations WHERE created_at = (SELECT max(created_at) FROM __drizzle_migrations)`);
    await initialize();
    assert.equal((await workspace()).plans[0].name, 'Saved edit');

    const previousDatabase = process.env.DATABASE_URL;
    const previousSecret = process.env.HARBORSTEP_SESSION_SECRET;
    process.env.DATABASE_URL = url.href;
    process.env.HARBORSTEP_SESSION_SECRET = 'fictional-postgres-session-fixture-key';
    try {
      const identity = { email: 'session@example.invalid', name: 'Fixture', subject: 'fixture-session' };
      const first = await sessionValue(identity);
      const second = await sessionValue(identity);
      assert.deepEqual(await session(first), identity);
      await revokeSession(first);
      assert.equal(await session(first), undefined);
      assert.deepEqual(await session(second), identity);

      await database.query("UPDATE harborstep_sessions SET expires_at = now() - interval '1 second'");
      assert.equal(await session(second), undefined);
      assert.deepEqual(await session(await sessionValue(identity)), identity);
      assert.equal((await database.query('SELECT id FROM harborstep_sessions')).rowCount, 1);
    } finally {
      if (previousDatabase === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousDatabase;
      if (previousSecret === undefined) delete process.env.HARBORSTEP_SESSION_SECRET;
      else process.env.HARBORSTEP_SESSION_SECRET = previousSecret;
    }

    const publisherClaims = await database.query(`
      INSERT INTO harborstep_leads (email, name, subject, first_publisher)
      VALUES ('first@example.invalid', 'First publisher', 'first', true),
        ('competing@example.invalid', 'Competing publisher', 'competing', true)
      ON CONFLICT DO NOTHING RETURNING email
    `);
    assert.equal(publisherClaims.rowCount, 1);
    assert.equal((await database.query('SELECT email FROM harborstep_leads WHERE first_publisher')).rowCount, 1);

    // Recreate the pre-UID schema in the same isolated database and exercise the upgrade.
    await database.query(`
      DROP TABLE __drizzle_migrations;
      DROP TABLE harborstep_sessions;
      DROP TABLE harborstep_leads;
      CREATE TABLE harborstep_leads (email text PRIMARY KEY, name text NOT NULL);
      INSERT INTO harborstep_leads VALUES ('lead@example.invalid', 'Fictional lead');
    `);
    await database.query(`UPDATE harborstep_workspace
      SET data = jsonb_set(data, '{projects}', $1::jsonb) WHERE id = 1`, [JSON.stringify([
      { id: 'fictional-project', contacts: { 'contact@example.invalid': 'historical-contact' } },
    ])]);
    await initialize();
    const upgraded = await workspace();
    assert.equal(upgraded.plans[0].name, 'Saved edit');
    assert.deepEqual(upgraded.projects[0].contacts, { 'contact@example.invalid': 'legacy:historical-contact' });
    assert.deepEqual((await database.query('SELECT email, subject, first_publisher FROM harborstep_leads')).rows,
      [{ email: 'lead@example.invalid', subject: null, first_publisher: false }]);
    await initialize();
    assert.deepEqual(await workspace(), upgraded);
  } finally {
    try {
      await database.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      await database.end();
    }
  }
});
