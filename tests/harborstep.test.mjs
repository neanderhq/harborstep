import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { readAction } from '../lib/request-body.ts';
import { apply, deferMail, evidenceFor, queueReminders, currentRecipient, seedTemplate, snapshot } from '../lib/workflow.ts';

const lead = { email: 'lead@example.test', name: 'Pilot Lead', subject: 'lead', lead: true };
const otherLead = { email: 'owner@example.test', name: 'Current Owner', subject: 'owner', lead: true };
const cedar = { email: 'cedar@example.test', name: 'Cedar Contact', subject: 'cedar', lead: false };
const vale = { email: 'vale@example.test', name: 'Vale Contact', subject: 'vale', lead: false };
const leads = [lead, otherLead];
const start = new Date('2026-10-01T12:00:00Z');
const later = new Date('2026-10-04T12:00:00Z');
const empty = () => ({ plans: [], projects: [], invites: [], mail: [] });
const status = code => error => error.status === code;

function fixture() {
  const state = empty();
  const run = (actor, action, now = start) => apply(state, actor, action, leads, now);
  run(lead, { action: 'save-plan', name: 'Pilot', tasks: [
    { id: 'approval', title: 'Approve kickoff', milestone: 'Kickoff', days: 1, owner: 'customer', dependencies: [] },
    { id: 'review', title: 'Internal review', milestone: 'Launch', days: 2, owner: 'lead', dependencies: ['approval'] },
  ] });
  function launch(customer) {
    const key = run(lead, { action: 'launch', name: customer + ' onboarding', customer, plan: state.plans[0].id });
    return state.projects.find(item => item.id === key);
  }
  function invite(project, contact) {
    run(lead, { action: 'invite', project: project.id, email: contact.email });
    return state.mail.at(-1).token;
  }
  return { state, run, launch, invite };
}

test('go-live requires completion and the assigned customer clears the dependency', () => {
  const { state, run, launch, invite } = fixture();
  const project = launch('Cedar Tools');
  const [approval, review] = project.tasks;
  const token = invite(project, cedar);
  const change = (actor, action, task) => run(actor, { action, project: project.id, task: task?.id });
  assert.throws(() => change(lead, 'complete', review), status(409));
  assert.throws(() => change(lead, 'go-live'), status(409));
  assert.throws(() => change(cedar, 'complete', approval), status(404));

  assert.equal(run(cedar, { action: 'redeem', token }), project.id);
  run(cedar, { action: 'comment', project: project.id, task: approval.id, text: 'Approved using sample evidence.' });
  change(cedar, 'complete', approval);

  const reopened = snapshot(JSON.parse(JSON.stringify(state)), lead, leads, later).projects[0];
  assert.equal(reopened.tasks[0].comments[0].text, 'Approved using sample evidence.');
  assert.equal(reopened.tasks[1].blocked, false);
  assert.equal(reopened.tasks[0].due, '2026-10-02');
  change(lead, 'complete', review);
  assert.throws(() => change(lead, 'reopen', approval), status(409));
  assert.throws(() => change(cedar, 'go-live'), status(404));
  change(lead, 'go-live');
  assert.equal(snapshot(state, lead, leads).projects[0].liveAt, start.toISOString());
});

test('creation keys survive storage and distinguish plan and comment retries from new submissions', () => {
  const { state, run, launch, invite } = fixture();
  const project = launch('Cedar Tools');
  run(cedar, { action: 'redeem', token: invite(project, cedar) });
  const plan = { action: 'save-plan', name: 'Retry plan', tasks: state.plans[0].tasks, creationKey: 'plan-form' };
  const comment = { action: 'comment', project: project.id, task: project.tasks[0].id, text: 'Review this.', creationKey: 'comment-form' };
  run(lead, plan);
  run(cedar, comment);
  const reopened = JSON.parse(JSON.stringify(state));
  const submit = (actor, input) => apply(reopened, actor, input, leads, later);
  submit(lead, plan);
  submit(cedar, comment);
  assert.equal(reopened.plans.length, 2);
  assert.equal(reopened.projects[0].tasks[0].comments.length, 1);
  assert.throws(() => submit(lead, { ...plan, name: 'Changed plan' }), status(409));
  assert.throws(() => submit(cedar, { ...comment, text: 'Changed comment' }), status(409));
  assert.throws(() => submit(vale, comment), status(404));
  submit(otherLead, plan);
  submit(cedar, { ...comment, creationKey: 'new-comment-form' });
  const view = snapshot(reopened, lead, leads);
  assert.equal(view.plans.length, 3);
  assert.equal(view.projects[0].tasks[0].comments.length, 2);
  assert.ok(!JSON.stringify(view).includes('creationRequest'));
});

test('portal privacy applies to direct resources, invitation identity, and projected fields', () => {
  const { state, run, launch, invite } = fixture();
  const cedarProject = launch('Cedar Tools');
  const valeProject = launch('Vale Studio');
  const cedarToken = invite(cedarProject, cedar);
  const valeToken = invite(valeProject, vale);
  assert.throws(() => run(cedar, { action: 'redeem', token: valeToken }), status(403));
  assert.throws(() => run(cedar, { action: 'redeem', token: cedarToken }, new Date('2026-10-09')), status(410));
  run(cedar, { action: 'redeem', token: cedarToken });
  run(vale, { action: 'redeem', token: valeToken });
  assert.throws(() => run({ ...cedar, subject: 'different-user' }, { action: 'redeem', token: cedarToken }), status(404));

  const [approval, review] = cedarProject.tasks;
  approval.files.push({ id: 'shared', name: 'shared.txt', visibility: 'customer', size: 6 });
  approval.files.push({ id: 'internal', name: 'internal.txt', visibility: 'lead', size: 6 });
  review.files.push({ id: 'review', name: 'review.txt', visibility: 'lead', size: 6 });
  const view = snapshot(state, cedar, leads);
  assert.deepEqual(view.projects.map(project => project.customer), ['Cedar Tools']);
  assert.deepEqual(view.projects[0].tasks.map(task => task.title), ['Approve kickoff']);
  assert.deepEqual(view.projects[0].tasks[0].files.map(file => file.name), ['shared.txt']);
  assert.deepEqual(view.projects[0].tasks[0].dependencies, []);
  assert.deepEqual(view.projects[0].contacts, []);
  assert.deepEqual(view.projects[0].contactNames, {});
  assert.equal(snapshot(state, lead, leads).projects[0].contactNames[cedar.email], cedar.name);
  assert.deepEqual(view.leads, []);
  assert.deepEqual(view.plans, []);
  assert.equal(evidenceFor(state, cedar, cedarProject.id, approval.id, 'shared').name, 'shared.txt');
  assert.throws(() => evidenceFor(state, cedar, cedarProject.id, approval.id, 'internal'), status(404));
  assert.throws(() => evidenceFor(state, cedar, cedarProject.id, review.id, 'review'), status(404));
  assert.throws(() => evidenceFor(state, vale, cedarProject.id, approval.id, 'shared'), status(404));
  assert.throws(() => run(cedar, { action: 'complete', project: valeProject.id, task: valeProject.tasks[0].id }), status(404));
});

test('daily reminders are deduplicated and queued for the current owner after reassignment', () => {
  const { state, run, launch, invite } = fixture();
  const project = launch('Cedar Tools');
  const [approval, review] = project.tasks;
  const token = invite(project, cedar);
  queueReminders(state, leads, later);
  assert.equal(state.mail.filter(mail => mail.kind === 'reminder').length, 1);
  assert.equal(currentRecipient(project, approval, leads, later), '');
  assert.equal(currentRecipient(project, review, leads, later), lead.email);

  run(lead, { ...review, action: 'edit-task', task: review.id, project: project.id, version: 0, assignee: otherLead.email });
  assert.notEqual(currentRecipient(project, review, leads, later), lead.email);
  run(cedar, { action: 'redeem', token });
  queueReminders(state, leads, later);
  queueReminders(state, leads, later);
  assert.deepEqual(state.mail.filter(mail => mail.task === review.id && mail.to === otherLead.email).map(mail => mail.to), [otherLead.email]);
  assert.deepEqual(state.mail.filter(mail => mail.task === approval.id).map(mail => mail.to), [cedar.email]);
  run(cedar, { action: 'complete', project: project.id, task: approval.id });
  assert.equal(currentRecipient(project, approval, leads, later), '');
});

test('a plan rejects cycles and editing it preserves both assigned launches when reopened', () => {
  const { state, run, launch } = fixture();
  const projects = [launch('Cedar Tools'), launch('Vale Studio')];
  const plan = state.plans[0];
  for (const [index, actor] of [cedar, vale].entries()) {
    run(lead, { action: 'invite', project: projects[index].id, email: actor.email });
    run(actor, { action: 'redeem', token: state.mail.at(-1).token });
  }
  const expected = snapshot(state, lead, leads, later).projects;
  assert.equal(new Set(projects.flatMap(project => project.tasks.map(task => task.id))).size, 4);
  for (const [index, project] of projects.entries()) {
    assert.deepEqual(project.tasks.map(task => [task.milestone, task.owner, task.assignee, task.due, task.dependencies]), [
      ['Kickoff', 'customer', [cedar, vale][index].email, '2026-10-02', []],
      ['Launch', 'lead', lead.email, '2026-10-03', [project.tasks[0].id]],
    ]);
  }
  const tasks = plan.tasks.map(task => ({ ...task }));
  tasks[0].dependencies = ['review'];
  assert.throws(() => run(lead, { action: 'save-plan', id: plan.id, name: 'Cycle', tasks }), status(400));
  run(lead, { action: 'save-plan', id: plan.id, version: 0, name: 'Pilot v2',
    tasks: [{ ...plan.tasks[0], milestone: 'Revised kickoff', days: 7, owner: 'lead' }] });
  assert.deepEqual(snapshot(JSON.parse(JSON.stringify(state)), lead, leads, later).projects, expected);
  assert.equal(launch('Third customer').tasks.length, 1);
});

test('synthetic pilot initialization is idempotent and preserves saved changes', () => {
  const state = empty();
  apply(state, lead, { action: 'sample' }, leads, start);
  const first = state.projects[0];
  apply(state, lead, { action: 'complete', project: first.id, task: first.tasks[0].id }, leads, later);
  apply(state, lead, { action: 'sample' }, leads, later);
  assert.deepEqual(state.projects.map(item => item.customer), ['Cedar Tools', 'Vale Studio']);
  assert.equal(state.projects[0].id, first.id);
  assert.equal(state.projects[0].tasks[0].completedAt, later.toISOString());
});

test('template initialization seeds a reusable plan once without creating identities or mail', () => {
  const state = empty();
  seedTemplate(state);
  const [plan] = state.plans;
  assert.equal(plan.name, 'Pilot onboarding');
  assert.deepEqual(plan.tasks[2].dependencies, [plan.tasks[1].id]);
  assert.deepEqual([state.projects, state.invites, state.mail], [[], [], []]);
  plan.name = 'Edited plan';
  seedTemplate(state);
  assert.deepEqual(state.plans.map(item => [item.id, item.name]), [[plan.id, 'Edited plan']]);
  state.plans.length = 0;
  seedTemplate(state);
  assert.equal(state.plans.length, 0);

  const existing = fixture().state;
  const before = structuredClone(existing);
  seedTemplate(existing);
  assert.deepEqual(existing, before);
});

test('replacing a pending invitation invalidates the earlier link', () => {
  const { state, run, launch, invite } = fixture();
  const project = launch('Cedar Tools');
  const first = invite(project, cedar);
  const second = invite(project, cedar);
  assert.notEqual(first, second);
  assert.equal(state.mail.filter(mail => mail.kind === 'invitation').length, 1);
  assert.throws(() => run(cedar, { action: 'redeem', token: first }), status(410));
  assert.equal(run(cedar, { action: 'redeem', token: second }), project.id);
  assert.equal(run(cedar, { action: 'redeem', token: second }), project.id);
});

test('reclassifying an internal task preserves private comments and evidence', () => {
  const { state, run, launch, invite } = fixture();
  const project = launch('Cedar Tools');
  const [, review] = project.tasks;
  const token = invite(project, cedar);
  run(cedar, { action: 'redeem', token });
  run(lead, { action: 'comment', project: project.id, task: review.id, text: 'Internal discussion' });
  review.files.push({ id: 'internal', name: 'internal.txt', visibility: 'lead', size: 8 });
  run(lead, { ...review, action: 'edit-task', project: project.id, task: review.id, version: 0, owner: 'customer', assignee: cedar.email });
  const draft = { action: 'comment', project: project.id, task: review.id, text: 'Draft before reassignment' };
  run(lead, { ...draft, visibility: 'lead' });
  run(lead, draft);
  assert.equal(snapshot(state, lead, leads).projects[0].tasks[1].comments.length, 3);
  const sharedTask = snapshot(state, cedar, leads).projects[0].tasks.find(task => task.id === review.id);
  assert.deepEqual(sharedTask.comments, []);
  assert.deepEqual(sharedTask.files, []);
  run(lead, { ...draft, visibility: 'customer', text: 'Shared reply' });
  assert.deepEqual(snapshot(state, cedar, leads).projects[0].tasks[1].comments.map(item => item.text), ['Shared reply']);
  assert.throws(() => evidenceFor(state, cedar, project.id, review.id, 'internal'), status(404));
});

test('a failed delivery batch cannot starve the next recipient', () => {
  const state = empty();
  state.mail = Array.from({ length: 21 }, (_, id) => ({ id: String(id) }));
  for (const item of state.mail.slice(0, 20)) deferMail(state, item.id);
  assert.equal(state.mail[0].id, '20');
  assert.equal(new Set(state.mail.map(item => item.id)).size, 21);
});

test('a lead who loses the role cannot publish a stale internal draft to a contact', () => {
  const { state, run, launch, invite } = fixture();
  const project = launch('Cedar Tools');
  const task = project.tasks[0];
  run(cedar, { action: 'redeem', token: invite(project, cedar) });
  run(vale, { action: 'redeem', token: invite(project, vale) });
  const draft = { action: 'comment', project: project.id, task: task.id, visibility: 'lead', text: 'Internal draft' };
  assert.equal(snapshot(state, { ...cedar, lead: true }, leads).actor.lead, true);
  assert.throws(() => run(cedar, draft), status(403));
  run(lead, { ...task, action: 'edit-task', project: project.id, task: task.id, assignee: vale.email });
  assert.deepEqual(snapshot(state, vale, leads).projects[0].tasks[0].comments, []);
  assert.deepEqual(task.comments, []);
});

test('two leads editing the same task and plan cannot overwrite the first save', () => {
  const { state, run, launch } = fixture();
  const project = launch('Cedar Tools');
  const first = snapshot(state, lead, leads);
  const stale = snapshot(state, otherLead, leads);
  const edit = { action: 'edit-task', project: project.id, task: project.tasks[1].id };
  run(lead, { ...first.projects[0].tasks[1], ...edit, assignee: otherLead.email });
  const conflict = error => error.status === 409 && /reopen/.test(error.message);
  assert.throws(() => run(otherLead, { ...stale.projects[0].tasks[1], ...edit, title: 'Stale title edit' }), conflict);
  assert.equal(project.tasks[1].assignee, otherLead.email);
  assert.equal(project.tasks[1].title, 'Internal review');
  run(lead, { ...first.plans[0], action: 'save-plan', name: 'New plan name' });
  assert.throws(() => run(otherLead, { ...stale.plans[0], action: 'save-plan', tasks: stale.plans[0].tasks.slice(0, 1) }), conflict);
  assert.equal(state.plans[0].name, 'New plan name');
  assert.equal(state.plans[0].tasks.length, 2);
});

test('retrying the same launch after the committed response is lost returns its original project', () => {
  const { state } = fixture();
  const payload = { action: 'launch', name: 'Cedar launch', customer: 'Cedar Tools',
    plan: state.plans[0].id, launchKey: randomUUID() };
  apply(state, lead, payload, leads, start);
  const persisted = JSON.parse(JSON.stringify(state));
  const result = apply(persisted, lead, payload, leads, later);
  assert.equal(result, state.projects[0].id);
  assert.deepEqual(persisted.projects, state.projects);
  assert.throws(() => apply(persisted, lead, { ...payload, name: 'Different launch' }, leads), status(409));
});

test('the action reader accepts a dense 60-task plan and launch preserves all 1,770 edges', async () => {
  const state = empty();
  const ids = Array.from({ length: 60 }, () => randomUUID());
  const tasks = ids.map((id, index) => ({
    id, title: 'Task ' + index, milestone: 'Pilot', owner: 'lead', days: index, dependencies: ids.slice(0, index),
  }));
  const encoded = JSON.stringify({ action: 'save-plan', name: 'Complete graph', tasks });
  assert.ok(Buffer.byteLength(encoded) > 64 * 1024);
  const request = new Request('https://harborstep.example.test/api/workspace', { method: 'POST', body: encoded });
  apply(state, lead, await readAction(request), leads, start);
  apply(state, lead, { action: 'launch', plan: state.plans[0].id, name: 'Dense project', customer: 'Cedar Tools' }, leads, start);
  const reopened = snapshot(JSON.parse(JSON.stringify(state)), lead, leads, start).projects[0].tasks;
  assert.equal(reopened.length, 60);
  const newIds = reopened.map(task => task.id);
  for (const [index, task] of reopened.entries()) assert.deepEqual(task.dependencies, newIds.slice(0, index));
});

test('the replacement invite can transfer stranded tasks and preserves assignments with access', () => {
  const { state, run, launch, invite } = fixture();
  const project = launch('Cedar Tools');
  invite(project, cedar);
  const [task, internal] = project.tasks;
  const active = { ...vale, email: 'active@example.test' };
  run(lead, { action: 'invite', project: project.id, email: active.email }, later);
  run(active, { action: 'redeem', token: state.mail.at(-1).token }, later);
  run(lead, { ...internal, action: 'edit-task', project: project.id, task: internal.id,
    version: 0, owner: 'customer', assignee: active.email }, later);
  const expired = new Date('2026-10-10T12:00:00Z');
  run(lead, { action: 'invite', project: project.id, email: vale.email, replaceUnavailable: true }, expired);
  run(vale, { action: 'redeem', token: state.mail.at(-1).token }, expired);
  assert.equal(task.assignee, vale.email);
  assert.deepEqual(snapshot(state, vale, leads, expired).projects[0].tasks.map(item => item.id), [task.id]);
  assert.deepEqual(snapshot(state, active, leads, expired).projects[0].tasks.map(item => item.id), [internal.id]);
});
