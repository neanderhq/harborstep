import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { change, deliver, invitationDelivery, saveEvidence } from '../lib/services.ts';
import { beginLogin, finishLogin, loginCallbackCookie, loginFailureTarget } from '../lib/identity.ts';
import { apply, projectFor, queueReminders, reconcileReminder, snapshot, taskFor } from '../lib/workflow.ts';
import { initializeTemplate } from '../.neander/seed.mjs';

const appOrigin = 'https://harborstep.example.test';
const issuer = 'https://oidc.example.test';
const lead = { email: 'lead@example.test', name: 'Lead', subject: 'lead', lead: true };
const former = 'former@example.test';
const current = 'current@example.test';
const longName = 'W'.repeat(120);
const project = {
  id: 'project', name: longName, contacts: { [former]: 'former', [current]: 'current' },
  tasks: [{ id: 'task', title: longName, milestone: 'Pilot', owner: 'customer', due: '2026-01-01',
    assignee: former, dependencies: [], comments: [], files: [] }],
};

function environment(t) {
  const values = {
    HARBORSTEP_ORIGIN: appOrigin, DATABASE_URL: 'postgresql://fixture.neon.tech/test',
    HARBORSTEP_MAIL_FROM: 'Harborstep <mail@example.test>', RESEND_API_KEY: 'test',
    HARBORSTEP_SESSION_SECRET: 'fictional-local-test-key-long-enough', HARBORSTEP_OIDC_ISSUER: issuer,
    HARBORSTEP_OIDC_CLIENT_ID: 'client', HARBORSTEP_OIDC_CLIENT_SECRET: 'test',
    NEANDER_STORAGE_BUCKET: 'fixture',
  };
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function mailFixture(t, workspace, { beforeSave, afterSave, send, storage } = {}) {
  environment(t);
  let revision = 0;
  let state = structuredClone(workspace);
  const accepted = new Map();
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'https://api.resend.com/emails') {
      const key = new Headers(options.headers).get('idempotency-key');
      requests.push({ key, body: options.body });
      const failure = await send?.(JSON.parse(options.body));
      if (failure) return failure;
      if (accepted.has(key) && accepted.get(key) !== options.body) return new Response(null, { status: 409 });
      accepted.set(key, options.body);
      return Response.json({ id: key });
    }
    if (storage && url !== 'https://api.neon.tech/sql') return storage(String(url), options);
    assert.equal(url, 'https://api.neon.tech/sql');
    const { query, params } = JSON.parse(options.body);
    if (query.startsWith('SELECT')) {
      return Response.json({ rows: [{ revision: String(revision), data: JSON.stringify(state), leads: JSON.stringify([lead]) }] });
    }
    const next = JSON.parse(params[0]);
    const failure = await beforeSave?.(next);
    if (failure) return failure;
    if (Number(params[1]) !== revision) return Response.json({ rows: [] });
    state = next;
    revision++;
    await afterSave?.(next);
    return Response.json({ rows: [{ id: '1' }] });
  });
  return { accepted, requests, workspace: () => state };
}

test('template initialization migrates before seeding and preserves edits on retry', async t => {
  environment(t);
  const migration = await readFile(new URL('../db/001_harborstep.sql', import.meta.url), 'utf8');
  let workspace;
  let revision = 0;
  const operations = [];
  let migrationAvailable = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.neon.tech/sql');
    const { query, params } = JSON.parse(options.body);
    if (query === migration) {
      operations.push('migrate');
      if (!migrationAvailable) return new Response(null, { status: 503 });
      workspace ??= { plans: [], projects: [], invites: [], mail: [] };
      return Response.json({ rows: [] });
    }
    assert.ok(workspace, 'Do not access workspace tables before migration.');
    if (query.startsWith('SELECT')) {
      operations.push('read');
      return Response.json({ rows: [{ revision: String(revision), data: JSON.stringify(workspace), leads: '[]' }] });
    }
    assert.match(query, /^UPDATE harborstep_workspace\b/);
    operations.push('seed');
    assert.equal(params[1], String(revision));
    workspace = JSON.parse(params[0]);
    revision++;
    return Response.json({ rows: [{ id: '1' }] });
  });

  await assert.rejects(initializeTemplate(), { status: 502 });
  assert.deepEqual(operations, ['migrate']);
  migrationAvailable = true;
  await initializeTemplate();
  assert.deepEqual(operations.slice(1), ['migrate', 'read', 'seed']);
  assert.deepEqual(workspace.plans.map(plan => plan.name), ['Pilot onboarding']);
  assert.deepEqual([workspace.projects, workspace.invites, workspace.mail], [[], [], []]);
  workspace.plans[0].name = 'Saved edit';
  const edited = structuredClone(workspace);
  await initializeTemplate();
  assert.deepEqual(workspace, edited);
});

test('an accepted reminder retries the identical provider body after a failed sent write and a rename', async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  queueReminders(state, [lead], new Date());
  let rejectSentWrite = true;
  const fixture = mailFixture(t, state, {
    beforeSave(next) {
      if (rejectSentWrite && next.mail.some(mail => mail.sent)) {
        rejectSentWrite = false;
        return new Response(null, { status: 502 });
      }
    },
  });
  assert.deepEqual(await deliver(), { sent: 0, failed: 1, remaining: 0 });
  await change((workspace, leads) => {
    const task = workspace.projects[0].tasks[0];
    apply(workspace, lead, { ...task, version: 0, action: 'edit-task', project: 'project', task: 'task', title: 'Renamed' }, leads);
  });
  assert.deepEqual(await deliver(), { sent: 1, failed: 0, remaining: 0 });
  assert.equal(fixture.requests.length, 2);
  assert.deepEqual(fixture.requests[1], fixture.requests[0]);
  assert.equal(fixture.accepted.size, 1);
  assert.ok(fixture.workspace().mail[0].sent);
  assert.equal(fixture.workspace().mail[0].payload, undefined);
});

test('a reassignment that commits during reminder preparation invalidates the former recipient', async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  queueReminders(state, [lead], new Date());
  let reassign = true;
  const fixture = mailFixture(t, state, {
    async beforeSave(next) {
      if (!reassign || !next.mail.some(mail => mail.payload)) return;
      reassign = false;
      await change((workspace, leads) => {
        const task = workspace.projects[0].tasks[0];
        apply(workspace, lead, { ...task, version: 0, action: 'edit-task', project: 'project', task: 'task', assignee: current }, leads);
        queueReminders(workspace, leads, new Date());
      });
    },
  });
  await deliver();
  assert.equal(fixture.requests.length, 0);
  assert.equal((await deliver()).sent, 1);
  assert.deepEqual(JSON.parse(fixture.requests[0].body).to, [current]);
});

test('reassignment after the reminder payload commits skips the former contact', async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  queueReminders(state, [lead], new Date());
  let reassign = true;
  const fixture = mailFixture(t, state, {
    async afterSave(next) {
      if (!reassign || !next.mail.some(mail => mail.payload)) return;
      reassign = false;
      await change((workspace, leads) => {
        const task = workspace.projects[0].tasks[0];
        apply(workspace, lead, { ...task, version: 0, action: 'edit-task', project: 'project', task: 'task', assignee: current }, leads);
      });
    },
  });
  await deliver();
  assert.equal(fixture.requests.length, 0);
  await change((workspace, leads) => queueReminders(workspace, leads, new Date()));
  assert.equal((await deliver()).sent, 1);
  assert.deepEqual(JSON.parse(fixture.requests[0].body).to, [current]);
});

test('invitation sender wraps long names and reminder payloads keep task details behind sign-in', async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  const invitation = apply(state, lead, { action: 'invite', project: 'project', email: 'new@example.test' }, [lead]);
  queueReminders(state, [lead], new Date());
  const fixture = mailFixture(t, state);
  assert.equal((await deliver()).sent, 2);
  for (const request of fixture.requests) {
    const { html, text, subject } = JSON.parse(request.body);
    assert.match(html, /overflow-wrap:anywhere/);
    if (request.key.endsWith(invitation)) {
      assert.match(html, /W{16}<wbr>W/);
      assert.ok(!html.includes(longName));
      assert.ok(html.replaceAll('<wbr>', '').includes(longName));
      assert.ok(text.includes(longName));
      assert.match(html, /href="[^"]+invite=/);
      assert.match(html, />Open invitation<\/a>/);
    } else {
      assert.ok(html.replaceAll('<wbr>', '').includes(`An assigned task in ${longName}`));
      assert.ok(text.includes(`An assigned task in ${longName}`));
      assert.ok(subject.endsWith(longName));
      assert.match(html, /href="[^"]+project=project&amp;task=task/);
    }
  }
});

test('outbound payloads match HTML and text destinations and escape project content', async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  const name = 'Cèdre 契約 <img src=x> & ' + '界'.repeat(60);
  state.projects[0].name = name;
  const recipient = 'new@example.test';
  apply(state, lead, { action: 'invite', project: 'project', email: recipient }, [lead]);
  const token = state.mail[0].token;
  queueReminders(state, [lead], new Date());
  const fixture = mailFixture(t, state);
  assert.equal((await deliver()).sent, 2);
  for (const { body } of fixture.requests) {
    const { from, to, subject, html, text } = JSON.parse(body);
    const invitation = to[0] === recipient;
    assert.deepEqual(to, [invitation ? recipient : former]);
    assert.equal(from, 'Harborstep <mail@example.test>');
    assert.match(subject, /^Harborstep · .+/);
    const label = invitation ? 'Open invitation' : 'Open task';
    const target = new URL('/', appOrigin);
    target.search = invitation ? new URLSearchParams({ invite: token }) : new URLSearchParams({ project: 'project', task: 'task' });
    assert.ok(text.includes(label + ': ' + target.href));
    assert.ok(html.includes('href="' + target.href.replaceAll('&', '&amp;') + '">' + label + '</a>'));
    assert.ok(!html.includes('<img src=x>'));
    assert.ok(text.includes(name));
    assert.match(html.replaceAll('<wbr>', ''), /Cèdre 契約 &lt;img src=x&gt; &amp; 界/);
  }
});

test('an expired delivered invitation gets a numbered replacement with matching HTML and text links', async t => {
  const fixture = mailFixture(t, { plans: [], projects: [structuredClone(project)], invites: [], mail: [] });
  const recipient = { email: 'new@example.test', name: 'New contact', subject: 'new', lead: false };
  const start = new Date();
  const first = await change(state => apply(state, lead, {
    action: 'invite', project: 'project', email: recipient.email,
  }, [lead], start));
  const firstToken = fixture.workspace().mail[0].token;
  assert.equal(await invitationDelivery(first), 'accepted');
  const afterExpiry = new Date(start.getTime() + 7 * 86_400_000 + 1);
  assert.throws(() => apply(fixture.workspace(), recipient, { action: 'redeem', token: firstToken }, [lead], afterExpiry),
    { status: 410 });
  await change(state => { state.invites[0].expires = new Date(start.getTime() - 1).toISOString(); });

  const replacement = await change(state => apply(state, lead, {
    action: 'invite', project: 'project', email: recipient.email,
  }, [lead]));
  const replacementToken = fixture.workspace().mail.find(mail => mail.id === replacement).token;
  assert.notEqual(replacementToken, firstToken);
  assert.equal(await invitationDelivery(replacement), 'accepted');
  assert.equal(fixture.requests.length, 2);
  const payload = JSON.parse(fixture.requests[1].body);
  const destination = new URL('/', appOrigin);
  destination.searchParams.set('invite', replacementToken);
  assert.deepEqual(payload.to, [recipient.email]);
  assert.equal(payload.from, 'Harborstep <mail@example.test>');
  assert.equal(payload.subject, `Harborstep · Updated onboarding invitation 1 for ${longName}`);
  assert.ok(payload.text.includes('Open invitation: ' + destination.href));
  assert.ok(payload.html.includes(`href="${destination.href}">Open invitation</a>`));
  assert.equal(await change(state => apply(state, recipient, { action: 'redeem', token: replacementToken }, [lead])),
    'project');
});

test('reminders distinguish two projects for the same recipient while task access follows reassignment', async t => {
  const cedar = { ...structuredClone(project), name: 'Cedar Tools' };
  const vale = { ...structuredClone(project), id: 'vale', name: 'Vale Studio' };
  const state = { plans: [], projects: [cedar, vale], invites: [], mail: [] };
  queueReminders(state, [lead], new Date());
  const fixture = mailFixture(t, state);
  assert.equal((await deliver()).sent, 2);
  for (const [index, item] of [cedar, vale].entries()) {
    const { to, subject, text, html } = JSON.parse(fixture.requests[index].body);
    const url = new URL('/?project=' + item.id + '&task=task', appOrigin);
    assert.deepEqual(to, [former]);
    for (const part of [subject, text, html]) {
      assert.ok(part.includes(item.name));
      assert.ok(!part.includes(longName));
    }
    assert.ok(text.includes(url.href));
    assert.ok(html.includes(url.href.replace('&', '&amp;')));
  }
  await change((workspace, leads) => {
    const task = workspace.projects[0].tasks[0];
    apply(workspace, lead, { ...task, version: 0, action: 'edit-task', project: cedar.id, task: task.id, assignee: current }, leads);
  });
  const actor = { email: former, subject: 'former', lead: false };
  const saved = fixture.workspace();
  assert.throws(() => taskFor(projectFor(saved, actor, cedar.id), actor, 'task'), { status: 404 });
  assert.equal(taskFor(projectFor(saved, actor, vale.id), actor, 'task').id, 'task');
});

test('reassignment waits for a claimed reminder to finish its provider handoff', async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  queueReminders(state, [lead], new Date());
  const atProvider = Promise.withResolvers();
  const release = Promise.withResolvers();
  const fixture = mailFixture(t, state, {
    async send(payload) {
      if (payload.to[0] !== former) return;
      atProvider.resolve(payload);
      await release.promise;
    },
  });
  const reassign = () => change((workspace, leads) => {
    const task = workspace.projects[0].tasks[0];
    apply(workspace, lead, { ...task, version: 0, action: 'edit-task', project: 'project', task: 'task', assignee: current }, leads);
  });
  const delivery = deliver();
  try {
    const payload = await Promise.race([
      atProvider.promise, delivery.then(() => assert.fail('Reminder did not reach the provider')),
    ]);
    await assert.rejects(reassign(), { status: 409, message: /reminder is being sent/ });
    assert.equal(fixture.workspace().projects[0].tasks[0].assignee, former);
    assert.equal(fixture.accepted.size, 0);
    assert.equal((await deliver()).sent, 0);
    assert.ok(payload.subject.includes(longName));
  } finally {
    release.resolve();
    assert.equal((await delivery).sent, 1);
  }
  await reassign();
  await change((workspace, leads) => queueReminders(workspace, leads, new Date()));
  assert.equal((await deliver()).sent, 1);
  assert.equal((await deliver()).sent, 0);
  assert.deepEqual(fixture.requests.map(item => JSON.parse(item.body).to[0]), [former, current]);
});

test('a timed-out provider handoff fences reassignment until acceptance is reconciled by the same key', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-01T12:00:00Z') });
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  queueReminders(state, [lead], new Date());
  const lateAcceptance = Promise.withResolvers();
  let providerAcceptance;
  let first = true;
  let rejectRetry = true;
  const fixture = mailFixture(t, state, {
    send(payload) {
      if (payload.to[0] !== former) return;
      if (!first) {
        if (rejectRetry) return new Response(null, { status: 422 });
        return;
      }
      first = false;
      const { key, body } = fixture.requests.at(-1);
      providerAcceptance = lateAcceptance.promise.then(() => fixture.accepted.set(key, body));
      throw new DOMException('Local request timed out', 'TimeoutError');
    },
  });
  const reassign = () => change((workspace, leads) => {
    const task = workspace.projects[0].tasks[0];
    apply(workspace, lead, { ...task, version: 0, action: 'edit-task', project: 'project', task: 'task', assignee: current }, leads);
  });
  assert.equal((await deliver()).failed, 1);
  t.mock.timers.tick(61_000);
  assert.equal(fixture.accepted.size, 0);
  await assert.rejects(reassign(), { status: 409, message: /delivery is unconfirmed/ });
  assert.equal((await deliver()).failed, 1);
  await assert.rejects(reassign(), { status: 409, message: /delivery is unconfirmed/ });
  rejectRetry = false;
  lateAcceptance.resolve();
  await providerAcceptance;
  assert.equal((await deliver()).sent, 1);
  assert.deepEqual(fixture.requests[0], fixture.requests[1]);
  assert.deepEqual(fixture.requests[0], fixture.requests[2]);
  await reassign();
  for (let tick = 0; tick < 2; tick++) {
    await change((workspace, leads) => queueReminders(workspace, leads, new Date()));
    assert.equal((await deliver()).sent, 1 - tick);
  }
  assert.deepEqual([...fixture.accepted.values()].map(body => JSON.parse(body).to[0]), [former, current]);
});

test('an accepted previous-day reminder keeps its key past the queue cutoff when the sent write fails', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-01T12:00:00Z') });
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  queueReminders(state, [lead], new Date());
  let failSentWrite = true;
  const fixture = mailFixture(t, state, {
    beforeSave(next) {
      if (failSentWrite && next.mail.some(mail => mail.sent)) {
        failSentWrite = false;
        return new Response(null, { status: 502 });
      }
    },
  });
  t.mock.timers.tick(23 * 3_600_000 - 60_000);
  assert.equal((await deliver()).failed, 1);
  assert.equal(fixture.accepted.size, 1);
  t.mock.timers.tick(2 * 60_000);
  for (let tick = 0; tick < 2; tick++) {
    await change((workspace, leads) => queueReminders(workspace, leads, new Date()));
    assert.equal((await deliver()).sent, 1 - tick);
  }
  assert.equal(fixture.requests.length, 2);
  assert.deepEqual(fixture.requests[0], fixture.requests[1]);
  assert.equal(fixture.accepted.size, 1);
});

test('an unresolved reminder past the provider retry window retains the fence without sending under a new key', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-01T12:00:00Z') });
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  queueReminders(state, [lead], new Date());
  const lateAcceptance = Promise.withResolvers();
  let providerAcceptance;
  const fixture = mailFixture(t, state, {
    send(payload) {
      if (payload.to[0] !== former) return;
      const { key, body } = fixture.requests.at(-1);
      providerAcceptance = lateAcceptance.promise.then(() => fixture.accepted.set(key, body));
      throw new DOMException('Local request timed out', 'TimeoutError');
    },
  });
  assert.equal((await deliver()).failed, 1);
  const mailId = fixture.workspace().mail[0].id;
  await assert.rejects(change(workspace => reconcileReminder(workspace, mailId, 'not-accepted', 'provider-case')), { status: 409 });
  t.mock.timers.tick(8 * 24 * 3_600_000);
  await change((workspace, leads) => queueReminders(workspace, leads, new Date()));
  assert.deepEqual(await deliver(), { sent: 0, failed: 0, remaining: 0, unconfirmed: 1 });
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.workspace().mail.length, 1);
  await assert.rejects(change((workspace, leads) => {
    const task = workspace.projects[0].tasks[0];
    apply(workspace, lead, { ...task, version: 0, action: 'edit-task', project: 'project', task: 'task', assignee: current }, leads);
  }), { status: 409, message: /delivery is unconfirmed/ });
  const acceptedAt = new Date().toISOString();
  lateAcceptance.resolve();
  await providerAcceptance;
  assert.deepEqual(await deliver(), { sent: 0, failed: 0, remaining: 0, unconfirmed: 1 });
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.accepted.size, 1);
  await assert.rejects(change(workspace => reconcileReminder(workspace, mailId, 'accepted', 'provider-case', 'invalid')), { status: 400 });
  await change(workspace => reconcileReminder(workspace, mailId, 'accepted', 'provider-case', acceptedAt));
  await change(workspace => reconcileReminder(workspace, mailId, 'accepted', 'provider-case', acceptedAt));
  await assert.rejects(change(workspace => reconcileReminder(workspace, mailId, 'not-accepted', 'different-case')), { status: 409 });
  assert.equal(fixture.workspace().mail[0].sent, acceptedAt);
  await change((workspace, leads) => queueReminders(workspace, leads, new Date()));
  assert.deepEqual(await deliver(), { sent: 0, failed: 0, remaining: 0 });
  await change((workspace, leads) => {
    const [task] = workspace.projects[0].tasks;
    apply(workspace, lead, { ...task, version: 0, action: 'edit-task', project: 'project', task: 'task', assignee: current }, leads);
    queueReminders(workspace, leads, new Date());
  });
  assert.deepEqual(await deliver(), { sent: 1, failed: 0, remaining: 0 });
  await change((workspace, leads) => queueReminders(workspace, leads, new Date()));
  assert.deepEqual(await deliver(), { sent: 0, failed: 0, remaining: 0 });
  assert.equal(fixture.requests.length, 2);
  assert.deepEqual([...fixture.accepted.values()].map(body => JSON.parse(body).to[0]), [former, current]);
});

test('confirmed nonacceptance after the retry cutoff frees reassignment without replaying the retired key', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-01T12:00:00Z') });
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  queueReminders(state, [lead], new Date());
  const mailId = state.mail[0].id;
  const fixture = mailFixture(t, state, {
    send(payload) {
      if (payload.to[0] === former) throw new DOMException('Local request timed out', 'TimeoutError');
    },
  });
  assert.equal((await deliver()).failed, 1);
  t.mock.timers.tick(24 * 3_600_000);
  await assert.rejects(change((workspace, leads) => {
    const [task] = workspace.projects[0].tasks;
    apply(workspace, lead, { ...task, version: 0, action: 'edit-task', project: 'project', task: 'task', assignee: current }, leads);
  }), { status: 409 });
  await change(workspace => reconcileReminder(workspace, mailId, 'not-accepted', 'provider-case'));
  await change(workspace => reconcileReminder(workspace, mailId, 'not-accepted', 'provider-case'));
  await change((workspace, leads) => {
    const [task] = workspace.projects[0].tasks;
    apply(workspace, lead, { ...task, version: 0, action: 'edit-task', project: 'project', task: 'task', assignee: current }, leads);
    queueReminders(workspace, leads, new Date());
  });
  assert.deepEqual(await deliver(), { sent: 1, failed: 0, remaining: 0 });
  await change((workspace, leads) => queueReminders(workspace, leads, new Date()));
  assert.deepEqual(await deliver(), { sent: 0, failed: 0, remaining: 0 });
  assert.equal(fixture.workspace().mail.find(row => row.id === mailId).reminderResolution.outcome, 'not-accepted');
  assert.equal(fixture.requests.filter(request => request.key === 'harborstep-' + mailId).length, 1);
  assert.deepEqual([...fixture.accepted.values()].map(body => JSON.parse(body).to[0]), [current]);
});

test('a confirmed initial provider rejection lets the lead reassign and notify only the new owner', async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  queueReminders(state, [lead], new Date());
  const fixture = mailFixture(t, state, {
    send(payload) { if (payload.to[0] === former) return new Response(null, { status: 422 }); },
  });
  assert.equal((await deliver()).failed, 1);
  assert.equal(fixture.workspace().mail[0].reminderAttemptedAt, undefined);
  await change((workspace, leads) => {
    const [task] = workspace.projects[0].tasks;
    apply(workspace, lead, { ...task, version: 0, action: 'edit-task', project: 'project', task: 'task', assignee: current }, leads);
    queueReminders(workspace, leads, new Date());
  });
  assert.deepEqual(await deliver(), { sent: 1, failed: 0, remaining: 0 });
  assert.deepEqual(await deliver(), { sent: 0, failed: 0, remaining: 0 });
  assert.deepEqual([...fixture.accepted.values()].map(body => JSON.parse(body).to[0]), [current]);
});

test('ineligible attempted reminders leave room for an eligible recipient in the next tick', async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  state.projects[0].tasks = Array.from({ length: 21 }, (_, index) => ({
    ...structuredClone(project.tasks[0]), id: 'task-' + index, assignee: index === 20 ? current : former,
  }));
  queueReminders(state, [lead], new Date());
  const fixture = mailFixture(t, state, {
    send(payload) { if (payload.to[0] === former) throw new DOMException('Local request timed out', 'TimeoutError'); },
  });
  assert.deepEqual(await deliver(), { sent: 0, failed: 20, remaining: 1 });
  await change(workspace => {
    const tasks = workspace.projects[0].tasks;
    for (const [index, task] of tasks.slice(0, 20).entries()) {
      if (index % 2) task.completedAt = new Date().toISOString();
      else task.due = '9999-01-01';
    }
    // Keep the ineligible handoffs ahead of the eligible item in the persisted queue.
    workspace.mail.push(workspace.mail.shift());
  });
  assert.equal(fixture.workspace().mail.at(-1).to, current);
  assert.deepEqual(await deliver(), { sent: 1, failed: 0, remaining: 0, unconfirmed: 20 });
  assert.deepEqual(await deliver(), { sent: 0, failed: 0, remaining: 0, unconfirmed: 20 });
  assert.equal(fixture.requests.length, 21);
  assert.deepEqual([...fixture.accepted.values()].map(body => JSON.parse(body).to[0]), [current]);
});

test('a queued reminder retries across midnight without sending the next daily reminder early', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-01T23:55:00Z') });
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  queueReminders(state, [lead], new Date());
  let reject = true;
  const fixture = mailFixture(t, state, {
    send() { if (reject) return new Response(null, { status: 502 }); },
  });
  assert.equal((await deliver()).failed, 1);
  reject = false;
  t.mock.timers.tick(10 * 60_000);
  for (let tick = 0; tick < 2; tick++) {
    await change((workspace, leads) => queueReminders(workspace, leads, new Date()));
    assert.deepEqual(await deliver(), { sent: 1 - tick, failed: 0, remaining: 0 });
  }
  assert.equal(fixture.accepted.size, 1);
  assert.equal(fixture.requests.length, 2);
  assert.deepEqual(fixture.requests[0], fixture.requests[1]);
});

test('a failed queue rotation leaves the failed send pending and the batch attempts later recipients', async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  for (const email of [former, current]) {
    state.mail.push({ id: email, kind: 'reminder', to: email, project: 'project', task: email, created: new Date().toISOString() });
  }
  state.projects[0].tasks = [former, current].map(email => ({ ...project.tasks[0], id: email, assignee: email }));
  let rotateFailed = false;
  const fixture = mailFixture(t, state, {
    send(payload) { if (payload.to[0] === former) return new Response(null, { status: 502 }); },
    beforeSave(next) {
      if (next.mail.at(-1).to === former) {
        rotateFailed = true;
        return new Response(null, { status: 502 });
      }
    },
  });
  assert.deepEqual(await deliver(), { sent: 1, failed: 1, remaining: 0 });
  assert.equal(rotateFailed, true);
  assert.deepEqual(fixture.requests.map(request => JSON.parse(request.body).to[0]), [former, current]);
  assert.ok(!fixture.workspace().mail[0].sent);
});

test('after a 23-hour outage the invitation is visible to the lead for resend and a fresh invitation sends', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-01T12:00:00Z') });
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  const email = 'new@example.test';
  const input = { action: 'invite', project: 'project', email };
  apply(state, lead, input, [lead]);
  let reject = true;
  const fixture = mailFixture(t, state, {
    send() { if (reject) return new Response(null, { status: 502 }); },
  });
  assert.equal((await deliver()).failed, 1);
  assert.deepEqual(snapshot(fixture.workspace(), lead, [lead]).projects[0].failedInvitations, []);
  t.mock.timers.tick(23 * 3_600_000 + 1);
  reject = false;
  await change((workspace, leads) => queueReminders(workspace, leads, new Date()));
  await deliver();
  assert.deepEqual(snapshot(fixture.workspace(), lead, [lead]).projects[0].failedInvitations, [email]);
  assert.deepEqual(snapshot(fixture.workspace(), { email: former, subject: 'former' }, [lead]).projects[0].failedInvitations, []);
  const replacement = await change((workspace, leads) => apply(workspace, lead, input, leads));
  assert.equal((await deliver(1, replacement)).sent, 1);
  assert.deepEqual(snapshot(fixture.workspace(), lead, [lead]).projects[0].failedInvitations, []);
});

test('an invitation replaced during provider acceptance reports supersession and labels the working link', async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  const atProvider = Promise.withResolvers();
  const release = Promise.withResolvers();
  const fixture = mailFixture(t, state, {
    async send(payload) {
      if (payload.subject === `Harborstep · Your onboarding invitation for ${longName}`) {
        atProvider.resolve();
        await release.promise;
      }
    },
  });
  const recipient = { email: 'new@example.test', subject: 'new' };
  const submit = (actor, inviteKey) => change((workspace, leads) => apply(workspace, actor, {
    action: 'invite', project: 'project', email: recipient.email, inviteKey,
  }, leads));
  const firstId = await submit(lead, 'first');
  const firstToken = fixture.workspace().mail[0].token;
  const firstDelivery = invitationDelivery(firstId);
  await Promise.race([atProvider.promise, firstDelivery.then(() => assert.fail('First delivery did not reach the provider'))]);
  let secondToken;
  try {
    const secondId = await submit({ ...lead, subject: 'second-lead', email: 'second-lead@example.test' }, 'second');
    secondToken = fixture.workspace().mail.find(item => item.id === secondId).token;
    assert.equal(await invitationDelivery(secondId), 'accepted');
  } finally {
    release.resolve();
    assert.equal(await firstDelivery, 'superseded');
  }
  assert.deepEqual([...fixture.accepted.values()].map(body => JSON.parse(body).subject), [
    `Harborstep · Updated onboarding invitation 1 for ${longName}`, `Harborstep · Your onboarding invitation for ${longName}`,
  ]);
  const replacement = JSON.parse([...fixture.accepted.values()][0]);
  assert.match(replacement.text, new RegExp('invite=' + secondToken));
  assert.match(replacement.html, new RegExp('invite=' + secondToken));
  await assert.rejects(change((workspace, leads) => apply(workspace, recipient, { action: 'redeem', token: firstToken }, leads)), { status: 410 });
  assert.equal(await change((workspace, leads) => apply(workspace, recipient, { action: 'redeem', token: secondToken }, leads)), 'project');
});

test('invitation update numbers survive expiry, unrelated invitations and mail pruning', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-01T12:00:00Z') });
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  const fixture = mailFixture(t, state);
  const recipient = { email: 'new@example.test', subject: 'new' };
  const invite = email => change((workspace, leads) => apply(workspace, lead, {
    action: 'invite', project: 'project', email,
  }, leads));
  const tokenFor = id => fixture.workspace().mail.find(mail => mail.id === id).token;
  assert.equal(await invitationDelivery(await invite(recipient.email)), 'accepted');
  const replacement = await invite(recipient.email);
  const expiredToken = tokenFor(replacement);
  assert.equal(await invitationDelivery(replacement), 'accepted');
  assert.match(JSON.parse(fixture.requests.at(-1).body).subject, /invitation 1 for /);

  t.mock.timers.tick(8 * 86_400_000);
  await invite('unrelated@example.test');
  await change((workspace, leads) => queueReminders(workspace, leads, new Date()));
  assert.equal(fixture.workspace().mail.some(mail => mail.id === replacement), false);
  const fresh = await invite(recipient.email);
  const freshToken = tokenFor(fresh);
  assert.equal(await invitationDelivery(fresh), 'accepted');
  const message = JSON.parse(fixture.requests.at(-1).body);
  assert.match(message.subject, /invitation 2 for /);
  for (const body of [message.text, message.html]) {
    assert.ok(body.replaceAll('<wbr>', '').includes(`For ${longName}, use the invitation with the highest update number`));
    assert.ok(body.includes('invite=' + freshToken));
  }
  const redeem = token => change((workspace, leads) => apply(workspace, recipient, { action: 'redeem', token }, leads));
  await assert.rejects(redeem(expiredToken), { status: 410 });
  assert.equal(await redeem(freshToken), 'project');
});

test('replacement emails distinguish two projects with different update numbers for the same recipient', async t => {
  const cedar = { ...structuredClone(project), name: 'Cedar Tools' };
  const vale = { ...structuredClone(project), id: 'vale', name: 'Vale Studio' };
  const fixture = mailFixture(t, { plans: [], projects: [cedar, vale], invites: [], mail: [] });
  const recipient = { email: 'new@example.test', subject: 'new' };
  const send = async project => {
    const id = await change((workspace, leads) => apply(workspace, lead, {
      action: 'invite', project: project.id, email: recipient.email,
    }, leads));
    const token = fixture.workspace().mail.find(mail => mail.id === id).token;
    assert.equal(await invitationDelivery(id), 'accepted');
    return { token, ...JSON.parse(fixture.requests.at(-1).body) };
  };
  const obsolete = [await send(cedar), await send(vale)];
  await send(cedar);
  for (const [project, update] of [[cedar, 2], [vale, 1]]) {
    const { token, subject, to, html, text } = await send(project);
    assert.equal(subject, `Harborstep · Updated onboarding invitation ${update} for ${project.name}`);
    assert.deepEqual(to, [recipient.email]);
    for (const body of [html, text]) {
      assert.ok(body.replaceAll('<wbr>', '').includes(project.name));
      assert.ok(body.includes(`For ${project.name}, use the invitation with the highest update number.`));
      assert.ok(body.includes('ask this project’s lead for a new invitation'));
      assert.ok(body.includes(`${appOrigin}/?invite=${token}`));
    }
    assert.equal(await change((workspace, leads) => apply(workspace, recipient, { action: 'redeem', token }, leads)), project.id);
  }
  for (const { token } of obsolete) {
    await assert.rejects(change((workspace, leads) => apply(workspace, recipient, { action: 'redeem', token }, leads)), { status: 410 });
  }
});

test('provider acceptance is superseded if replacement commits before reading the response status', async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  const input = { action: 'invite', project: 'project', email: 'new@example.test' };
  const firstId = apply(state, lead, input, [lead]);
  let replaced = false;
  const fixture = mailFixture(t, state, {
    async afterSave(next) {
      if (replaced || !next.mail.some(item => item.id === firstId && item.sent)) return;
      replaced = true;
      await change((workspace, leads) => apply(workspace, lead, input, leads));
    },
  });
  assert.equal(await invitationDelivery(firstId), 'superseded');
  assert.ok(fixture.workspace().mail.find(item => item.id === firstId).sent);
  assert.equal(fixture.accepted.size, 1);
});

test('retry after provider acceptance and a lost invite response preserves the original redeemable link', async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  const fixture = mailFixture(t, state);
  const actor = { email: 'new@example.test', subject: 'new' };
  const input = { action: 'invite', inviteKey: 'form-1', email: actor.email, project: 'project' };
  const submit = () => change((workspace, leads) => apply(workspace, lead, input, leads));
  const message = await submit();
  const token = fixture.workspace().mail[0].token;
  assert.equal((await deliver(1, message)).sent, 1);
  assert.equal(await submit(), message);
  assert.equal((await deliver(1, message)).sent, 0);
  assert.equal(fixture.requests.length, 1);
  assert.equal(await change((workspace, leads) => apply(workspace, actor, { action: 'redeem', token }, leads)), 'project');
});

test('evidence retry after a committed save returns the original attachment and object', async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  const objects = new Map();
  let writes = 0;
  const fixture = mailFixture(t, state, {
    storage(url, options) {
      if (url.startsWith('http://metadata.google.internal/')) return Response.json({ access_token: 'fixture', expires_in: 3600 });
      const target = new URL(url);
      assert.equal(target.hostname, 'storage.googleapis.com');
      assert.equal(target.pathname, '/upload/storage/v1/b/fixture/o');
      assert.equal(target.searchParams.get('ifGenerationMatch'), '0');
      writes++;
      objects.set(target.searchParams.get('name'), options.body);
      return Response.json({});
    },
  });
  const submit = () => saveEvidence('project', 'task', () => lead, 'approval.txt', new Uint8Array([1, 2, 3]), 'customer', 'selection');
  const saved = await submit();
  assert.equal(await submit(), saved);
  assert.equal(writes, 1);
  assert.equal(objects.size, 1);
  assert.deepEqual(fixture.workspace().projects[0].tasks[0].files.map(item => item.id), [saved]);
});

test('cancelled and timed-out sign-in retain authenticated return destinations for a successful retry', async t => {
  environment(t);
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === issuer + '/.well-known/openid-configuration') return Response.json({
      issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token', userinfo_endpoint: issuer + '/user',
    });
    if (url === issuer + '/token') return Response.json({ access_token: 'test' });
    assert.equal(url, issuer + '/user');
    return Response.json({ sub: 'new', email: 'new@example.test', email_verified: true });
  });
  const originalTime = Date.now();
  const clock = t.mock.method(Date, 'now', () => originalTime);
  for (const destination of [{ invite: 'private_link' }, { project: 'project', task: 'task' }]) {
    for (const timedOut of [false, true]) {
      const start = await beginLogin(new URLSearchParams(destination));
      const oldCallback = new URLSearchParams({
        state: start.redirect.searchParams.get('state'),
        ...(timedOut ? { code: 'test' } : { error: 'access_denied' }),
      });
      if (timedOut) clock.mock.mockImplementation(() => originalTime + 601_000);
      await assert.rejects(finishLogin(oldCallback, start.cookie), /Sign-in expired/);
      const failure = loginFailureTarget(oldCallback, start.cookie, true);
      assert.deepEqual(Object.fromEntries(failure.searchParams), { signin: 'failed', ...destination });
      assert.equal(failure.origin, appOrigin);
      assert.equal(loginFailureTarget(new URLSearchParams({ state: 'mismatch', ...destination }), start.cookie, true)
        .search, '?signin=failed');
      const retry = await beginLogin(failure.searchParams);
      const result = await finishLogin(new URLSearchParams({ code: 'test', state: retry.redirect.searchParams.get('state') }), retry.cookie);
      for (const [key, value] of Object.entries(destination)) assert.equal(result[key], value);
      clock.mock.mockImplementation(() => originalTime);
    }
  }
  const switchLogin = await beginLogin(new URLSearchParams({ invite: 'private_link', switch: '1' }));
  assert.equal(switchLogin.redirect.searchParams.get('prompt'), 'select_account');

  const destinations = [{ invite: 'private_link' }, { project: 'project', task: 'task' }];
  for (const order of [[0, 1], [1, 0]]) {
    for (const cancel of [false, true]) {
      const jar = new Map();
      const attempts = [];
      for (const destination of destinations) {
        const attempt = await beginLogin(new URLSearchParams(destination));
        jar.set(attempt.cookieName, attempt.cookie);
        attempts.push(attempt);
      }
      assert.equal(jar.size, 2);
      for (const index of order) {
        const callback = new URLSearchParams({ state: attempts[index].redirect.searchParams.get('state') });
        const { name, value } = loginCallbackCookie(callback, name => jar.get(name));
        if (cancel && index === order[0]) {
          callback.set('error', 'access_denied');
          await assert.rejects(finishLogin(callback, value));
          const retry = loginFailureTarget(callback, value, true);
          assert.deepEqual(Object.fromEntries(retry.searchParams), { signin: 'failed', ...destinations[index] });
        } else {
          callback.set('code', 'test');
          const result = await finishLogin(callback, value);
          for (const [key, value] of Object.entries(destinations[index])) assert.equal(result[key], value);
        }
        jar.delete(name);
      }
      assert.equal(jar.size, 0);
    }
  }
});
