import assert from 'node:assert/strict';
import { seedTemplate } from '../lib/workflow.ts';

export function verifyFreshWorkspace({ plans, projects }) {
  assert.equal(projects.length, 0, 'The initialized workspace must have no projects.');
  assert.equal(plans.length, 1, 'The initialized workspace must have exactly the fictional seed plan.');
  const baseline = { plans: [], projects: [], invites: [], mail: [] };
  seedTemplate(baseline);
  const { id } = plans[0];
  assert.ok(typeof id === 'string' && id.length, 'The seed plan must have a saved ID.');
  assert.deepEqual(plans[0], { ...baseline.plans[0], id });
}

export function evidenceId(value) {
  const id = value.trim();
  assert.match(id, /^[\w.-]{1,100}$/);
  return id;
}

export function identityInventory(value) {
  const inventory = new Map();
  for (const entry of value.split(',')) {
    const match = /^([a-z][a-z0-9-]{0,49}):(mail|none)$/.exec(entry.trim());
    assert.ok(match && !inventory.has(match[1]), 'Each identity message kind must have one explicit disposition.');
    inventory.set(match[1], match[2]);
  }
  for (const kind of ['sign-in', 'verification', 'recovery']) assert.ok(inventory.has(kind));
  return inventory;
}

export function verifyReminderTick(value, phase) {
  // Status, failed attempts, then current and former deliveries for each task.
  const expected = {
    initial: [503, 1, 0, 0, 1, 0],
    retry: [200, 0, 1, 0, 1, 0],
    repeat: [200, 0, 1, 0, 1, 0],
  }[phase];
  assert.ok(expected);
  const fields = value.trim().split(/\s+/);
  assert.ok(fields.every(field => /^\d+$/.test(field)));
  assert.deepEqual(fields.map(Number), expected);
}
