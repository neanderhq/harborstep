import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { CreateScheduleCommand, SchedulerClient } from '@aws-sdk/client-scheduler';
import { change, deliver, invitationDelivery, reclaimEvidence } from '../lib/services.ts';
import { destination, redeemSignInLink, sendSignInLink, session, sessionValue } from '../lib/identity.ts';
import { readSignInLink } from '../lib/sign-in-link.ts';
import { ensureReminderSchedule, runReminders, schedulerAuthorization } from '../lib/reminders.ts';
import { handler } from '../lambda/reminders.mjs';
import { apply, commentPageSize, digest, projectFor, queueReminders, reconcileReminder, seedTemplate, sharedCommentLimit, sharedEvidenceLimit, snapshot, taskCommentLimit, taskEvidenceLimit, taskFor } from '../lib/workflow.ts';

const appOrigin = 'https://harborstep.example.test';
const { Bucket, File } = createRequire(import.meta.url)('@google-cloud/storage');
const identityOrigin = 'https://identitytoolkit.googleapis.com';
const runtimeOrigin = 'https://platform.example.test';
const publisherEndpoint = runtimeOrigin + '/cloud/auth/first-publisher';
const lead = { email: 'lead@example.test', name: 'Lead', subject: 'lead', lead: true };
const former = 'former@example.test';
const current = 'current@example.test';
const longName = 'W'.repeat(120);
const project = {
  id: 'project', name: longName, contacts: { [former]: 'former', [current]: 'current' },
  tasks: [{ id: 'task', title: longName, milestone: 'Pilot', owner: 'customer', due: '2026-01-01',
    assignee: former, dependencies: [], comments: [], files: [] }],
};

async function workspaceRoute() {
  // Use the real Next request and response classes and collect the framework's after callbacks.
  const next = import.meta.resolve('next/server.js');
  const fixture = 'data:text/javascript,' + encodeURIComponent(`
    import next from ${JSON.stringify(next)};
    export const { NextRequest, NextResponse } = next;
    export const afterTasks = [];
    export const after = task => afterTasks.push(task);
  `);
  const routePath = fileURLToPath(new URL('../app/api/workspace/[[...path]]/route.ts', import.meta.url));
  const hooks = registerHooks({
    resolve(specifier, context, resolve) {
      // Node can normalize the brackets in the catch-all route's file URL.
      if (context.parentURL?.startsWith('file:') && fileURLToPath(context.parentURL) === routePath) {
        if (specifier === 'next/server') return { url: fixture, shortCircuit: true };
        if (specifier.startsWith('.')) return resolve(specifier + '.ts', context);
      }
      return resolve(specifier, context);
    },
  });
  try {
    const { GET, POST } = await import(pathToFileURL(routePath).href);
    const { NextRequest, afterTasks } = await import(fixture);
    const call = async (path, { query = '', actor, headers, data, rawBody } = {}) => {
      const post = data !== undefined || rawBody !== undefined;
      const request = new NextRequest(appOrigin + '/api/workspace/' + path + query, {
        method: post ? 'POST' : 'GET',
        headers: { Origin: appOrigin, ...(actor && { Cookie: '__Host-harborstep=' + await sessionValue(actor) }), ...headers },
        body: rawBody ?? (data === undefined ? undefined : JSON.stringify(data)),
      });
      return (post ? POST : GET)(request, { params: Promise.resolve({ path: path ? path.split('/') : [] }) });
    };
    return { call, afterTasks };
  } finally {
    hooks.deregister();
  }
}

function environment(t) {
  const values = {
    HARBORSTEP_ORIGIN: appOrigin, DATABASE_URL: 'postgresql://127.0.0.1:5432/test',
    NEANDER_EMAIL_FROM: 'Harborstep <mail@example.test>', AWS_SES_CONFIGURATION_SET: 'harborstep-fixture',
    AWS_REGION: 'us-east-1', AWS_ACCESS_KEY_ID: 'fixture', AWS_SECRET_ACCESS_KEY: 'fictional-fixture-secret',
    AWS_SCHEDULER_GROUP: 'fixture', AWS_SCHEDULER_EXECUTION_ROLE_ARN: 'arn:aws:iam::123456789012:role/fixture',
    NEANDER_PUBLISHED_RUNTIME_SCHEDULING: '', NEANDER_PREVIEW_SCHEDULER_SOCKET: '',
    HARBORSTEP_REMINDER_FUNCTION_ARN: 'arn:aws:lambda:us-east-1:123456789012:function:fixture',
    HARBORSTEP_SESSION_SECRET: 'fictional-local-test-key-long-enough',
    NEANDER_AUTH_PROJECT_ID: 'fixture', NEANDER_AUTH_TENANT_ID: 'fixture-tenant', NEANDER_AUTH_API_KEY: 'fixture',
    NEANDER_AUTH_FIRST_PUBLISHER_URL: '', NEANDER_AUTH_CREDENTIAL_MODE: '', NEANDER_PUBLISHED_RUNTIME_URL: '',
    NEANDER_PREVIEW_ACCOUNT_LINK_HELPER: '',
    TRUSTED_CLIENT_IP_HEADER: '',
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

function publisherMount(t, callbacks) {
  const directory = mkdtempSync(join(tmpdir(), 'harborstep-publisher-'));
  const helper = join(directory, 'publisher.cjs');
  const symbol = Symbol.for('harborstep.publisherFixture');
  globalThis[symbol] = callbacks;
  writeFileSync(helper, `
    const fixture = Symbol.for('harborstep.publisherFixture');
    exports.requestFirstPublisher = () => globalThis[fixture].requestFirstPublisher();
    exports.requestPreviewOwner = () => globalThis[fixture].requestPreviewOwner();
  `);
  const hooks = registerHooks({
    resolve(specifier, context, resolve) {
      if (specifier === '/run/secrets/publisher.cjs') {
        if (callbacks.unavailable) throw new Error('Fixture mount unavailable');
        return resolve(helper, context);
      }
      return resolve(specifier, context);
    },
  });
  t.after(() => {
    hooks.deregister();
    delete globalThis[symbol];
    rmSync(directory, { recursive: true, force: true });
  });
  return helper;
}

function sessionQueries({ beforeRevoke } = {}) {
  const active = new Map();
  return (query, [id, expires]) => {
    if (query.includes('INSERT INTO harborstep_sessions')) {
      for (const [key, deadline] of active) {
        if (deadline <= Date.now()) active.delete(key);
      }
      assert.ok(!active.has(id));
      active.set(id, expires);
    } else if (query.startsWith('SELECT id FROM harborstep_sessions')) {
      return { rows: active.get(id) > Date.now() ? [{ id }] : [] };
    } else if (query.startsWith('DELETE FROM harborstep_sessions')) {
      beforeRevoke?.();
      active.delete(id);
    } else {
      assert.fail('Unexpected session statement');
    }
    return { rows: [] };
  };
}

function mailFixture(t, workspace, { beforeSave, afterSave, send, storage, beforeRevoke, roster = [lead] } = {}) {
  environment(t);
  let revision = 0;
  let state = structuredClone(workspace);
  const accepted = new Map();
  const requests = [];
  t.mock.method(SESv2Client.prototype, 'send', async command => {
    assert.ok(command instanceof SendEmailCommand);
    const envelope = command.input;
    assert.equal(envelope.ConfigurationSetName, 'harborstep-fixture');
    const simple = envelope.Content.Simple;
    const payload = {
      from: envelope.FromEmailAddress, to: envelope.Destination.ToAddresses, subject: simple.Subject.Data,
      text: simple.Body.Text.Data, html: simple.Body.Html.Data,
    };
    const key = envelope.EmailTags.find(tag => tag.Name === 'harborstep-delivery').Value;
    const body = JSON.stringify(payload);
    requests.push({ key, body });
    const failure = await send?.(payload);
    if (failure) throw Object.assign(new Error('SES fixture rejection'), { $metadata: { httpStatusCode: failure.status } });
    assert.ok(!accepted.has(key), 'The same tagged send reached SES twice.');
    accepted.set(key, body);
    return { MessageId: 'ses-' + key };
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(storage, 'An unexpected integration attempted to use fetch.');
    return storage(String(url), options);
  });
  const sessions = sessionQueries({ beforeRevoke });
  t.mock.method(Pool.prototype, 'query', async (query, params) => {
    if (query.includes('harborstep_sessions')) return sessions(query, params);
    if (query.startsWith('SELECT')) {
      return { rows: [{ revision: String(revision), data: JSON.stringify(state), leads: JSON.stringify(roster) }] };
    }
    const next = JSON.parse(params[0]);
    const failure = await beforeSave?.(next);
    if (failure) throw new Error('Fixture rejected the write.');
    if (Number(params[1]) !== revision) return { rows: [] };
    state = next;
    revision++;
    await afterSave?.(next);
    return { rows: [{ id: '1' }] };
  });
  return { accepted, requests, workspace: () => state };
}

test('workspace API caps stored comments and pages history for the authorized audience', async t => {
  const assigned = { email: former, name: 'Assigned contact', subject: 'former' };
  const other = { email: current, name: 'Other contact', subject: 'current' };
  const workspace = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  const task = workspace.projects[0].tasks[0];
  const at = '2026-01-01T00:00:00.000Z';
  task.comments = Array.from({ length: taskCommentLimit - 1 }, (_, index) => ({
    id: 'saved-' + index, author: lead.name, at, text: 'Saved note ' + index,
    visibility: index % 2 === 0 ? 'lead' : 'customer',
  }));
  let writes = 0;
  const fixture = mailFixture(t, workspace, { afterSave: () => { writes++; } });
  const { call } = await workspaceRoute();
  const data = { action: 'comment', project: project.id, task: task.id, text: 'Final note', creationKey: 'final-note' };
  const history = `projects/${project.id}/tasks/${task.id}/comments`;
  const get = async (path, actor, before) => {
    const query = before === undefined ? '' : '?' + new URLSearchParams({ before });
    const response = await call(path, { actor, query });
    assert.equal(response.status, 200);
    return response.json();
  };
  const initial = await get(history, assigned);

  const candidates = [data, { ...data, creationKey: 'other-final-note' }];
  const results = await Promise.all(candidates.map(data => call('', { actor: assigned, data })));
  assert.deepEqual(results.map(response => response.status).sort(), [200, 409]);
  const saved = structuredClone(fixture.workspace());
  assert.equal(saved.projects[0].tasks[0].comments.length, taskCommentLimit);
  assert.equal(writes, 1);
  const rejected = await call('', { actor: assigned, data: { ...data, creationKey: 'over-limit' } });
  assert.equal(rejected.status, 409);
  assert.match((await rejected.json()).error, /comment limit/);
  assert.equal(writes, 1);
  assert.deepEqual(fixture.workspace(), saved);
  const winning = candidates[results.findIndex(response => response.status === 200)];
  assert.equal((await call('', { actor: assigned, data: winning })).status, 200);
  assert.deepEqual(fixture.workspace(), saved);

  const stored = saved.projects[0].tasks[0].comments;
  const publicIds = stored.filter(comment => comment.visibility === 'customer').map(comment => comment.id);
  const ids = page => page.comments.map(comment => comment.id);
  const latest = await get(history, assigned);
  assert.deepEqual(ids(latest), publicIds.slice(-commentPageSize));
  assert.ok(latest.comments.every(comment => comment.visibility === 'customer' && !('creationRequest' in comment)));
  const workspaceView = await get('', assigned);
  const projectView = await get('projects/' + project.id, assigned);
  for (const preview of [workspaceView.projects[0].tasks[0], projectView.tasks[0]]) {
    assert.deepEqual(preview.comments, latest.comments);
    assert.equal(preview.olderCommentsBefore, latest.olderCommentsBefore);
  }

  const previous = await get(history, assigned, initial.olderCommentsBefore);
  assert.deepEqual(ids(previous), publicIds.slice(-2 * commentPageSize - 1, -commentPageSize - 1));
  const seen = [];
  for (let page = latest; ;) {
    assert.ok(page.comments.length <= commentPageSize);
    seen.unshift(...ids(page));
    if (!page.olderCommentsBefore) break;
    page = await get(history, assigned, page.olderCommentsBefore);
  }
  assert.deepEqual(seen, publicIds);

  const leadPage = await get(history, lead);
  assert.deepEqual(ids(leadPage), stored.slice(-commentPageSize).map(comment => comment.id));
  assert.ok(leadPage.comments.some(comment => comment.visibility === 'lead'));
  const internalCursor = '?before=' + stored[0].id;
  const missing = await call(history, { actor: assigned, query: '?before=missing' });
  const hidden = await call(history, { actor: assigned, query: internalCursor });
  assert.equal(missing.status, 404);
  assert.equal(hidden.status, 404);
  assert.deepEqual(await hidden.json(), await missing.json());
  assert.equal((await call(history, { actor: other })).status, 404);
  assert.equal((await call(history)).status, 401);
});

test('an accepted reminder with a failed sent write is never resubmitted after a rename', async t => {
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
  assert.deepEqual(await deliver(), { sent: 0, failed: 1, remaining: 0, unconfirmed: 1 });
  await change(workspace => { workspace.projects[0].name = 'Renamed'; });
  assert.deepEqual(await deliver(), { sent: 0, failed: 0, remaining: 0, unconfirmed: 1 });
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.accepted.size, 1);
  assert.ok(fixture.workspace().mail[0].reminderAttemptedAt);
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
    assert.match(subject, /^Neander Customer Onboarding · .+/);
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
  assert.equal(payload.subject, `Neander Customer Onboarding · Updated onboarding invitation 1 for ${longName}`);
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
    const mailId = fixture.workspace().mail[0].id;
    await assert.rejects(change(workspace => reconcileReminder(workspace, mailId, 'not-accepted', 'provider-case')), { status: 409 });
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

test('an accepted previous-day reminder stays fenced past the date rollover when the sent write fails', async t => {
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
    assert.equal((await deliver()).unconfirmed, 1);
  }
  assert.equal(fixture.requests.length, 1);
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
  assert.equal(fixture.requests.filter(request => request.key === mailId).length, 1);
  assert.deepEqual([...fixture.accepted.values()].map(body => JSON.parse(body).to[0]), [current]);
});

test('verified nonacceptance before the retry cutoff restores reassignment without replay', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-01T12:00:00Z') });
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  queueReminders(state, [lead], new Date());
  const [{ id: mailId, created }] = state.mail;
  const fixture = mailFixture(t, state, {
    send(payload) {
      if (payload.to[0] === former) throw new DOMException('Local request timed out', 'TimeoutError');
    },
  });
  const { call } = await workspaceRoute();
  const tick = invocation => call('jobs/reminders', { data: {}, headers: {
    Authorization: 'Bearer ' + schedulerAuthorization(), 'X-Harborstep-Invocation': invocation,
  } });
  const changeOwner = () => call('', { actor: lead, data: {
    ...fixture.workspace().projects[0].tasks[0], version: 0, action: 'edit-task',
    project: 'project', task: 'task', assignee: current,
  } });
  assert.equal((await tick('10000000-0000-0000-0000-000000000001')).status, 503);
  const unresolved = await tick('10000000-0000-0000-0000-000000000002');
  assert.equal(unresolved.status, 409);
  assert.deepEqual(await unresolved.json(), {
    sent: 0, failed: 0, remaining: 0, unconfirmed: 1, requiresReconciliation: true,
  });
  const status = await (await call('jobs/status', { actor: lead })).json();
  assert.deepEqual(status.unconfirmedReminders, [{
    id: mailId, project: 'project', task: 'task', recipient: former, provider: 'ses',
    providerReference: mailId, firstAttemptAt: created, reconcilable: true,
  }]);
  assert.equal((await call('jobs/status', { actor: { email: former, subject: 'former' } })).status, 404);
  const blocked = await changeOwner();
  assert.equal(blocked.status, 409);
  assert.match((await blocked.json()).error, /operator to reconcile/);
  await change(workspace => reconcileReminder(workspace, mailId, 'not-accepted', 'provider-case'));
  assert.equal((await changeOwner()).status, 200);
  assert.equal((await tick('10000000-0000-0000-0000-000000000003')).status, 200);
  assert.equal((await tick('10000000-0000-0000-0000-000000000004')).status, 200);
  assert.deepEqual(fixture.requests.map(({ body }) => JSON.parse(body).to), [[former], [current]]);
  assert.deepEqual([...fixture.accepted.values()].map(body => JSON.parse(body).to), [[current]]);
  assert.deepEqual((await (await call('jobs/status', { actor: lead })).json()).unconfirmedReminders, []);
});

test('managed upgrade retries a rejected legacy reminder and fences an ambiguous legacy reminder', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-01T12:00:00Z') });
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  state.projects[0].tasks.push({ ...structuredClone(project.tasks[0]), id: 'ambiguous', assignee: current });
  queueReminders(state, [lead], new Date());
  const [safe, ambiguous] = state.mail;
  for (const row of state.mail) {
    row.payload = JSON.stringify({ to: [row.to], subject: 'Legacy reminder', text: 'Legacy text', html: 'Legacy HTML' });
    row.privateReminder = true;
  }
  ambiguous.reminderAttemptedAt = ambiguous.created;
  const fixture = mailFixture(t, state);
  await change((workspace, leads) => queueReminders(workspace, leads, new Date()));
  assert.deepEqual(await deliver(), { sent: 1, failed: 0, remaining: 0, unconfirmed: 1 });
  t.mock.timers.tick(24 * 3_600_000);
  await change((workspace, leads) => {
    workspace.projects[0].tasks[0].completedAt = new Date().toISOString();
    queueReminders(workspace, leads, new Date());
  });
  assert.deepEqual(await deliver(), { sent: 0, failed: 0, remaining: 0, unconfirmed: 1 });
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.requests[0].key, safe.id);
  const sent = JSON.parse(fixture.requests[0].body);
  assert.deepEqual(sent.to, [former]);
  assert.match(sent.text, /project=project&task=task/);
  assert.deepEqual(fixture.workspace().mail.find(row => row.id === ambiguous.id), ambiguous);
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
  assert.deepEqual(await deliver(), { sent: 0, failed: 20, remaining: 1, unconfirmed: 20 });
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
    send() { if (reject) return new Response(null, { status: 429 }); },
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

test('a failed queue rotation preserves the uncertain handoff and the batch attempts later recipients', async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  for (const email of [former, current]) {
    state.mail.push({ id: email, kind: 'reminder', to: email, project: 'project', task: email, created: new Date().toISOString() });
  }
  state.projects[0].tasks = [former, current].map(email => ({ ...project.tasks[0], id: email, assignee: email }));
  let rotateFailed = false;
  const fixture = mailFixture(t, state, {
    send(payload) { if (payload.to[0] === former) return new Response(null, { status: 429 }); },
    beforeSave(next) {
      if (next.mail.at(-1).to === former) {
        rotateFailed = true;
        return new Response(null, { status: 502 });
      }
    },
  });
  assert.deepEqual(await deliver(), { sent: 1, failed: 1, remaining: 0, unconfirmed: 1 });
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
    send() { if (reject) return new Response(null, { status: 429 }); },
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

for (const kind of ['legacy payload', 'SES timeout']) {
  test(`a stranded invitation with a ${kind} requires an explicit numbered replacement`, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-01T12:00:00Z') });
    const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
    const recipient = { email: 'new@example.test', name: 'New contact', subject: 'new' };
    const invite = { action: 'invite', project: 'project', email: recipient.email };
    const original = apply(state, lead, { ...invite, inviteKey: 'first' }, [lead]);
    const [mail] = state.mail;
    const token = mail.token;
    if (kind === 'legacy payload') mail.payload = '{"historical":true}';
    const atProvider = Promise.withResolvers();
    const release = Promise.withResolvers();
    let originalRequests = 0;
    const fixture = mailFixture(t, state, {
      async send(payload) {
        if (kind === 'SES timeout' && payload.text.includes('invite=' + token)) {
          assert.equal(++originalRequests, 1);
          atProvider.resolve();
          await release.promise;
          throw new DOMException('Fixture request timed out', 'TimeoutError');
        }
      },
    });
    const { call } = await workspaceRoute();
    const sending = invitationDelivery(original);
    if (kind === 'SES timeout') {
      try {
        await Promise.race([atProvider.promise, sending.then(() => assert.fail('Invitation did not reach SES'))]);
        const active = await call('projects/project', { actor: lead });
        assert.equal(active.status, 200);
        assert.deepEqual((await active.json()).failedInvitations, []);
        const retry = await change((workspace, leads) => apply(workspace, lead, { ...invite, inviteKey: 'first' }, leads));
        assert.equal(retry, original);
        assert.equal(await invitationDelivery(retry), 'queued');
        assert.deepEqual(fixture.requests.map(request => request.key), [original]);
        assert.equal(fixture.workspace().mail[0].token, token);
      } finally {
        release.resolve();
        await sending;
      }
    }
    const response = await sending;
    assert.equal(response, 'unconfirmed');
    const leadSnapshot = await call('projects/project', { actor: lead });
    assert.equal(leadSnapshot.status, 200);
    assert.deepEqual((await leadSnapshot.json()).failedInvitations, [recipient.email]);
    assert.deepEqual(snapshot(fixture.workspace(), { email: former, subject: 'former' }, [lead])
      .projects[0].failedInvitations, []);
    assert.equal((await deliver()).sent, 0);
    assert.equal(await invitationDelivery(original), 'unconfirmed');
    assert.deepEqual(fixture.requests.map(request => request.key), kind === 'legacy payload' ? [] : [original]);
    assert.equal(fixture.accepted.size, 0);

    const replacement = await change((workspace, leads) => apply(workspace, lead, { ...invite, inviteKey: 'replace' }, leads));
    const freshToken = fixture.workspace().mail[0].token;
    assert.notEqual(freshToken, token);
    assert.equal(await invitationDelivery(replacement), 'accepted');
    assert.equal(await invitationDelivery(original), 'superseded');
    const delivered = JSON.parse(fixture.accepted.get(replacement));
    assert.deepEqual(delivered.to, [recipient.email]);
    assert.match(delivered.subject, /Updated onboarding invitation 1/);
    assert.ok(delivered.text.includes('invite=' + freshToken));
    await assert.rejects(change((workspace, leads) => apply(workspace, recipient, { action: 'redeem', token }, leads)), { status: 410 });
    assert.equal(await change((workspace, leads) => apply(workspace, recipient, { action: 'redeem', token: freshToken }, leads)), 'project');
    assert.deepEqual(snapshot(fixture.workspace(), lead, [lead]).projects[0].failedInvitations, []);
  });
}

test('an invitation replaced during provider acceptance reports supersession and labels the working link', async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  const atProvider = Promise.withResolvers();
  const release = Promise.withResolvers();
  const fixture = mailFixture(t, state, {
    async send(payload) {
      if (payload.subject === `Neander Customer Onboarding · Your onboarding invitation for ${longName}`) {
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
    `Neander Customer Onboarding · Updated onboarding invitation 1 for ${longName}`, `Neander Customer Onboarding · Your onboarding invitation for ${longName}`,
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
    assert.equal(subject, `Neander Customer Onboarding · Updated onboarding invitation ${update} for ${project.name}`);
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

function evidenceStorageFixture(t, { beforeCreate } = {}) {
  const objects = new Map();
  const deleted = [];
  let generation = 9007199254740992n;
  t.mock.method(File.prototype, 'save', async function (bytes, options) {
    assert.equal(this.bucket.name, 'fixture');
    assert.equal(options.preconditionOpts.ifGenerationMatch, 0);
    assert.equal(options.resumable, false);
    await beforeCreate?.(bytes);
    if (objects.has(this.name)) throw Object.assign(new Error('Object already exists'), { code: 412 });
    objects.set(this.name, { bytes, generation: String(++generation) });
  });
  t.mock.method(File.prototype, 'download', async function () {
    assert.equal(this.bucket.name, 'fixture');
    assert.ok(objects.has(this.name));
    return [objects.get(this.name).bytes];
  });
  t.mock.method(File.prototype, 'getMetadata', async function () {
    const item = objects.get(this.name);
    if (!item) throw Object.assign(new Error('Object missing'), { code: 404 });
    return [{ generation: item.generation }];
  });
  t.mock.method(File.prototype, 'delete', async function (options) {
    const item = objects.get(this.name);
    assert.equal(options.ignoreNotFound, true);
    if (item) {
      assert.equal(this.instancePreconditionOpts.ifGenerationMatch, item.generation);
      deleted.push(this.name);
      objects.delete(this.name);
    }
    return [{}];
  });
  t.mock.method(Bucket.prototype, 'getFiles', async function ({ prefix, autoPaginate, maxResults }) {
    assert.equal(autoPaginate, false);
    const files = [...objects].filter(([key]) => key.startsWith(prefix)).slice(0, maxResults).map(([key, item]) => {
      const file = this.file(key);
      file.metadata = { generation: item.generation };
      return file;
    });
    return [files, null];
  });
  return { objects, deleted };
}

const contact = { email: former, subject: 'former', name: 'Assigned contact' };
const uploadEvidence = (call, key, bytes = [1, 2, 3]) => call('evidence/project/task', {
  actor: contact,
  headers: { 'X-Evidence-Name': 'approval.txt', 'X-Evidence-Visibility': 'customer', 'X-Evidence-Key': key },
  rawBody: new Uint8Array(bytes),
});

test('the shared comment allowance leaves internal capacity and preserves aggregate limits and retries', async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  const task = state.projects[0].tasks[0];
  task.comments = Array.from({ length: taskCommentLimit - 2 }, (_, index) => ({
    id: 'note-' + index, author: lead.name, text: 'Existing note', at: '2026-01-01T00:00:00Z',
    visibility: index < sharedCommentLimit - 1 ? 'customer' : 'lead',
  }));
  const fixture = mailFixture(t, state);
  const { call } = await workspaceRoute();
  const post = (actor, creationKey, visibility) => call('', { actor, data: {
    action: 'comment', project: project.id, task: task.id, creationKey, visibility, text: creationKey,
  } });
  assert.equal((await post(contact, 'last-shared', 'customer')).status, 200);
  const sharedDenied = await post(contact, 'over-shared', 'customer');
  assert.equal(sharedDenied.status, 409);
  assert.match((await sharedDenied.json()).error, /shared comment limit/);
  assert.equal((await post(lead, 'internal-note', 'lead')).status, 200);
  const totalDenied = await post(lead, 'over-total', 'lead');
  assert.equal(totalDenied.status, 409);
  assert.match((await totalDenied.json()).error, /its comment limit/);
  assert.equal((await post(lead, 'internal-note', 'lead')).status, 200);
  assert.equal((await post(contact, 'last-shared', 'customer')).status, 200);
  const saved = fixture.workspace().projects[0].tasks[0].comments;
  assert.equal(saved.length, taskCommentLimit);
  assert.equal(saved.filter(item => item.visibility === 'customer').length, sharedCommentLimit);
  assert.equal(saved.at(-1).visibility, 'lead');
  assert.equal(saved.at(-1).text, 'internal-note');
});

test('pending shared evidence counts against its allowance while an internal upload can use the last slot', { timeout: 5000 }, async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  const task = state.projects[0].tasks[0];
  task.files = Array.from({ length: taskEvidenceLimit - 2 }, (_, index) => ({
    id: 'file-' + index, name: 'Existing file', size: 1, visibility: index < sharedEvidenceLimit - 1 ? 'customer' : 'lead',
  }));
  const fixture = mailFixture(t, state);
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const { objects } = evidenceStorageFixture(t, {
    async beforeCreate(bytes) {
      if (bytes[0] === 1) {
        started.resolve();
        await finish.promise;
      }
    },
  });
  const { call } = await workspaceRoute();
  const internal = key => call('evidence/project/task', {
    actor: lead, rawBody: new Uint8Array([2]),
    headers: { 'X-Evidence-Name': 'internal.txt', 'X-Evidence-Visibility': 'lead', 'X-Evidence-Key': key },
  });
  const shared = uploadEvidence(call, 'last-shared');
  let internalFile;
  try {
    await Promise.race([started.promise, shared.then(() => assert.fail('The shared reservation did not reach storage.'))]);
    const sharedDenied = await uploadEvidence(call, 'over-shared');
    assert.equal(sharedDenied.status, 409);
    assert.match((await sharedDenied.json()).error, /shared evidence limit/);
    const response = await internal('internal');
    assert.equal(response.status, 201);
    internalFile = await response.json();
    const totalDenied = await internal('over-total');
    assert.equal(totalDenied.status, 409);
    assert.match((await totalDenied.json()).error, /its evidence limit/);
  } finally {
    finish.resolve();
  }
  const sharedFile = await shared;
  assert.equal(sharedFile.status, 201);
  const sharedReplay = await uploadEvidence(call, 'last-shared');
  assert.equal(sharedReplay.status, 201);
  assert.deepEqual(await sharedReplay.json(), await sharedFile.json());
  const internalReplay = await internal('internal');
  assert.equal(internalReplay.status, 201);
  assert.deepEqual(await internalReplay.json(), internalFile);
  const saved = fixture.workspace().projects[0].tasks[0].files;
  assert.equal(saved.length, taskEvidenceLimit);
  assert.equal(saved.filter(item => item.visibility === 'customer').length, sharedEvidenceLimit);
  assert.equal(saved.find(item => item.id === internalFile.id).visibility, 'lead');
  assert.equal((await call('evidence/project/task/' + internalFile.id, { actor: contact })).status, 404);
  assert.deepEqual(fixture.workspace().evidenceReservations, []);
  assert.equal(objects.size, 2);
});

test('a lead can recover capacity one item at a time on a legacy full task', async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  const task = state.projects[0].tasks[0];
  task.comments = Array.from({ length: taskCommentLimit }, (_, index) => ({
    id: 'note-' + index, author: contact.name, text: 'Existing shared note', at: '2026-01-01T00:00:00Z', visibility: 'customer',
  }));
  task.files = Array.from({ length: taskEvidenceLimit }, (_, index) => ({
    id: 'file-' + index, name: 'Existing shared file', size: 1, visibility: 'customer',
  }));
  const fixture = mailFixture(t, state);
  const { objects } = evidenceStorageFixture(t);
  const removedKey = 'harborstep/project/task/file-0';
  const retainedKey = 'harborstep/project/task/file-1';
  for (const key of [removedKey, retainedKey]) objects.set(key, { bytes: Buffer.from([1]), generation: '1' });
  const { call } = await workspaceRoute();
  const view = async actor => (await (await call('projects/project', { actor })).json()).tasks[0];
  const leadTask = await view(lead);
  const contactTask = await view(contact);
  assert.equal(leadTask.canRemoveComment, true);
  assert.equal(contactTask.canRemoveComment, false);
  assert.ok(contactTask.files.every(file => !('removalKey' in file)));
  const post = (actor, data) => call('', { actor, data: { project: project.id, task: task.id, ...data } });
  const removeComment = { action: 'remove-comment', item: 'note-0' };
  const removeFile = { action: 'remove-evidence', item: leadTask.files[0].removalKey };
  assert.equal((await post(contact, removeComment)).status, 404);
  assert.equal((await post(contact, removeFile)).status, 404);
  assert.equal((await post(lead, removeComment)).status, 200);
  assert.equal((await post(lead, removeFile)).status, 200);
  assert.equal((await post(lead, { ...removeComment, item: 'note-1' })).status, 409);
  assert.equal((await post(lead, { ...removeFile, item: leadTask.files[1].removalKey })).status, 409);
  assert.equal((await call('evidence/project/task/file-0', { actor: lead })).status, 404);
  assert.equal((await post(contact, { action: 'comment', text: 'New shared note' })).status, 409);
  assert.equal((await uploadEvidence(call, 'new-shared')).status, 409);
  assert.equal((await post(lead, { action: 'comment', text: 'New internal note' })).status, 200);
  assert.equal((await call('evidence/project/task', {
    actor: lead, rawBody: new Uint8Array([2]),
    headers: { 'X-Evidence-Name': 'internal.txt', 'X-Evidence-Visibility': 'lead', 'X-Evidence-Key': 'recovered' },
  })).status, 201);
  assert.equal((await post(lead, removeComment)).status, 200);
  assert.equal((await post(lead, removeFile)).status, 200);
  const saved = fixture.workspace().projects[0].tasks[0];
  assert.equal(saved.comments.length, taskCommentLimit);
  assert.equal(saved.files.length, taskEvidenceLimit);
  assert.equal(saved.comments.some(comment => comment.id === 'note-0'), false);
  assert.equal(saved.files.some(file => file.id === 'file-0'), false);
  assert.equal(saved.comments.at(-1).visibility, 'lead');
  assert.equal(saved.files.at(-1).visibility, 'lead');
  await reclaimEvidence();
  assert.equal(objects.has(removedKey), false);
  assert.equal(objects.has(retainedKey), true);
  assert.deepEqual(fixture.workspace().legacyEvidenceRemovals, []);
});

test('retrying a removed keyed comment leaves its recovered slot free', async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  const task = state.projects[0].tasks[0];
  task.comments = Array.from({ length: taskCommentLimit - 1 }, (_, index) => ({
    id: 'note-' + index, author: lead.name, text: 'Existing internal note', at: '2026-01-01T00:00:00Z', visibility: 'lead',
  }));
  const fixture = mailFixture(t, state);
  const { call } = await workspaceRoute();
  const post = (actor, data) => call('', { actor, data: { project: project.id, task: task.id, ...data } });
  const comment = { action: 'comment', text: 'Shared note', creationKey: 'shared-note' };
  const original = await post(contact, comment);
  assert.equal(original.status, 200);
  const storedTask = () => fixture.workspace().projects[0].tasks[0];
  const removed = storedTask().comments.at(-1);
  assert.equal((await post(lead, { action: 'remove-comment', item: removed.id })).status, 200);

  const retry = await post(contact, comment);
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), await original.json());
  const mismatch = await post(contact, { ...comment, text: 'Changed note' });
  assert.equal(mismatch.status, 409);
  assert.match((await mismatch.json()).error, /already saved with different details/);
  assert.equal(storedTask().comments.length, taskCommentLimit - 1);
  const history = await (await call('projects/project/tasks/task/comments', { actor: contact })).json();
  assert.deepEqual(history.comments, []);
  const leadView = await (await call('projects/project', { actor: lead })).json();
  assert.ok(!('removedCommentReceipts' in leadView.tasks[0]));
  assert.equal((await post(lead, { action: 'comment', text: 'New internal note' })).status, 200);
  assert.equal(storedTask().comments.at(-1).text, 'New internal note');
});

test('retrying a removed keyed upload leaves its recovered slot free without writing an object', async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  const task = state.projects[0].tasks[0];
  task.files = Array.from({ length: taskEvidenceLimit - 1 }, (_, index) => ({
    id: 'file-' + index, name: 'Existing internal file', size: 1, visibility: 'lead',
  }));
  const fixture = mailFixture(t, state);
  let storageWrites = 0;
  const { objects } = evidenceStorageFixture(t, { beforeCreate: () => { storageWrites++; } });
  const { call } = await workspaceRoute();
  const original = await uploadEvidence(call, 'shared-file');
  assert.equal(original.status, 201);
  const saved = await original.json();
  const leadView = async () => (await (await call('projects/project', { actor: lead })).json()).tasks[0];
  const file = (await leadView()).files.find(item => item.id === saved.id);
  assert.equal((await call('', { actor: lead, data: {
    action: 'remove-evidence', project: project.id, task: task.id, item: file.removalKey,
  } })).status, 200);
  await reclaimEvidence();
  assert.equal(objects.size, 0);

  const retry = await uploadEvidence(call, 'shared-file');
  assert.equal(retry.status, 201);
  assert.deepEqual(await retry.json(), saved);
  const mismatch = await uploadEvidence(call, 'shared-file', [9]);
  assert.equal(mismatch.status, 409);
  assert.match((await mismatch.json()).error, /already saved with different details/);
  assert.equal(storageWrites, 1);
  assert.equal(objects.size, 0);
  assert.deepEqual(fixture.workspace().evidenceReservations, []);
  assert.equal((await call('evidence/project/task/' + saved.id, { actor: contact })).status, 404);
  const recovered = await leadView();
  assert.ok(!('removedEvidenceReceipts' in recovered));
  assert.equal(recovered.files.length, taskEvidenceLimit - 1);
  assert.ok(recovered.files.every(item => item.id !== saved.id));
  assert.equal((await call('evidence/project/task', {
    actor: lead, rawBody: new Uint8Array([2]),
    headers: { 'X-Evidence-Name': 'internal.txt', 'X-Evidence-Visibility': 'lead', 'X-Evidence-Key': 'recovered' },
  })).status, 201);
  assert.equal(storageWrites, 2);
  assert.equal((await leadView()).files.length, taskEvidenceLimit);
});

test('overlapping evidence uploads can retain only one object for the last slot', { timeout: 5000 }, async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  const task = state.projects[0].tasks[0];
  task.files = Array.from({ length: 29 }, (_, index) => ({
    id: 'legacy-' + index, name: 'Existing file', size: 1, visibility: 'lead',
  }));
  const competing = Promise.withResolvers();
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let contenders = 0;
  const fixture = mailFixture(t, state, {
    async beforeSave(next) {
      if (!next.evidenceReservations?.length) return;
      // Both reservations reach the same revision before either update commits.
      if (++contenders === 1) await competing.promise;
      else {
        competing.resolve();
        await started.promise;
      }
    },
  });
  const { objects } = evidenceStorageFixture(t, {
    async beforeCreate() {
      started.resolve();
      await finish.promise;
    },
  });
  const { call } = await workspaceRoute();
  const uploads = [uploadEvidence(call, 'first'), uploadEvidence(call, 'second', [2])];
  try {
    await Promise.race([
      started.promise,
      Promise.all(uploads).then(() => assert.fail('Uploads finished before the storage fixture was reached.')),
    ]);
    assert.equal(contenders, 2);
    const pending = fixture.workspace().evidenceReservations[0];
    assert.equal(fixture.workspace().projects[0].tasks[0].files.length, 29);
    const visible = await (await call('projects/project', { actor: lead })).json();
    assert.equal(visible.tasks[0].files.length, 29);
    assert.equal(visible.tasks[0].files.some(file => file.id === pending.fileId), false);
    assert.equal((await call('evidence/project/task/' + pending.fileId, { actor: contact })).status, 404);
    const denied = await Promise.race(uploads);
    assert.equal(denied.status, 409);
    assert.match((await denied.json()).error, /evidence limit/);
    assert.equal(objects.size, 0);
  } finally {
    finish.resolve();
  }
  assert.deepEqual((await Promise.all(uploads)).map(response => response.status).sort(), [201, 409]);
  assert.equal(objects.size, 1);
  assert.equal(fixture.workspace().projects[0].tasks[0].files.length, 30);
  assert.deepEqual(fixture.workspace().evidenceReservations, []);
});

test('evidence retries preserve the create-only object across failed and committed database writes', async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  let rejectFinalize = true;
  const fixture = mailFixture(t, state, {
    beforeSave(next) {
      if (rejectFinalize && next.projects[0].tasks[0].files.length) {
        rejectFinalize = false;
        return true;
      }
    },
  });
  const { objects } = evidenceStorageFixture(t);
  const { call } = await workspaceRoute();
  const submit = bytes => uploadEvidence(call, 'selection', bytes);
  assert.equal((await submit()).status, 502);
  const [pending] = fixture.workspace().evidenceReservations;
  const [objectKey] = objects.keys();
  assert.equal((await submit([4, 5, 6])).status, 409);
  const response = await submit();
  assert.equal(response.status, 201);
  const { id: saved } = await response.json();
  assert.equal(saved, pending.fileId);
  assert.deepEqual(await (await submit()).json(), { id: saved });
  assert.deepEqual([...objects.keys()], [objectKey]);
  assert.deepEqual(fixture.workspace().evidenceReservations, []);
  assert.deepEqual(fixture.workspace().projects[0].tasks[0].files.map(item => item.id), [saved]);
  const path = 'evidence/project/task/' + saved;
  assert.equal((await call(path)).status, 401);
  assert.equal((await call(path, { actor: { email: current, subject: 'current' } })).status, 404);
  const download = await call(path, { actor: contact });
  assert.equal(download.status, 200);
  assert.deepEqual([...new Uint8Array(await download.arrayBuffer())], [1, 2, 3]);
});

test('the scheduled sweep reclaims abandoned evidence and objects committed after expiration', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2025-12-01T12:00:00Z') });
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  state.projects[0].tasks[0].files = [{ id: 'legacy', name: 'Legacy evidence', size: 1, visibility: 'customer' }];
  let rejectFinalize = true;
  const fixture = mailFixture(t, state, {
    beforeSave(next) {
      if (rejectFinalize && next.projects[0].tasks[0].files.length > 1) {
        rejectFinalize = false;
        return true;
      }
    },
  });
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let holdWrite = true;
  const { objects, deleted } = evidenceStorageFixture(t, {
    async beforeCreate(bytes) {
      if (bytes[0] === 2 && holdWrite) {
        holdWrite = false;
        started.resolve();
        await finish.promise;
      }
    },
  });
  const legacy = 'harborstep/project/task/legacy';
  const otherWorkspace = 'harborstep-evidence/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222';
  objects.set(legacy, { bytes: Buffer.from([9]), generation: '1' });
  objects.set(otherWorkspace, { bytes: Buffer.from([9]), generation: '2' });
  const { call } = await workspaceRoute();
  const tick = invocation => call('jobs/reminders', { data: {}, headers: {
    Authorization: 'Bearer ' + schedulerAuthorization(), 'X-Harborstep-Invocation': invocation,
  } });
  assert.equal((await uploadEvidence(call, 'abandoned')).status, 502);
  const abandoned = [...objects.keys()].at(-1);

  const late = uploadEvidence(call, 'late', [2]);
  try {
    await Promise.race([started.promise, late.then(() => assert.fail('Upload finished before the storage fixture was reached.'))]);
    t.mock.timers.tick(16 * 60_000);
    assert.equal((await tick('10000000-0000-0000-0000-000000000001')).status, 200);
    assert.deepEqual(fixture.workspace().evidenceReservations, []);
    assert.deepEqual(deleted, [abandoned]);
  } finally {
    finish.resolve();
  }
  assert.equal((await late).status, 409);
  const lateKey = [...objects.keys()].at(-1);
  const replacement = await uploadEvidence(call, 'late', [2]);
  assert.equal(replacement.status, 201);
  const { id: saved } = await replacement.json();
  assert.equal((await tick('10000000-0000-0000-0000-000000000002')).status, 200);
  assert.deepEqual(deleted, [abandoned, lateKey]);
  assert.equal(objects.size, 3);
  assert.ok(objects.has(otherWorkspace));
  assert.equal((await call('evidence/project/task/' + saved, { actor: contact })).status, 200);
  assert.deepEqual([...new Uint8Array(await (await call('evidence/project/task/legacy', { actor: contact })).arrayBuffer())], [9]);
});

test('the web service declares the shared credential mode alongside its first-publisher URL', () => {
  const recipe = readFileSync(new URL('../.neander/compose.yaml', import.meta.url), 'utf8');
  const environment = recipe.split('\n  environment:\n').at(-1).split('\n  probes:')[0];
  const provisioned = environment.split('\n    - service: ').filter(binding =>
    binding.startsWith('web\n') && binding.includes('\n      source: provisioned\n') &&
    binding.includes('\n      provider: IdentityPlatform'));
  for (const name of ['NEANDER_AUTH_FIRST_PUBLISHER_URL', 'NEANDER_AUTH_CREDENTIAL_MODE']) {
    assert.ok(provisioned.some(binding => binding.includes(`\n      name: ${name}\n`)), name);
  }
});

test('first-publisher bindings fail closed and only an eligible Preview owner can request setup', async t => {
  const publisher = 'publisher@example.test';
  const state = { plans: [], projects: [], invites: [], mail: [] };
  let mail = 0;
  mailFixture(t, state, {
    roster: [],
    storage(address, options) {
      assert.equal(new URL(address).origin, identityOrigin);
      assert.equal(JSON.parse(options.body).email, publisher);
      mail++;
      return Response.json({});
    },
  });
  const callbacks = {
    unavailable: true,
    requestFirstPublisher: () => Response.json({}, { status: 403 }),
    requestPreviewOwner: () => null,
  };
  t.mock.method(callbacks, 'requestFirstPublisher', callbacks.requestFirstPublisher);
  t.mock.method(callbacks, 'requestPreviewOwner', callbacks.requestPreviewOwner);
  const preview = publisherMount(t, callbacks);
  Object.assign(process.env, {
    NEANDER_AUTH_FIRST_PUBLISHER_URL: publisherEndpoint,
    NEANDER_PUBLISHED_RUNTIME_URL: runtimeOrigin,
    NEANDER_PREVIEW_ACCOUNT_LINK_HELPER: preview,
  });
  delete process.env.NEANDER_AUTH_CREDENTIAL_MODE;
  const send = (address = publisher) => sendSignInLink({ email: address }, destination(new URLSearchParams()));
  await assert.rejects(send(), { status: 503 });
  process.env.NEANDER_AUTH_CREDENTIAL_MODE = 'google-id-token';
  await assert.rejects(send(), { status: 503 });
  process.env.NEANDER_AUTH_CREDENTIAL_MODE = 'app-pass';
  for (const endpoint of ['https://other.example.test/cloud/auth/first-publisher', runtimeOrigin + '/wrong', publisherEndpoint + '?extra=1']) {
    process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL = endpoint;
    await assert.rejects(send(), { status: 503 });
  }
  process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL = publisherEndpoint;
  await assert.rejects(send(), { status: 503 });
  assert.equal(callbacks.requestFirstPublisher.mock.callCount(), 0);
  callbacks.unavailable = false;
  await assert.rejects(send(), { status: 503 });
  assert.equal(callbacks.requestFirstPublisher.mock.callCount(), 1);
  assert.equal(callbacks.requestPreviewOwner.mock.callCount(), 0);
  assert.equal(globalThis.fetch.mock.callCount(), 0, 'Published failures never call the metadata service or fall back to Preview');
  assert.equal(mail, 0);

  delete process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL;
  await assert.rejects(send(), { status: 503 });
  assert.equal(mail, 0);
  callbacks.requestPreviewOwner = () => publisher;
  await send('other@example.test');
  await send();
  assert.equal(mail, 1);
});

test('publisher claim requires a verified managed tenant account and signs a distinct subject', async t => {
  environment(t);
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-01T12:00:00Z') });
  Object.assign(process.env, {
    NEANDER_AUTH_FIRST_PUBLISHER_URL: publisherEndpoint,
    NEANDER_AUTH_CREDENTIAL_MODE: 'app-pass',
    NEANDER_PUBLISHED_RUNTIME_URL: runtimeOrigin,
  });
  const publisher = 'publisher@example.test';
  const stranger = 'stranger@example.test';
  let verified = false;
  let address;
  let tenant = 'fixture-tenant';
  let roster = [];
  let mail = 0;
  let slow = false;
  let continueUrl = appOrigin + '/?project=fixture&signin=link';
  publisherMount(t, {
    requestFirstPublisher() {
      if (slow) t.mock.timers.tick(7_000);
      return Response.json({ email: publisher });
    },
  });
  let publisherExchanges = 0;
  let claimsWritten = 0;
  const fixtureState = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  const sessions = sessionQueries();
  t.mock.method(Pool.prototype, 'query', async (query, values) => {
    if (query.includes('harborstep_sessions')) return sessions(query, values);
    if (query.startsWith('SELECT')) {
      return { rows: [{ data: JSON.stringify(fixtureState), revision: '0', leads: JSON.stringify(roster) }] };
    }
    assert.match(query, /ON CONFLICT DO NOTHING/);
    assert.match(query, /WHERE NOT EXISTS \(SELECT 1 FROM harborstep_leads\)/);
    assert.equal(values[0], publisher);
    claimsWritten++;
    if (!roster.length) roster = [{ email: publisher, name: values[1], subject: values[2] }];
    return { rows: [] };
  });
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    const url = new URL(target);
    assert.equal(url.origin, identityOrigin);
    const payload = JSON.parse(options.body);
    assert.equal(payload.tenantId, 'fixture-tenant');
    if (url.pathname.endsWith(':sendOobCode')) {
      assert.equal(payload.email, publisher);
      assert.equal(payload.requestType, 'EMAIL_SIGNIN');
      assert.equal(payload.continueUrl, continueUrl);
      if (slow) t.mock.timers.tick(7_000);
      mail++;
      return Response.json({});
    }
    if (url.pathname.endsWith(':signInWithEmailLink')) {
      if (slow) {
        assert.equal(payload.oobCode, 'first-publisher-code');
        publisherExchanges++;
        t.mock.timers.tick(7_000);
      }
      address = payload.email;
      const localId = 'uid-for-' + address;
      const claims = Buffer.from(JSON.stringify({
        aud: 'fixture', iss: 'https://securetoken.google.com/fixture', sub: localId, firebase: { tenant },
      })).toString('base64url');
      return Response.json({ idToken: 'header.' + claims + '.signature', localId });
    }
    assert.ok(url.pathname.endsWith(':lookup'));
    if (slow) t.mock.timers.tick(7_000);
    assert.match(payload.idToken, /^header\.[\w-]+\.signature$/);
    return Response.json({ users: [{ localId: 'uid-for-' + address, email: address, emailVerified: verified }] });
  });
  const target = () => destination(new URLSearchParams({ project: 'fixture' }));
  await sendSignInLink({ email: stranger }, target());
  await sendSignInLink({ email: publisher }, target());
  assert.equal(mail, 1);
  await assert.rejects(redeemSignInLink({ email: publisher, code: 'fixture' }), { status: 403 });
  assert.deepEqual(roster, []);
  verified = true;
  tenant = 'different-tenant';
  await assert.rejects(redeemSignInLink({ email: publisher, code: 'fixture' }), { status: 403 });
  tenant = 'fixture-tenant';
  const outsider = await redeemSignInLink({ email: stranger, code: 'fixture' });
  assert.deepEqual(roster, []);
  const { call } = await workspaceRoute();
  slow = true;
  const query = '?project=project&task=task';
  continueUrl = appOrigin + '/' + query + '&signin=link';
  const linkStarted = Date.now();
  const link = await call('auth/link', { query, data: { email: publisher } });
  assert.equal(link.status, 200);
  assert.deepEqual(await link.json(), { accepted: true });
  assert.equal(Date.now() - linkStarted, 14_000);
  assert.equal(mail, 2);
  assert.deepEqual(roster, []);

  const started = Date.now();
  const response = await call('auth/redeem', { query, data: { email: publisher, code: 'first-publisher-code' } });
  assert.equal(Date.now() - started, 21_000);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { signedIn: true, destination: appOrigin + '/' + query });
  const cookie = response.cookies.get('__Host-harborstep').value;
  const first = await session(cookie);
  const opened = await call('projects/project', { headers: { Cookie: '__Host-harborstep=' + cookie } });
  assert.equal(opened.status, 200);
  assert.equal((await opened.json()).tasks[0].id, 'task');
  assert.equal(publisherExchanges, 1);
  assert.equal(claimsWritten, 1);
  assert.equal(roster.length, 1);
  assert.equal(roster[0].subject, first.subject);
  assert.notEqual(first.subject, outsider.subject);
  assert.deepEqual(await session(await sessionValue(first)), first);
  assert.equal(await session(cookie + 'changed'), undefined);
});

test('auth budgets stop work for exhausted requesters and link destinations', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-02T12:00:00Z') });
  const publisher = 'publisher-budget@example.test';
  const localId = 'budget-fixture-id';
  const counters = { reads: 0, publisher: 0, mail: 0, exchanges: 0, lookups: 0 };
  environment(t);
  process.env.TRUSTED_CLIENT_IP_HEADER = 'x-fixture-client-ip';
  process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER = publisherMount(t, {
    requestPreviewOwner() {
      counters.publisher++;
      return publisher;
    },
  });
  t.mock.method(Pool.prototype, 'query', async query => {
    assert.match(query, /^SELECT/);
    counters.reads++;
    const data = JSON.stringify({ plans: [], projects: [], invites: [], mail: [] });
    return { rows: [{ revision: '0', data, leads: '[]' }] };
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const action = new URL(url).pathname.split(':').at(-1);
    const payload = JSON.parse(options.body);
    if (action === 'sendOobCode') {
      counters.mail++;
      assert.equal(payload.email, publisher);
      return Response.json({});
    }
    if (action === 'signInWithEmailLink') {
      counters.exchanges++;
      if (payload.oobCode !== 'valid-fixture') return new Response(null, { status: 400 });
      const claims = Buffer.from(JSON.stringify({
        aud: 'fixture', iss: 'https://securetoken.google.com/fixture', sub: localId,
        firebase: { tenant: 'fixture-tenant' },
      })).toString('base64url');
      return Response.json({ localId, idToken: 'header.' + claims + '.signature' });
    }
    assert.equal(action, 'lookup');
    counters.lookups++;
    return Response.json({ users: [{ localId, email: former, emailVerified: true }] });
  });
  const { call } = await workspaceRoute();
  const link = (ip, email) => call('auth/link', { headers: { 'x-fixture-client-ip': ip }, data: { email } });
  const redeem = (ip, code) => call('auth/redeem', {
    headers: { 'x-fixture-client-ip': ip }, data: { email: former, code },
  });
  const blocked = async request => {
    const before = { ...counters };
    assert.equal((await request()).status, 429);
    assert.deepEqual(counters, before, 'A throttled request must stop before downstream work');
  };

  for (let i = 0; i < 8; i++) {
    assert.equal((await link('192.0.2.1', `unknown-${i}@example.test`)).status, 200);
  }
  await blocked(() => link('192.0.2.1', publisher));
  assert.equal((await link('192.0.2.2', publisher)).status, 200);
  assert.equal((await link('192.0.2.3', publisher)).status, 200);
  assert.equal((await link('192.0.2.4', publisher)).status, 200);
  assert.equal(counters.mail, 3);
  await blocked(() => link('192.0.2.5', '  ' + publisher.toUpperCase() + '  '));

  for (let i = 0; i < 12; i++) {
    assert.equal((await redeem('192.0.2.1', 'expired-fixture')).status, 401);
  }
  assert.equal(counters.exchanges, 12);
  await blocked(() => redeem('192.0.2.1', 'valid-fixture'));
  const independent = await redeem('192.0.2.2', 'valid-fixture');
  assert.equal(independent.status, 200);
  assert.equal(session(independent.cookies.get('__Host-harborstep')?.value)?.email, former);

  const beforeOversize = { ...counters };
  assert.equal((await link('192.0.2.2', 'a'.repeat(2048))).status, 413);
  assert.equal((await redeem('192.0.2.2', 'a'.repeat(16 * 1024))).status, 413);
  assert.deepEqual(counters, beforeOversize);

  t.mock.timers.tick(60_000);
  assert.equal((await link('192.0.2.1', publisher)).status, 200);
  assert.equal((await redeem('192.0.2.1', 'valid-fixture')).status, 200);
});

test('auth requester fallback applies on unbound ingress and on missing or invalid addresses', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-02T12:02:00Z') });
  mailFixture(t, { plans: [], projects: [], invites: [], mail: [] });
  const { call } = await workspaceRoute();
  const link = (index, headers) => call('auth/link', {
    headers, data: { email: `fallback-${index}@example.test` },
  });
  for (let i = 0; i < 30; i++) {
    assert.equal((await link(i, { 'x-fixture-client-ip': '192.0.2.10' })).status, 200);
  }
  const reads = Pool.prototype.query.mock.callCount();
  assert.equal((await link(30, { 'x-fixture-client-ip': '192.0.2.11' })).status, 429);
  process.env.TRUSTED_CLIENT_IP_HEADER = 'x-fixture-client-ip';
  assert.equal((await link(31, {})).status, 429);
  assert.equal((await link(32, { 'x-fixture-client-ip': '192.0.2.11, 192.0.2.12' })).status, 429);
  assert.equal(Pool.prototype.query.mock.callCount(), reads);
  assert.equal((await link(33, { 'x-fixture-client-ip': '192.0.2.11' })).status, 200);
});

test('auth links preserve only safe same-origin destinations', () => {
  const target = appOrigin + '/?invite=fixture&signin=link';
  const link = 'https://fixture.firebaseapp.com/__/auth/action?' + new URLSearchParams({ continueUrl: target, oobCode: 'fixture-code' });
  assert.deepEqual(readSignInLink(link, appOrigin), { code: 'fixture-code', query: 'invite=fixture' });
  assert.deepEqual(readSignInLink('https://fixture.example/?link=' + encodeURIComponent(link), appOrigin),
    { code: 'fixture-code', query: 'invite=fixture' });
  assert.equal(readSignInLink(link, 'https://elsewhere.example'), undefined);
});

test('logout revokes workspace reads and writes for only the signed-out session', async t => {
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  let databaseAvailable = false;
  const fixture = mailFixture(t, state, {
    beforeRevoke() {
      if (!databaseAvailable) throw new Error('Session fixture unavailable');
    },
  });
  const { objects } = evidenceStorageFixture(t);
  const { call } = await workspaceRoute();
  const first = { Cookie: '__Host-harborstep=' + await sessionValue(lead) };
  const second = { Cookie: '__Host-harborstep=' + await sessionValue(lead) };
  assert.ok(first.Cookie !== second.Cookie);
  assert.equal((await call('projects/project', { headers: first })).status, 200);
  assert.equal((await call('projects/project', { headers: second })).status, 200);

  const failed = await call('auth/logout', { headers: first, data: {} });
  assert.equal(failed.status, 502);
  assert.equal(failed.headers.has('set-cookie'), false);
  assert.equal((await call('projects/project', { headers: first })).status, 200);
  databaseAvailable = true;

  const logout = () => call('auth/logout', { headers: first, data: {} });
  const signedOut = await logout();
  assert.equal(signedOut.status, 200);
  assert.deepEqual(await signedOut.json(), { signedOut: true });
  assert.equal(signedOut.cookies.get('__Host-harborstep').maxAge, 0);
  assert.equal((await logout()).status, 200);

  const comment = { action: 'comment', project: 'project', task: 'task', text: 'Fixture comment' };
  assert.equal((await call('projects/project', { headers: first })).status, 401);
  assert.equal((await call('', { headers: first })).status, 401);
  assert.equal((await call('', { headers: first, data: comment })).status, 401);
  assert.equal((await call('evidence/project/task/file', { headers: first })).status, 401);
  const upload = headers => call('evidence/project/task', {
    headers: { ...headers, 'X-Evidence-Name': 'notes.txt', 'X-Evidence-Key': 'logout-regression' },
    rawBody: new Uint8Array([1, 2, 3]),
  });
  assert.equal((await upload(first)).status, 401);
  assert.equal(objects.size, 0);
  assert.deepEqual(fixture.workspace().projects[0].tasks[0].comments, []);

  assert.equal((await call('projects/project', { headers: second })).status, 200);
  assert.equal((await call('', { headers: second, data: comment })).status, 200);
  assert.equal(fixture.workspace().projects[0].tasks[0].comments[0].text, comment.text);
  assert.equal((await upload(second)).status, 201);
  assert.equal(objects.size, 1);
});

test('fresh contacts can sign in before an invitation expires or is superseded', async t => {
  const cedar = { ...structuredClone(project), id: 'cedar', contacts: {} };
  const vale = { ...structuredClone(project), id: 'vale', contacts: {} };
  const state = { plans: [], projects: [cedar, vale], invites: [], mail: [] };
  const signInMail = [];
  const fixture = mailFixture(t, state, {
    storage(address, options) {
      const url = new URL(address);
      assert.equal(url.origin + url.pathname, identityOrigin + '/v1/accounts:sendOobCode');
      const { email, continueUrl, requestType } = JSON.parse(options.body);
      assert.equal(requestType, 'EMAIL_SIGNIN');
      signInMail.push({ email, continueUrl });
      return new Response(null, { status: 200 });
    },
  });
  const invite = async (project, email) => {
    const message = await change((workspace, leads) => apply(workspace, lead, { action: 'invite', project, email }, leads));
    return fixture.workspace().mail.find(row => row.id === message).token;
  };
  const { call } = await workspaceRoute();
  const request = async (email, invite) => {
    const response = await call('auth/link', { query: '?invite=' + invite, data: { email } });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { accepted: true });
  };
  const cedarActor = { email: former, subject: 'cedar-contact' };
  const valeActor = { email: current, subject: 'vale-contact' };
  const cedarFirst = await invite(cedar.id, former);
  const valeFirst = await invite(vale.id, current);
  await request(current, valeFirst);
  await change(workspace => {
    workspace.invites.find(row => row.digest === digest(valeFirst)).expires = new Date(0).toISOString();
  });
  await request(current, valeFirst);
  const redeem = (actor, token) => change((workspace, leads) => apply(workspace, actor, { action: 'redeem', token }, leads));
  await assert.rejects(redeem(valeActor, valeFirst), { status: 410, message: /ask your project lead/i });
  assert.equal(await redeem(valeActor, await invite(vale.id, current)), vale.id);
  await request(former, cedarFirst);
  const cedarReplacement = await invite(cedar.id, former);
  await request(former, cedarFirst);
  assert.deepEqual(signInMail, [
    { email: current, continueUrl: appOrigin + '/?invite=' + valeFirst + '&signin=link' },
    { email: former, continueUrl: appOrigin + '/?invite=' + cedarFirst + '&signin=link' },
  ]);
  await assert.rejects(redeem(cedarActor, cedarFirst), { status: 410, message: /ask your project lead/i });
  await assert.rejects(redeem(valeActor, cedarReplacement), { status: 403, message: /switch accounts/i });
  assert.equal(await redeem(cedarActor, cedarReplacement), cedar.id);
});

test('ordinary managed ticks after both transfers deliver each task only to its new owner', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-01T12:00:00Z') });
  const cedar = { ...structuredClone(project), id: 'cedar' };
  const vale = { ...structuredClone(project), id: 'vale' };
  cedar.tasks[0].id = 'cedar-task';
  vale.tasks[0].id = 'vale-task';
  vale.tasks[0].assignee = current;
  const state = { plans: [], projects: [cedar, vale], invites: [], mail: [] };
  queueReminders(state, [lead], new Date());
  const fixture = mailFixture(t, state);
  await change((workspace, leads) => {
    for (const [project, assignee] of [[cedar.id, current], [vale.id, former]]) {
      const [task] = workspace.projects.find(item => item.id === project).tasks;
      apply(workspace, lead, { ...task, action: 'edit-task', project, task: task.id, version: 0, assignee }, leads);
    }
  });
  assert.deepEqual(await runReminders('first'), { sent: 2, failed: 0, remaining: 0 });
  assert.deepEqual(await runReminders('repeat'), { sent: 0, failed: 0, remaining: 0 });
  assert.equal(fixture.requests.length, 2);
  const delivered = [...fixture.accepted.values()].map(body => {
    const { to, text } = JSON.parse(body);
    const link = new URL(text.match(/https:\/\/[^\s]+/)[0]);
    assert.equal(link.origin, appOrigin);
    return [link.searchParams.get('project'), link.searchParams.get('task'), to];
  });
  assert.deepEqual(delivered, [[cedar.id, 'cedar-task', [current]], [vale.id, 'vale-task', [former]]]);
});

test('lead redemption establishes the original session before Scheduler and a later workspace read retries registration', async t => {
  const subject = 'identity-platform:' + digest(JSON.stringify(['fixture', 'fixture-tenant', 'lead-uid']));
  const roster = [{ ...lead, subject }];
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  let exchanges = 0;
  const fixture = mailFixture(t, state, {
    roster,
    storage(address, options) {
      const url = new URL(address);
      assert.equal(url.origin, identityOrigin);
      const body = JSON.parse(options.body);
      if (url.pathname.endsWith(':signInWithEmailLink')) {
        assert.equal(++exchanges, 1);
        assert.equal(body.oobCode, 'one-time-code');
        const claims = { aud: 'fixture', iss: 'https://securetoken.google.com/fixture', sub: 'lead-uid',
          firebase: { tenant: 'fixture-tenant' } };
        return Response.json({ idToken: 'header.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fixture',
          localId: 'lead-uid' });
      }
      assert.ok(url.pathname.endsWith(':lookup'));
      assert.ok(body.idToken);
      return Response.json({ users: [{ localId: 'lead-uid', email: lead.email, emailVerified: true }] });
    },
  });
  let schedules = 0;
  const schedulerStarted = Promise.withResolvers();
  const schedulerRelease = Promise.withResolvers();
  t.mock.method(SchedulerClient.prototype, 'send', async command => {
    assert.ok(command instanceof CreateScheduleCommand);
    if (++schedules === 1) {
      schedulerStarted.resolve();
      await schedulerRelease.promise;
      throw new DOMException('Scheduler fixture timed out', 'TimeoutError');
    }
    return { ScheduleArn: 'arn:aws:scheduler:us-east-1:123456789012:schedule/fixture/' + command.input.Name };
  });
  const { call, afterTasks } = await workspaceRoute();
  const destination = '?project=project&task=task';
  const redemption = call('auth/redeem', { query: destination, data: { email: lead.email, code: 'one-time-code' } });
  const response = await Promise.race([
    redemption, schedulerStarted.promise.then(() => assert.fail('Scheduler started before the session response')),
  ]);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { signedIn: true, destination: appOrigin + '/' + destination });
  const cookie = response.cookies.get('__Host-harborstep').value;
  const headers = { Cookie: '__Host-harborstep=' + cookie };
  assert.equal((await session(cookie)).subject, subject);
  const opened = await call('', { headers });
  assert.equal(opened.status, 200);
  assert.equal((await opened.json()).actor.lead, true);
  assert.equal(schedules, 0);
  const registration = afterTasks.shift()();
  try {
    await Promise.race([schedulerStarted.promise, registration.then(() => assert.fail('Scheduler did not start'))]);
    const task = await call('projects/project', { headers });
    assert.equal(task.status, 200);
    assert.equal((await task.json()).tasks[0].id, 'task');
  } finally {
    schedulerRelease.resolve();
    await registration;
  }
  assert.equal(fixture.workspace().reminderSchedule, undefined);
  assert.equal((await call('', { headers })).status, 200);
  await afterTasks.shift()();
  assert.ok(fixture.workspace().reminderSchedule?.arn);
  assert.equal(schedules, 2);
  assert.equal(exchanges, 1);
});

test('launch and invitation retries finish while a failed schedule registration can recover after the response', async t => {
  const state = { plans: [], projects: [], invites: [], mail: [] };
  seedTemplate(state);
  const fixture = mailFixture(t, state);
  let schedules = 0;
  const schedulerStarted = Promise.withResolvers();
  const schedulerRelease = Promise.withResolvers();
  t.mock.method(SchedulerClient.prototype, 'send', async command => {
    assert.ok(command instanceof CreateScheduleCommand);
    if (++schedules === 1) {
      schedulerStarted.resolve();
      await schedulerRelease.promise;
      throw new DOMException('Scheduler fixture timed out', 'TimeoutError');
    }
    return { ScheduleArn: 'arn:aws:scheduler:us-east-1:123456789012:schedule/fixture/' + command.input.Name };
  });
  const { call, afterTasks } = await workspaceRoute();
  const deadline = Promise.withResolvers();
  const timer = setTimeout(() => deadline.reject(new Error('A mutation waited for Scheduler.')), 5_000);
  const submit = async data => {
    const response = await Promise.race([call('', { actor: lead, data }), deadline.promise]);
    assert.equal(response.status, 200);
    return response.json();
  };
  const launch = { action: 'launch', name: 'Cedar launch', customer: 'Cedar Tools', plan: state.plans[0].id, launchKey: 'launch-one' };
  const registrations = [];
  try {
    const { result: projectId } = await Promise.race([
      submit(launch), schedulerStarted.promise.then(() => assert.fail('Scheduler started before the launch response')),
    ]);
    assert.equal(projectId, fixture.workspace().projects[0].id);
    assert.equal(afterTasks.length, 1);
    const registration = afterTasks.shift()();
    registrations.push(registration);
    await Promise.race([schedulerStarted.promise, registration.then(() => assert.fail('Scheduler did not start'))]);
    const opened = await call('projects/' + projectId, { actor: lead });
    assert.equal(opened.status, 200);
    assert.equal((await opened.json()).name, launch.name);
    assert.deepEqual(await submit(launch), { result: projectId });
    const invite = { action: 'invite', project: projectId, email: current, inviteKey: 'invite-one' };
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.deepEqual(await submit(invite), { delivery: 'accepted' });
    }
    assert.equal(fixture.workspace().projects.length, 1);
    assert.equal(fixture.workspace().invites.length, 1);
    assert.equal(fixture.requests.length, 1);
    assert.equal(fixture.accepted.size, 1);
    assert.equal(afterTasks.length, 3);
    registrations.push(...afterTasks.splice(0).map(register => register()));
    assert.equal(schedules, 1);
  } finally {
    clearTimeout(timer);
    schedulerRelease.resolve();
    await Promise.all(registrations);
  }
  assert.equal(fixture.workspace().reminderSchedule, undefined);
  assert.equal((await call('', { actor: lead })).status, 200);
  assert.equal(afterTasks.length, 1);
  await afterTasks.shift()();
  assert.ok(fixture.workspace().reminderSchedule?.arn);
  assert.equal(schedules, 2);
});

test('managed schedule retries confirmed rejections and skips completed or reassigned work', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-01T12:00:00Z') });
  const state = { plans: [], projects: [structuredClone(project)], invites: [], mail: [] };
  queueReminders(state, [lead], new Date());
  state.projects[0].tasks[0].assignee = current;
  state.projects[0].tasks.push({
    ...structuredClone(project.tasks[0]), id: 'completed', completedAt: new Date().toISOString(),
  });
  let schedules = 0;
  let reject = true;
  let event;
  const fixture = mailFixture(t, state, {
    send() {
      if (reject) return { status: 429 };
    },
    storage(url, options) {
      assert.equal(url, appOrigin + '/api/workspace/jobs/reminders');
      assert.equal(options.headers.Authorization, 'Bearer ' + event.authorization);
      return runReminders(options.headers['X-Harborstep-Invocation']).then(result => Response.json(result, { status: result.failed || result.remaining ? 503 : result.requiresReconciliation ? 409 : 200 }));
    },
  });
  t.mock.method(SchedulerClient.prototype, 'send', async command => {
    assert.ok(command instanceof CreateScheduleCommand);
    schedules++;
    const payload = command.input;
    assert.equal(payload.ScheduleExpression, 'rate(2 minutes)');
    assert.equal(payload.Target.Arn, process.env.HARBORSTEP_REMINDER_FUNCTION_ARN);
    assert.equal(payload.Target.RoleArn, process.env.AWS_SCHEDULER_EXECUTION_ROLE_ARN);
    event = JSON.parse(payload.Target.Input);
    return { ScheduleArn: 'arn:aws:scheduler:us-east-1:123456789012:schedule/fixture/' + payload.Name };
  });
  await ensureReminderSchedule();
  await ensureReminderSchedule();
  assert.equal(schedules, 1);
  await assert.rejects(handler(event, { awsRequestId: '10000000-0000-0000-0000-000000000001' }),
    /reminder sweep needs another attempt/);
  reject = false;
  await handler(event, { awsRequestId: '10000000-0000-0000-0000-000000000002' });
  await handler(event, { awsRequestId: '10000000-0000-0000-0000-000000000003' });
  assert.equal(fixture.requests.length, 2);
  assert.deepEqual(fixture.requests[0], fixture.requests[1]);
  assert.deepEqual([...fixture.accepted.values()].map(body => JSON.parse(body).to), [[current]]);
  assert.ok(fixture.workspace().reminderSchedule.lastRun);
  assert.equal(fixture.workspace().reminderSchedule.invocation, '10000000-0000-0000-0000-000000000003');
});

test('shared scheduling retains the platform-scoped ARN for this schedule and rejects a mismatched name', async t => {
  const state = { plans: [], projects: [], invites: [], mail: [] };
  const fixture = mailFixture(t, state);
  process.env.NEANDER_PUBLISHED_RUNTIME_SCHEDULING = '1';
  process.env.AWS_SCHEDULER_GROUP = 'neander-published-runtime';
  const group = process.env.AWS_SCHEDULER_GROUP;
  let arn;
  const send = t.mock.method(SchedulerClient.prototype, 'send', async command => {
    assert.ok(command instanceof CreateScheduleCommand);
    assert.equal(command.input.GroupName, group);
    assert.equal(command.input.Target.Arn, process.env.HARBORSTEP_REMINDER_FUNCTION_ARN);
    const name = send.mock.callCount() === 0 ? 'another-schedule' : command.input.Name;
    arn = `arn:aws:scheduler:us-east-1:123456789012:schedule/${group}/neander-${'a'.repeat(24)}-published-${digest(name).slice(0, 20)}`;
    return { ScheduleArn: arn };
  });
  await assert.rejects(ensureReminderSchedule(), { status: 502 });
  assert.equal(fixture.workspace().reminderSchedule, undefined);
  await ensureReminderSchedule();
  assert.equal(fixture.workspace().reminderSchedule.arn, arn);
  await ensureReminderSchedule();
  assert.equal(send.mock.callCount(), 2);
});
