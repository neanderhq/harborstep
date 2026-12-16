import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evidenceId, identityInventory, verifyReminderTick } from '../scripts/staging-evidence.mjs';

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
  const initial = [503, 1, 0, 1, 0];
  const retry = [200, 0, 1, 1, 0];
  verifyReminderTick('503 1 0 1 0', initial);
  verifyReminderTick('200 0 1 1 0', retry);
  assert.throws(() => verifyReminderTick('200 0 0 1 0', initial));
  assert.throws(() => verifyReminderTick('503 1 0 0 0', initial));
  assert.throws(() => verifyReminderTick('200 0 1 1 1', retry));
  assert.throws(() => verifyReminderTick('200 0 2 1 0', retry));
});
