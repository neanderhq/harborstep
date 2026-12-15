import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { chromium } from '@playwright/test';

const environment = process.env.HARBORSTEP_PROBE_ENVIRONMENT;
const source = process.env.HARBORSTEP_PROBE_SOURCE;
const origin = process.env.HARBORSTEP_PROBE_ORIGIN;
const cedarEmail = process.env.HARBORSTEP_PROBE_CEDAR_EMAIL?.toLowerCase();
const valeEmail = process.env.HARBORSTEP_PROBE_VALE_EMAIL?.toLowerCase();
const sourceEvidence = process.env.HARBORSTEP_PROBE_SOURCE_EVIDENCE;
if (!['managed-preview', 'staging-publish'].includes(environment) ||
    !/^[a-f0-9]{40}$/.test(source ?? '') || !sourceEvidence || !cedarEmail || !valeEmail ||
    cedarEmail === valeEmail || !origin?.startsWith('https://') || new URL(origin).origin !== origin ||
    !process.stdin.isTTY) {
  process.stderr.write('Set the probe environment, deployed source SHA and evidence reference, HTTPS origin, and two distinct controlled contact emails. Run interactively.\n');
  process.exit(2);
}

const run = 'Pilot ' + randomUUID().slice(0, 8);
const api = origin + '/api/workspace';
const checks = {
  'fresh-managed-entry': 'unverified', 'plans-projects-and-overdue': 'unverified', 'saved-launch-isolation': 'unverified',
  'go-live': 'unverified', 'portal-privacy': 'unverified', 'scheduled-reminders': 'unverified',
  'contact-evidence-and-comment': 'unverified', 'phone-layout-smoke': 'unverified',
  'app-first-invitation-email': 'unverified', 'app-replacement-invitation-email': 'unverified',
  'app-reminder-email': 'unverified', 'oidc-email-inventory': 'unverified',
  'replacement-invitation-redemption': 'unverified',
};
const emailEvidence = {};
const emailChecklist = 'Use the PR checklist for sender, recipient context, subject, HTML/text URL parity and actual client checks at 375 and 640 pixels with images disabled.';
let step = 'fresh-managed-entry';
let browser;
const operator = createInterface({ input: process.stdin, output: process.stderr });

async function cli(page, payload, status = 200) {
  const response = await page.request.post(api, { headers: { Origin: origin }, data: payload, maxRedirects: 0 });
  assert.equal(response.status(), status);
  return response.json();
}

async function get(page, path = '', status = 200) {
  const response = await page.request.get(api + path, { maxRedirects: 0 });
  assert.equal(response.status(), status);
  return response;
}

async function upload(page, project, task, visibility, name, text) {
  const response = await page.request.post(api + `/evidence/${project}/${task}`, {
    headers: { Origin: origin, 'X-Evidence-Visibility': visibility, 'X-Evidence-Name': name },
    data: Buffer.from(text),
    maxRedirects: 0,
  });
  assert.equal(response.status(), 201);
  return (await response.json()).id;
}

async function confirm(prompt) {
  assert.equal((await operator.question(prompt + ' Type yes to continue. ')).trim(), 'yes');
}

async function recordEmail(kind, description) {
  const reference = (await operator.question(
    `Enter a sanitized evidence record ID for ${description}, or press Enter to leave it unverified. ` +
    emailChecklist + ' Use an ID containing only letters, digits, dots, underscores or hyphens. ',
  )).trim();
  if (!reference) return;
  assert.match(reference, /^[\w.-]{1,100}$/);
  emailEvidence[kind] = reference;
  checks[kind] = 'operator-evidence-recorded';
}

async function contact(name, address, project, replacement = false) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  await page.goto(origin);
  await confirm(`In the ${name} browser, open the ${replacement ? 'superseded first' : 'actual'} Harborstep email invitation for ${run} at ${origin}, then sign in as the designated contact. Keep the invite link and credentials in the browser.`);
  assert.equal(new URL(page.url()).origin, origin);
  const result = await (await get(page)).json();
  assert.equal(result.actor.lead, false);
  assert.equal(result.actor.email, address);
  const invitation = page.getByRole('region', { name: 'Project invitation' });
  const accept = invitation.getByRole('button', { name: 'Accept invitation', exact: true });
  await accept.click({ timeout: 8000 });
  if (replacement) {
    assert.match(await invitation.getByRole('alert').textContent(), /This invitation is unavailable/);
    await confirm(`In the same browser, open the delivered invitation marked update 1 for ${project.name}. Confirm its recipient and project match the first email.`);
    assert.equal(new URL(page.url()).origin, origin);
    await accept.click({ timeout: 8000 });
  }
  await page.waitForURL(url => url.origin === origin && url.searchParams.get('project') === project.id);
  await page.getByRole('heading', { name: project.name }).waitFor();
  return page;
}

try {
  browser = await chromium.launch({ headless: false });
  const lead = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  lead.setDefaultTimeout(15000);
  const health = await lead.request.get(origin + '/api/health', { maxRedirects: 0 });
  assert.equal(health.status(), 200);
  assert.deepEqual(await health.json(), { status: 'ok' });
  await get(lead, '', 401);
  assert.equal((await lead.request.post(api + '/jobs/reminders', { maxRedirects: 0 })).status(), 401);
  await lead.goto(origin);
  await lead.getByRole('link', { name: 'Sign in to Harborstep' }).waitFor();
  await confirm('In this browser, sign in through the app with the designated Lead account.');
  const initial = await (await get(lead)).json();
  assert.equal(initial.actor.lead, true);
  assert.notEqual(initial.actor.email, cedarEmail);
  assert.notEqual(initial.actor.email, valeEmail);
  assert.equal(initial.plans.length + initial.projects.length, 0);
  checks[step] = 'passed';

  step = 'plans-projects-and-overdue';
  const name = run + ' plan';
  const tasks = [
    { id: 'approve', title: 'Approve checklist', milestone: 'Kickoff', owner: 'customer', days: 0, dependencies: [] },
    { id: 'review', title: 'Internal readiness review', milestone: 'Launch', owner: 'lead', days: 3, dependencies: ['approve'] },
  ];
  await lead.goto(origin + '/?view=plans');
  await lead.getByRole('button', { name: /New plan/ }).click();
  await lead.getByLabel('Plan name').fill(name);
  for (const [index, task] of tasks.entries()) {
    await lead.getByRole('button', { name: /Add task/ }).click();
    const group = lead.getByRole('group', { name: 'Task ' + (index + 1) });
    await group.getByLabel('Task title').fill(task.title);
    await group.getByLabel('Milestone').fill(task.milestone);
    await group.getByLabel('Owner').selectOption(task.owner);
    await group.getByLabel('Deadline').fill(String(task.days));
    if (index) await group.getByLabel('Dependencies').selectOption({ label: tasks[0].title });
  }
  await lead.getByRole('button', { name: 'Save plan' }).click();
  await lead.getByText('Saved.', { exact: true }).waitFor();
  const plan = (await (await get(lead)).json()).plans.find(item => item.name === name);
  assert.ok(plan);
  const create = async customer => {
    await lead.goto(origin);
    await lead.getByRole('button', { name: /Launch project/ }).click();
    await lead.getByLabel('Project name').fill(run + ' ' + customer);
    await lead.locator('input[name=customer]').fill(customer);
    await lead.locator('select[name=plan]').selectOption(plan.id);
    const before = (await (await get(lead)).json()).today;
    await lead.getByRole('button', { name: 'Launch project', exact: true }).click();
    await lead.getByRole('button', { name: 'Invite contact' }).waitFor();
    const result = new URL(lead.url()).searchParams.get('project');
    assert.ok(result);
    const launched = await (await get(lead, '/projects/' + result)).json();
    const after = (await (await get(lead)).json()).today;
    assert.equal(launched.tasks.length, tasks.length);
    assert.ok([before, after].includes(launched.tasks[0].due));
    assert.deepEqual(launched.tasks.map(task => task.due), tasks.map(task =>
      new Date(Date.parse(launched.tasks[0].due) + task.days * 86400000).toISOString().slice(0, 10)));
    return launched;
  };
  const cedar = await create('Cedar Tools');
  const vale = await create('Vale Studio');
  const [approval, review] = cedar.tasks;
  const past = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  await cli(lead, { action: 'edit-task', project: cedar.id, task: approval.id,
    version: approval.version, title: approval.title, milestone: approval.milestone, dependencies: [], owner: 'customer', assignee: '', due: past });
  await lead.goto(origin + '/?view=overdue');
  await lead.getByRole('button', { name: /Approve checklist/ }).waitFor();
  checks[step] = 'passed';

  step = 'go-live';
  await cli(lead, { action: 'complete', project: cedar.id, task: review.id }, 409);
  await cli(lead, { action: 'go-live', project: cedar.id }, 409);
  await lead.goto(origin + '/?project=' + cedar.id);
  await lead.getByRole('button', { name: 'Invite contact' }).click();
  await lead.getByLabel('Contact email').fill(cedarEmail);
  await lead.getByRole('form', { name: 'Invite a customer contact' })
    .getByRole('button', { name: 'Send invitation', exact: true }).click();
  await lead.getByText(/Invitation (accepted|saved)/).waitFor();
  step = 'replacement-invitation-redemption';
  await confirm(`Wait for the first invitation for ${cedar.name} in the designated Cedar inbox. Keep it available to test its superseded link.`);
  const replacement = await cli(lead, { action: 'invite', project: cedar.id, email: cedarEmail });
  assert.ok(['queued', 'accepted'].includes(replacement.delivery));
  const cedarContact = await contact('Cedar Tools', cedarEmail, cedar, true);
  checks[step] = 'passed';
  step = 'go-live';
  await cli(lead, { action: 'invite', project: vale.id, email: valeEmail });
  const valeContact = await contact('Vale Studio', valeEmail, vale);

  step = 'saved-launch-isolation';
  const readProject = async (page, project) => (await get(page, '/projects/' + project.id)).json();
  const taskDetails = ({ id, title, milestone, owner, assignee, due, dependencies }) =>
    ({ id, title, milestone, owner, assignee, due, dependencies });
  const saved = [];
  for (const [project, assignee] of [[cedar, cedarEmail], [vale, valeEmail]]) {
    const assigned = await readProject(lead, project);
    const expected = tasks.map((task, index) => ({
      id: project.tasks[index].id, title: task.title, milestone: task.milestone,
      owner: task.owner, assignee: task.owner === 'customer' ? assignee : initial.actor.email,
      due: project.id === cedar.id && index === 0 ? past : project.tasks[index].due,
      dependencies: index === 0 ? [] : [project.tasks[0].id],
    }));
    assert.equal(assigned.plan, name);
    assert.deepEqual(assigned.tasks.map(taskDetails), expected);
    saved.push({ project, expected });
  }
  assert.equal(new Set([cedar, vale].flatMap(project => project.tasks.map(task => task.id))).size, 4);
  const revisedName = name + ' revised';
  const revisedTasks = plan.tasks.map((task, index) => ({
    ...task, milestone: 'Revised ' + task.milestone, days: task.days + 7,
    owner: index === 0 ? 'lead' : 'customer', dependencies: [],
  })).reverse();
  await cli(lead, { action: 'save-plan', id: plan.id, version: plan.version, name: revisedName, tasks: revisedTasks });
  const reopenedLead = await browser.newPage();
  try {
    await reopenedLead.goto(origin);
    await confirm('In the fresh lead browser, sign in as the original lead to reopen both saved launches.');
    const reopened = await (await get(reopenedLead)).json();
    assert.equal(reopened.actor.email, initial.actor.email);
    const revised = reopened.plans.find(item => item.id === plan.id);
    assert.equal(revised?.name, revisedName);
    assert.deepEqual(revised.tasks, revisedTasks);
    for (const { project, expected } of saved) {
      await reopenedLead.goto(origin + '/?project=' + project.id);
      await reopenedLead.getByRole('heading', { name: project.name, exact: true }).waitFor();
      const current = await readProject(reopenedLead, project);
      assert.equal(current.plan, name);
      assert.deepEqual(current.tasks.map(taskDetails), expected);
    }
  } finally {
    await reopenedLead.close();
  }
  checks[step] = 'passed';

  step = 'portal-privacy';
  const internal = await upload(lead, cedar.id, approval.id, 'lead', 'internal.txt', 'Fictional lead notes.');
  const other = await upload(lead, vale.id, vale.tasks[0].id, 'customer', 'vale.txt', 'Fictional Vale evidence.');
  const internalPath = `/evidence/${cedar.id}/${approval.id}/${internal}`;
  const otherPath = `/evidence/${vale.id}/${vale.tasks[0].id}/${other}`;
  await get(cedarContact, '/projects/' + vale.id, 404);
  await get(cedarContact, internalPath, 404);
  await get(cedarContact, otherPath, 404);
  await get(valeContact, internalPath, 404);
  const sharedWithVale = await get(valeContact, otherPath);
  assert.equal(await sharedWithVale.text(), 'Fictional Vale evidence.');
  assert.match(sharedWithVale.headers()['content-disposition'], /^attachment;/);
  const view = await (await get(cedarContact)).json();
  assert.deepEqual(view.projects.map(project => project.id), [cedar.id]);
  assert.deepEqual(view.projects[0].tasks.map(task => task.id), [approval.id]);
  assert.equal(view.projects[0].tasks[0].files.length, 0);
  await cedarContact.goto(origin + '/?project=' + vale.id);
  await cedarContact.getByRole('heading', { name: 'Project unavailable' }).waitFor();
  checks[step] = 'passed';

  step = 'contact-evidence-and-comment';
  await cedarContact.goto(origin + '/?project=' + cedar.id + '&task=' + approval.id);
  await cedarContact.getByLabel(/Evidence file/).setInputFiles({
    name: 'approval.txt', mimeType: 'text/plain', buffer: Buffer.from('Fictional approval evidence.'),
  });
  await cedarContact.getByRole('button', { name: 'Upload evidence' }).click();
  await cedarContact.getByText('approval.txt', { exact: true }).waitFor();
  const shared = (await (await get(cedarContact)).json()).projects[0].tasks[0].files[0].id;
  await cedarContact.getByRole('textbox', { name: 'Comment', exact: true }).fill('Synthetic approval submitted.');
  await cedarContact.getByRole('button', { name: 'Post comment' }).click();
  await cedarContact.getByText('Synthetic approval submitted.', { exact: true }).waitFor();
  await cedarContact.reload();
  await cedarContact.getByText('Synthetic approval submitted.', { exact: true }).waitFor();
  const file = await get(lead, `/evidence/${cedar.id}/${approval.id}/${shared}`);
  assert.equal(await file.text(), 'Fictional approval evidence.');
  checks[step] = 'passed';

  step = 'scheduled-reminders';
  // Transfer the overdue task away from the former owner before the managed tick.
  const valeTransfer = await cli(lead, { action: 'invite', project: cedar.id, email: valeEmail });
  assert.ok(['queued', 'accepted'].includes(valeTransfer.delivery));
  // Start a separate session for Vale's Cedar invitation. Both sessions should retain their correct access.
  const currentOwner = await contact('Vale contact for Cedar Tools', valeEmail, cedar);
  const latestApproval = (await (await get(lead, '/projects/' + cedar.id)).json()).tasks.find(task => task.id === approval.id);
  await cli(lead, { action: 'edit-task', project: cedar.id, task: approval.id,
    version: latestApproval.version, title: latestApproval.title, milestone: latestApproval.milestone,
    dependencies: latestApproval.dependencies, owner: 'customer', assignee: valeEmail, due: latestApproval.due });
  await get(cedarContact, `/evidence/${cedar.id}/${approval.id}/${shared}`, 404);
  await confirm('Run the environment’s managed Scheduler job. In the Vale-for-Cedar browser, open the actual reminder for Approve checklist in ' +
    run + ' Cedar Tools. Confirm delivery headers address the Vale account and there was no matching delivery to the former owner from this invocation.');
  const reminder = new URL(currentOwner.url());
  assert.equal(reminder.origin, origin);
  assert.equal(reminder.searchParams.get('project'), cedar.id);
  assert.equal(reminder.searchParams.get('task'), approval.id);
  assert.equal((await (await get(currentOwner, '/projects/' + cedar.id)).json()).tasks[0].id, approval.id);
  checks[step] = 'passed';

  step = 'go-live';
  await lead.goto(origin + '/?project=' + cedar.id + '&task=' + review.id);
  await lead.locator('button:disabled').filter({ hasText: 'Mark complete' }).waitFor();
  await currentOwner.bringToFront();
  await currentOwner.getByRole('button', { name: 'Mark complete' }).click();
  await currentOwner.getByText('Saved.', { exact: true }).waitFor();
  await lead.bringToFront();
  await lead.getByRole('button', { name: 'All tasks' }).click();
  await lead.getByRole('button', { name: /Internal readiness review/ }).click();
  await lead.getByRole('button', { name: 'Mark complete' }).click();
  await lead.getByText('Saved.', { exact: true }).waitFor();
  await lead.getByRole('button', { name: 'Mark go-live' }).click();
  await lead.getByText('Live', { exact: true }).waitFor();
  await lead.reload();
  await lead.getByText('Live', { exact: true }).waitFor();
  assert.ok((await (await get(lead, '/projects/' + cedar.id)).json()).liveAt);
  checks[step] = 'passed';

  step = 'phone-layout-smoke';
  for (const page of [lead, currentOwner]) {
    for (const [width, height] of [[375, 812], [375, 600], [820, 900], [1280, 600]]) {
      await page.setViewportSize({ width, height });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
  }
  checks[step] = 'passed';

  step = 'app-first-invitation-email';
  await recordEmail(step, 'the first Harborstep invitation');
  step = 'app-replacement-invitation-email';
  await recordEmail(step, 'the numbered replacement Harborstep invitation');
  step = 'app-reminder-email';
  await recordEmail(step, 'the Harborstep due-task reminder');
  step = 'oidc-email-inventory';
  await recordEmail(step, 'the configured identity message inventory and evidence for any kinds that send no mail');
  const identityKinds = (await operator.question(
    'Enter applicable identity message kinds as comma-separated names (including any sign-in, verification or recovery email), or press Enter to skip. ',
  )).split(',').map(kind => kind.trim()).filter(Boolean);
  for (const kind of new Set(identityKinds)) {
    step = 'oidc-email-inventory';
    assert.match(kind, /^[a-z][a-z0-9-]{0,49}$/);
    step = 'oidc-message-' + kind;
    checks[step] = 'unverified';
    await recordEmail(step, 'the managed identity ' + kind + ' message');
  }
} catch {
  checks[step] = 'failed';
  process.stderr.write(`Probe stopped during ${step}. Record the specific safe error or observation in PR evidence.\n`);
  process.exitCode = 1;
} finally {
  operator.close();
  await browser?.close();
  console.log(JSON.stringify({ run, source, sourceEvidence, environment, origin, recordedAt: new Date().toISOString(), checks, emailEvidence }, null, 2));
}
