import assert from 'node:assert/strict';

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

export function verifyReminderTick(value, expected) {
  // Status, failed attempts, then inbox counts scoped to the two exact tasks.
  const fields = value.trim().split(/\s+/);
  assert.ok(fields.every(field => /^\d+$/.test(field)));
  assert.deepEqual(fields.map(Number), expected);
}
