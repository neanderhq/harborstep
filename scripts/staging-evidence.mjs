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

export function deploymentIdentity(record, { source, origin, environment }) {
  assert.ok(record && typeof record === 'object', 'Deployment evidence is required.');
  const deploymentId = evidenceId(record.deploymentId);
  assert.equal(record.environment, environment);
  assert.equal(record.origin, origin);
  assert.equal(record.source, source);
  assert.match(source, /^[a-f0-9]{40}$/);
  assert.match(record.imageDigest, /^sha256:[a-f0-9]{64}$/);
  return { deploymentId, source, origin, environment, imageDigest: record.imageDigest };
}

function evidenceTime(value) {
  assert.equal(typeof value, 'string');
  const time = Date.parse(value);
  assert.ok(Number.isFinite(time) && new Date(time).toISOString() === value, 'Use an exact UTC timestamp.');
  return time;
}

export function verifyRestartOperation(record, identity, checkpoint, observedAt) {
  assert.ok(record, 'A control-plane operation record is required.');
  assert.equal(record.operation, 'restart');
  assert.equal(record.status, 'succeeded');
  const started = evidenceTime(record.startedAt);
  const finished = evidenceTime(record.finishedAt);
  assert.ok(checkpoint <= started && started < finished && finished <= observedAt,
    'The restart must start after the persistence checkpoint and finish before verification.');
  assert.deepEqual(deploymentIdentity(record.before, identity), identity);
  assert.deepEqual(deploymentIdentity(record.after, identity), identity);
  return evidenceId(record.id);
}

export function verifyExpiredInvitation(record, { sourceEvidence, project, recipient, inviteDigest, observedAt }) {
  assert.equal(record?.sourceEvidence, sourceEvidence);
  assert.equal(record.project, project);
  assert.equal(record.recipient, recipient);
  assert.equal(record.inviteDigest, inviteDigest);
  assert.equal(record.current, true);
  assert.equal(record.redeemed, false);
  const capturedAt = evidenceTime(record.capturedAt);
  assert.ok(evidenceTime(record.expiresAt) <= capturedAt && capturedAt <= observedAt &&
    observedAt - capturedAt <= 15 * 60_000, 'Capture the current invitation after expiry, immediately before testing the link.');
  return evidenceId(record.id);
}

export function verifyEmailRecord(record, { kind, deployment, rendered, project, recipient, disposition }) {
  assert.equal(record?.kind, kind);
  if (kind === 'identity-message-sign-in') {
    assert.equal(rendered, true, 'The active sign-in sender requires mail evidence.');
    assert.equal(record.disposition, 'mail');
  }
  const { id, ...identity } = deployment;
  assert.equal(record.sourceEvidence, id);
  assert.deepEqual(deploymentIdentity(record.deployment, identity), identity);
  const payload = evidenceId(record.id);
  if (disposition) assert.equal(record.disposition, disposition);
  if (!rendered) {
    assert.equal(record.type, 'provider-configuration');
    return { payload };
  }
  assert.ok(['inbox-capture', 'provider-template'].includes(record.type));
  assert.match(record.sender, /\S/);
  assert.match(record.subject, /\S/);
  for (const format of ['text/html', 'text/plain']) {
    const body = record.bodies?.[format];
    assert.equal(body?.present, true, `The reviewed message requires a ${format} body.`);
    assert.equal(body.brand, 'Neander Customer Onboarding', `The ${format} body must identify Neander Customer Onboarding.`);
    if (project) assert.equal(body.project, project, `The ${format} body must identify the intended project.`);
  }
  if (project) {
    assert.equal(record.type, 'inbox-capture');
    assert.equal(record.project, project);
    assert.equal(record.recipient, recipient);
    assert.equal(record.actionOrigin, identity.origin);
  } else {
    assert.equal(record.recipientContextVerified, true);
    assert.equal(record.deploymentActionVerified, true);
  }
  assert.match(record.htmlActionDigest, /^[a-f0-9]{64}$/);
  assert.equal(record.textActionDigest, record.htmlActionDigest);
  const client = {};
  for (const width of [375, 640]) {
    const review = record.clients?.[width];
    assert.equal(review?.width, width);
    assert.match(review.name, /\S/);
    for (const check of ['imagesDisabled', 'wraps', 'focus', 'touchTarget']) {
      assert.equal(review[check], true, `The ${width}px client review requires ${check}.`);
    }
    client[width] = evidenceId(review.id);
  }
  return { payload, client };
}

export function identityInventory(value) {
  const inventory = new Map();
  for (const entry of value.split(',')) {
    const match = /^([a-z][a-z0-9-]{0,49}):(mail|none)$/.exec(entry.trim());
    assert.ok(match && !inventory.has(match[1]), 'Each identity message kind must have one explicit disposition.');
    inventory.set(match[1], match[2]);
  }
  assert.equal(inventory.get('sign-in'), 'mail', 'The active sign-in sender delivers email.');
  for (const kind of ['verification', 'recovery']) assert.ok(inventory.has(kind));
  return inventory;
}

export function verifyReminderTick(value, phase, date, observedDate) {
  // Status, failed attempts, then current and former deliveries for each task.
  const expected = {
    delivery: [200, 0, 1, 0, 1, 0],
    initial: [503, 1, 0, 0, 1, 0],
    retry: [200, 0, 1, 0, 1, 0],
    repeat: [200, 0, 1, 0, 1, 0],
  }[phase];
  assert.ok(expected);
  assert.match(date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(observedDate, date, 'The reminder checks must run on the same UTC date.');
  const fields = value.trim().split(/\s+/);
  assert.ok(fields.every(field => /^\d+$/.test(field)));
  assert.deepEqual(fields.map(Number), expected);
}

export function verifyTaskLink(address, origin, project, task) {
  const link = new URL(address);
  assert.equal(link.origin, origin);
  assert.equal(link.pathname, '/');
  assert.equal(link.searchParams.get('project'), project);
  assert.equal(link.searchParams.get('task'), task);
}
