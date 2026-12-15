import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, deferMail, evidenceFor, queueReminders, currentRecipient, snapshot } from '../lib/workflow.ts';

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

test('portal privacy applies to direct resources, invitation identity, and projected fields', () => {
  const { state, run, launch, invite } = fixture();
  const cedarProject = launch('Cedar Tools');
  const valeProject = launch('Vale Studio');
  const cedarToken = invite(cedarProject, cedar);
  const valeToken = invite(valeProject, vale);
  assert.throws(() => run(cedar, { action: 'redeem', token: valeToken }), status(404));
  assert.throws(() => run(cedar, { action: 'redeem', token: cedarToken }, new Date('2026-10-09')), status(404));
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

  run(lead, { ...review, action: 'edit-task', task: review.id, project: project.id, assignee: otherLead.email });
  assert.notEqual(currentRecipient(project, review, leads, later), lead.email);
  run(cedar, { action: 'redeem', token });
  queueReminders(state, leads, later);
  queueReminders(state, leads, later);
  assert.deepEqual(state.mail.filter(mail => mail.task === review.id && mail.to === otherLead.email).map(mail => mail.to), [otherLead.email]);
  assert.deepEqual(state.mail.filter(mail => mail.task === approval.id).map(mail => mail.to), [cedar.email]);
  run(cedar, { action: 'complete', project: project.id, task: approval.id });
  assert.equal(currentRecipient(project, approval, leads, later), '');
});

test('a plan rejects cyclic dependencies and edits preserve launched project data', () => {
  const { state, run, launch } = fixture();
  const project = launch('Vale Studio');
  const plan = state.plans[0];
  const tasks = plan.tasks.map(task => ({ ...task }));
  tasks[0].dependencies = ['review'];
  assert.throws(() => run(lead, { action: 'save-plan', id: plan.id, name: 'Cycle', tasks }), status(400));
  run(lead, { action: 'save-plan', id: plan.id, name: 'Pilot v2', tasks: [plan.tasks[0]] });
  assert.equal(project.plan, 'Pilot');
  assert.equal(project.tasks.length, 2);
  assert.equal(launch('Cedar Tools').tasks.length, 1);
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

test('replacing a pending invitation invalidates the earlier link', () => {
  const { state, run, launch, invite } = fixture();
  const project = launch('Cedar Tools');
  const first = invite(project, cedar);
  const second = invite(project, cedar);
  assert.notEqual(first, second);
  assert.equal(state.mail.filter(mail => mail.kind === 'invitation').length, 1);
  assert.throws(() => run(cedar, { action: 'redeem', token: first }), status(404));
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
  run(lead, { ...review, action: 'edit-task', project: project.id, task: review.id, owner: 'customer', assignee: cedar.email });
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
