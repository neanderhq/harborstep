import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evidenceId, identityInventory, verifyFreshWorkspace, verifyReminderTick } from '../scripts/staging-evidence.mjs';
import { seedTemplate, snapshot } from '../lib/workflow.ts';

test('staging starts with the real template seed and rejects existing workspace records', () => {
  const actor = { lead: true, email: 'lead@example.test', name: 'Lead' };
  const state = { plans: [], projects: [], invites: [], mail: [] };
  const read = () => snapshot(state, actor, [actor]);
  assert.throws(() => verifyFreshWorkspace(read()));
  seedTemplate(state);
  verifyFreshWorkspace(read());

  const baseline = read();
  assert.throws(() => verifyFreshWorkspace({ ...baseline, projects: [{ id: 'unexpected' }] }));
  assert.throws(() => verifyFreshWorkspace({ ...baseline, plans: [...baseline.plans, { id: 'extra' }] }));
  state.plans[0].name = 'Edited pilot';
  assert.throws(() => verifyFreshWorkspace(read()));
});

test('managed email evidence requires a safe reference and an explicit identity inventory', () => {
  assert.equal(evidenceId(' capture-375.1 '), 'capture-375.1');
  assert.throws(() => evidenceId(' '));
  assert.throws(() => evidenceId('https://example.test/?token=private'));
  assert.deepEqual([...identityInventory('sign-in:none,verification:mail,recovery:mail,change-email:mail')], [
    ['sign-in', 'none'], ['verification', 'mail'], ['recovery', 'mail'], ['change-email', 'mail'],
  ]);
  assert.throws(() => identityInventory(''));
  assert.throws(() => identityInventory('sign-in:none,verification:mail'));
  assert.throws(() => identityInventory('sign-in:none,verification:mail,recovery:mail,recovery:none'));
});

test('staging reminder evidence requires failure, progress, recovery and deduplication counts', () => {
  verifyReminderTick('503 1 0 0 1 0', 'initial');
  verifyReminderTick('200 0 1 0 1 0', 'retry');
  verifyReminderTick('200 0 1 0 1 0', 'repeat');
  assert.throws(() => verifyReminderTick('200 0 0 0 1 0', 'initial'));
  assert.throws(() => verifyReminderTick('503 1 0 0 0 0', 'initial'));
  assert.throws(() => verifyReminderTick('200 0 1 0 1', 'retry'));
  assert.throws(() => verifyReminderTick('200 0 1 1 1 0', 'retry'));
  assert.throws(() => verifyReminderTick('200 0 1 0 1 1', 'retry'));
  assert.throws(() => verifyReminderTick('200 0 2 0 1 0', 'repeat'));
  assert.throws(() => verifyReminderTick('200 0 1 0 2 0', 'repeat'));
});
