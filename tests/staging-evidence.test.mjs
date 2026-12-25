import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deploymentIdentity, evidenceId, identityInventory, verifyEmailRecord, verifyExpiredInvitation,
  verifyFreshWorkspace, verifyReminderTick, verifyRestartOperation, verifyTaskLink } from '../scripts/staging-evidence.mjs';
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
  assert.deepEqual([...identityInventory('sign-in:mail,verification:mail,recovery:mail,change-email:mail')], [
    ['sign-in', 'mail'], ['verification', 'mail'], ['recovery', 'mail'], ['change-email', 'mail'],
  ]);
  assert.throws(() => identityInventory(''));
  assert.throws(() => identityInventory('sign-in:mail,verification:mail'));
  assert.throws(() => identityInventory('sign-in:none,verification:mail,recovery:mail'));
  assert.throws(() => identityInventory('sign-in:mail,verification:mail,recovery:mail,recovery:none'));
});

test('staging reminder evidence requires failure, progress, recovery and deduplication counts', () => {
  const date = '2026-12-16';
  const verify = (counts, phase) => verifyReminderTick(counts, phase, date, date);
  verify('503 1 0 0 1 0', 'initial');
  verify('200 0 1 0 1 0', 'retry');
  verify('200 0 1 0 1 0', 'repeat');
  assert.throws(() => verify('200 0 0 0 1 0', 'initial'));
  assert.throws(() => verify('503 1 0 0 0 0', 'initial'));
  assert.throws(() => verify('200 0 1 0 1', 'retry'));
  assert.throws(() => verify('200 0 1 1 1 0', 'retry'));
  assert.throws(() => verify('200 0 1 0 1 1', 'retry'));
  assert.throws(() => verify('200 0 2 0 1 0', 'repeat'));
  assert.throws(() => verify('200 0 1 0 2 0', 'repeat'));
  assert.throws(() => verifyReminderTick('200 0 1 0 1 0', 'repeat', date, '2026-12-17'));
});

test('ordinary reminder proof checks both current recipients, both former recipients and both task links', () => {
  const date = '2026-12-16';
  for (const phase of ['delivery', 'repeat']) {
    verifyReminderTick('200 0 1 0 1 0', phase, date, date);
    for (const bad of ['200 0 0 0 1 0', '200 0 1 0 0 0', '200 0 1 1 1 0',
      '200 0 1 0 1 1', '200 0 2 0 1 0', '200 0 1 0 2 0', '200 1 1 0 1 0']) {
      assert.throws(() => verifyReminderTick(bad, phase, date, date));
    }
  }
  const origin = 'https://harborstep.example.test';
  for (const [project, task, otherProject, otherTask] of [
    ['cedar', 'cedar-task', 'vale', 'vale-task'], ['vale', 'vale-task', 'cedar', 'cedar-task'],
  ]) {
    const url = (project, task) => origin + '/?project=' + project + '&task=' + task;
    verifyTaskLink(url(project, task), origin, project, task);
    assert.throws(() => verifyTaskLink(url(otherProject, otherTask), origin, project, task));
    assert.throws(() => verifyTaskLink(url(project, otherTask), origin, project, task));
    assert.throws(() => verifyTaskLink(url(project, ''), origin, project, task));
    assert.throws(() => verifyTaskLink(url(project, task).replace('/?', '/other?'), origin, project, task));
    assert.throws(() => verifyTaskLink(url(project, task), 'https://other.example.test', project, task));
  }
});

const deployment = {
  deploymentId: 'disposable-deployment', source: 'a'.repeat(40), imageDigest: 'sha256:' + 'b'.repeat(64),
  origin: 'https://harborstep.example.test', environment: 'staging-publish',
};

test('restart evidence requires a completed operation for the same exact deployment after saving', () => {
  const checkpoint = Date.parse('2026-12-16T12:00:00.000Z');
  const observedAt = checkpoint + 60_000;
  const identity = deploymentIdentity(deployment, deployment);
  const verify = value => verifyRestartOperation(value, identity, checkpoint, observedAt);
  const record = {
    id: 'restart-1', operation: 'restart', status: 'succeeded',
    startedAt: '2026-12-16T12:00:01.000Z', finishedAt: '2026-12-16T12:00:45.000Z',
    before: deployment, after: deployment,
  };
  assert.equal(verify(record), 'restart-1');
  assert.throws(() => verify(undefined));
  assert.throws(() => verify('restart-1'));
  assert.throws(() => verify({ ...record, operation: 'publish' }));
  assert.throws(() => verify({ ...record, status: 'running' }));
  assert.throws(() => verify({ ...record, startedAt: '2026-12-16T11:59:59.000Z' }));
  assert.throws(() => verify({ ...record, finishedAt: '2026-12-16T12:00:01.000Z' }));
  assert.throws(() => verify({ ...record, finishedAt: '2026-12-16T12:01:01.000Z' }));
  for (const changed of [{ deploymentId: 'other' }, { source: 'c'.repeat(40) },
    { imageDigest: 'sha256:' + 'd'.repeat(64) }, { origin: 'https://other.example.test' },
    { environment: 'managed-preview' }]) {
    assert.throws(() => verify({ ...record, before: { ...deployment, ...changed } }));
    assert.throws(() => verify({ ...record, after: { ...deployment, ...changed } }));
  }
});

test('expiry evidence matches the delivered token digest and proves current unredeemed expiry', () => {
  const context = {
    sourceEvidence: 'staging-1', project: 'vale', recipient: 'vale@example.test', inviteDigest: 'e'.repeat(64),
    observedAt: Date.parse('2026-12-16T12:00:00.000Z'),
  };
  const { observedAt, ...expected } = context;
  const record = {
    ...expected, id: 'expiry-1', current: true, redeemed: false,
    expiresAt: '2026-12-16T11:58:00.000Z', capturedAt: '2026-12-16T11:59:00.000Z',
  };
  assert.equal(verifyExpiredInvitation(record, { ...expected, observedAt }), record.id);
  for (const changed of [{ sourceEvidence: 'preview-1' }, { project: 'cedar' }, { current: false }, { redeemed: true },
    { recipient: 'other@example.test' }, { inviteDigest: 'a'.repeat(64) }, { expiresAt: '2026-12-16T12:02:00.000Z' },
    { capturedAt: '2026-12-16T12:02:00.000Z' }, { capturedAt: '2026-12-16T11:30:00.000Z' }]) {
    assert.throws(() => verifyExpiredInvitation({ ...record, ...changed }, context));
  }
});

test('email review requires both branded body formats, project context, matching links and complete client checks', () => {
  const client = width => ({
    width, name: 'Test client', id: 'client-' + width, imagesDisabled: true, wraps: true, focus: true, touchTarget: true,
  });
  const record = {
    id: 'capture-1', sourceEvidence: 'staging-1', deployment, kind: 'app-replacement-invitation-email',
    type: 'inbox-capture', sender: 'mail@example.test', subject: 'Updated onboarding invitation 1',
    project: 'Cedar Tools', recipient: 'cedar@example.test', actionOrigin: deployment.origin,
    bodies: {
      'text/html': { present: true, brand: 'Neander Customer Onboarding', project: 'Cedar Tools' },
      'text/plain': { present: true, brand: 'Neander Customer Onboarding', project: 'Cedar Tools' },
    },
    htmlActionDigest: 'e'.repeat(64), textActionDigest: 'e'.repeat(64), clients: { 375: client(375), 640: client(640) },
  };
  const context = {
    kind: record.kind, deployment: { id: 'staging-1', ...deployment }, rendered: true,
    project: record.project, recipient: record.recipient,
  };
  assert.deepEqual(verifyEmailRecord(record, context), { payload: 'capture-1', client: { 375: 'client-375', 640: 'client-640' } });
  assert.throws(() => verifyEmailRecord('capture-1', context));
  assert.throws(() => verifyEmailRecord({ ...record, bodies: undefined }, context));
  for (const format of ['text/html', 'text/plain']) {
    for (const invalid of [undefined, { present: false }, { brand: undefined }, { brand: 'Other' },
      { project: undefined }, { project: 'Vale Studio' }]) {
      const body = invalid && { ...record.bodies[format], ...invalid };
      assert.throws(() => verifyEmailRecord({ ...record, bodies: { ...record.bodies, [format]: body } }, context));
    }
  }
  for (const changed of [{ deployment: { ...deployment, environment: 'managed-preview' } },
    { sourceEvidence: 'preview-1' }, { project: 'Vale Studio' }, { recipient: 'vale@example.test' },
    { type: 'provider-template' }, { textActionDigest: 'f'.repeat(64) }, { clients: { 640: client(640) } },
    { clients: { 375: client(375), 640: { ...client(640), focus: false } } }]) {
    assert.throws(() => verifyEmailRecord({ ...record, ...changed }, context));
  }
  const identityKind = { ...context, kind: 'identity-message-verification', rendered: false, project: undefined, recipient: undefined };
  const provider = { id: 'provider-1', sourceEvidence: 'staging-1', deployment, kind: identityKind.kind, type: 'provider-configuration' };
  assert.deepEqual(verifyEmailRecord(provider, identityKind), { payload: 'provider-1' });
  assert.throws(() => verifyEmailRecord({ ...provider, type: 'inbox-capture' }, identityKind));
  const signIn = { ...identityKind, kind: 'identity-message-sign-in', rendered: true, disposition: 'mail' };
  const signInCapture = { ...record, kind: signIn.kind, disposition: 'mail',
    bodies: {
      'text/html': { present: true, brand: 'Neander Customer Onboarding' },
      'text/plain': { present: true, brand: 'Neander Customer Onboarding' },
    },
    recipientContextVerified: true, deploymentActionVerified: true };
  assert.deepEqual(verifyEmailRecord(signInCapture, signIn), verifyEmailRecord(record, context));
  assert.throws(() => verifyEmailRecord({ ...provider, kind: signIn.kind, disposition: 'none' },
    { ...signIn, rendered: false, disposition: 'none' }));
  assert.throws(() => verifyEmailRecord({ ...signInCapture, type: 'provider-configuration' }, signIn));
  assert.throws(() => verifyEmailRecord({
    ...signInCapture, bodies: { ...signInCapture.bodies, 'text/plain': { present: true } },
  }, signIn));
});
