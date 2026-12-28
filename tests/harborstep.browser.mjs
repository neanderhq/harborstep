import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { after, before, test } from 'node:test';
import { chromium, expect } from '@playwright/test';
import { apply, commentPage, commentPageSize, snapshot, taskFor, projectFor, evidenceFor, taskCommentLimit, taskEvidenceLimit } from '../lib/workflow.ts';
import { mailMessage } from '../lib/services.ts';
import { freePort, waitReady } from '../scripts/test-server.mjs';

// Run with node --test tests/harborstep.browser.mjs after installing Chromium.
const lead = { email: 'lead@example.test', name: 'Lead', subject: 'lead', lead: true };
const contact = { email: 'contact@example.test', name: 'Contact', subject: 'contact', lead: false };
const leads = [lead];
const milestone = 'W'.repeat(120);
let origin = process.env.HARBORSTEP_BROWSER_ORIGIN;
let server;
let browser;

before(async () => {
  if (process.env.GALLERY === '1') {
    const port = await freePort();
    origin = 'http://127.0.0.1:' + port;
    server = spawn(process.execPath, ['.next/standalone/server.js'], {
      env: { ...process.env, PORT: String(port), HOSTNAME: '127.0.0.1' }, stdio: 'inherit',
    });
    await waitReady(origin, () => server.exitCode !== null);
  } else if (!origin) {
    const port = await freePort();
    origin = 'http://127.0.0.1:' + port;
    server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1', '--port', String(port)], {
      env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' }, stdio: 'inherit',
    });
    await waitReady(origin, () => server.exitCode !== null);
  }
  browser = await chromium.launch();
});

after(async () => {
  try { await browser?.close(); }
  finally { server?.kill(); }
});

function workspace() {
  const state = { plans: [], projects: [], invites: [], mail: [] };
  apply(state, lead, { action: 'save-plan', name: 'Pilot', tasks: [
    { id: 'first', title: 'Customer approval', milestone, owner: 'customer', days: 1, dependencies: [] },
    { id: 'second', title: 'Lead review', milestone, owner: 'lead', days: 2, dependencies: ['first'] },
  ] }, leads);
  return state;
}

function launch(state) {
  apply(state, lead, { action: 'launch', name: 'Cedar launch', customer: 'Cedar Tools', plan: state.plans[0].id }, leads);
  return state.projects[0];
}

async function session(t, state, actor, { phone = false, loseLaunch = false, loseInvite = false, loseUpload = false, loseAction, failSnapshot, onSnapshot, onUpload, onAuthLink, onAuthRedeem } = {}) {
  const context = await browser.newContext({
    viewport: phone ? { width: 375, height: 812 } : { width: 1440, height: 900 },
  });
  t.after(() => context.close());
  await context.route(/\/api\/workspace(?:[/?]|$)/, async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith('/auth/link') && onAuthLink) {
      await onAuthLink(request.postDataJSON(), url.search);
      return route.fulfill({ json: { accepted: true } });
    }
    if (url.pathname.endsWith('/auth/redeem') && onAuthRedeem) {
      actor = await onAuthRedeem(request.postDataJSON(), url.search);
      return route.fulfill({ json: { destination: origin + '/' + url.search } });
    }
    try {
      if (url.pathname.endsWith('/auth/logout')) {
        actor = undefined;
        return await route.fulfill({ json: { signedOut: true } });
      }
      if (url.pathname.endsWith('/auth/login')) {
        if (!actor || url.searchParams.get('switch') === '1') actor = contact;
        url.pathname = '/';
        url.searchParams.delete('switch');
        return await route.fulfill({ status: 303, headers: { location: url.href } });
      }
      if (!actor) return await route.fulfill({ status: 401, json: {} });
      const path = url.pathname.split('/').slice(3);
      if (path[0] === 'projects' && path[2] === 'tasks' && path[4] === 'comments') {
        const task = taskFor(projectFor(state, actor, path[1]), actor, path[3]);
        return await route.fulfill({ json: commentPage(task, actor, url.searchParams.get('before') ?? undefined) });
      }
      if (url.pathname.startsWith('/api/workspace/evidence/')) {
        const [projectId, taskId, fileId] = url.pathname.split('/').slice(4);
        if (request.method() === 'GET') {
          evidenceFor(state, actor, projectId, taskId, fileId);
          return await route.fulfill({ body: 'yes', contentType: 'application/octet-stream' });
        }
        const task = taskFor(projectFor(state, actor, projectId), actor, taskId);
        const id = request.headers()['x-evidence-key'] ?? 'file';
        if (!task.files.some(file => file.id === id)) task.files.push({ id, name: 'approval.txt', size: 3, visibility: 'customer' });
        await onUpload?.(id);
        if (loseUpload) {
          loseUpload = false;
          return await route.abort('failed');
        }
        return await route.fulfill({ status: 201, json: { id } });
      }
      if (request.method() === 'GET') {
        await onSnapshot?.();
        if (failSnapshot?.()) return await route.fulfill({ status: 503, json: { error: 'Temporarily unavailable' } });
        return await route.fulfill({ json: snapshot(state, actor, leads) });
      }
      const payload = request.postDataJSON();
      const result = apply(state, actor, payload, leads);
      if (loseAction === payload.action) {
        loseAction = undefined;
        return await route.abort('failed');
      }
      if (loseLaunch && payload.action === 'launch') {
        loseLaunch = false;
        return await route.abort('failed');
      }
      if (loseInvite && payload.action === 'invite') {
        loseInvite = false;
        return await route.abort('failed');
      }
      return await route.fulfill({ json: { result } });
    } catch (error) {
      return await route.fulfill({ status: error.status ?? 500, json: { error: error.message } });
    }
  });
  return context.newPage();
}

test('launch retry opens its single committed project', async t => {
  const state = workspace();
  const page = await session(t, state, lead, { loseLaunch: true });
  await page.goto(origin);
  await page.getByRole('button', { name: '＋ Launch project', exact: true }).click();
  await page.getByLabel('Project name').fill('Cedar launch');
  await page.getByLabel('Customer', { exact: true }).fill('Cedar Tools');
  const submit = page.getByRole('button', { name: 'Launch project', exact: true });
  await submit.click();
  await expect(page.getByRole('main').getByRole('alert')).toBeVisible();
  assert.equal(state.projects.length, 1);
  await submit.click();
  await expect(page.getByRole('heading', { name: 'Cedar launch' })).toBeVisible();
  assert.equal(state.projects.length, 1);
  assert.equal(new URL(page.url()).searchParams.get('project'), state.projects[0].id);
});

test('keyboard launch at phone width moves focus into the saved project', async t => {
  const state = workspace();
  const page = await session(t, state, lead, { phone: true });
  await page.goto(origin);
  await page.getByRole('button', { name: '＋ Launch project', exact: true }).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Project name')).toBeFocused();
  await page.keyboard.type('Cedar launch');
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Customer', { exact: true })).toBeFocused();
  await page.keyboard.type('Cedar Tools');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('combobox', { name: 'Plan', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Launch project', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  const title = page.getByRole('heading', { name: 'Cedar launch', level: 1 });
  await expect(title).toBeFocused();
  assert.ok(await title.evaluate(node => node.matches(':focus-visible') &&
    document.documentElement.scrollWidth === innerWidth));
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Invite contact' })).toBeFocused();
});

test('stationary lead view updates evidence and dependency readiness from the contact session', async t => {
  const state = workspace();
  const project = launch(state);
  apply(state, lead, { action: 'invite', project: project.id, email: contact.email }, leads);
  apply(state, contact, { action: 'redeem', token: state.mail[0].token }, leads);
  const [prerequisite, dependent] = project.tasks;
  const projectAddress = origin + '/?project=' + project.id;
  const customer = await session(t, state, contact);
  await customer.goto(projectAddress);
  await customer.getByRole('button', { name: /Customer approval/ }).click();
  const customerComplete = customer.getByRole('region', { name: prerequisite.title, exact: true })
    .getByRole('button', { name: 'Mark complete', exact: true });
  await expect(customerComplete).toBeEnabled();
  const page = await session(t, state, lead);
  const prerequisiteAddress = projectAddress + '&task=' + prerequisite.id;
  await page.goto(prerequisiteAddress);
  await page.bringToFront();
  await expect(page.getByRole('button', { name: /Lead review.*Blocked/ })).toBeVisible();
  await expect(page.getByText('0 of 2 tasks complete')).toBeVisible();
  await expect(page.getByRole('link', { name: 'approval.txt' })).toHaveCount(0);
  const watchLeadDocument = () => page.evaluate(() => {
    window.__leadDocument = { focusChanges: 0, startedFocused: document.hasFocus() && !document.hidden };
    for (const event of ['focus', 'blur', 'popstate']) {
      window.addEventListener(event, () => { window.__leadDocument.focusChanges++; });
    }
  });
  const verifyLeadDocument = async address => {
    await expect(page).toHaveURL(address);
    assert.deepEqual(await page.evaluate(() => window.__leadDocument), { focusChanges: 0, startedFocused: true });
  };
  await watchLeadDocument();
  await customer.evaluate(async ({ project, task }) => {
    const upload = await fetch('/api/workspace/evidence/' + project + '/' + task, { method: 'POST', body: 'yes' });
    if (!upload.ok) throw new Error('Upload failed');
  }, { project: project.id, task: prerequisite.id });
  await expect(page.getByRole('link', { name: 'approval.txt' })).toBeVisible({ timeout: 8_000 });
  await verifyLeadDocument(prerequisiteAddress);
  const address = projectAddress + '&task=' + dependent.id;
  await page.goto(address);
  await page.bringToFront();
  const leadComplete = page.getByRole('region', { name: dependent.title, exact: true })
    .getByRole('button', { name: 'Mark complete', exact: true });
  await expect(leadComplete).toBeDisabled();
  await watchLeadDocument();
  await customerComplete.evaluate(button => button.click());
  await expect(customer.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(leadComplete).toBeEnabled({ timeout: 8_000 });
  await expect(page.getByRole('button', { name: /Lead review.*Open/ })).toBeVisible();
  await expect(page.getByText('1 of 2 tasks complete')).toBeVisible();
  await verifyLeadDocument(address);
});

test('the former contact loses the open task and its shared content after reassignment', async t => {
  const state = workspace();
  const project = launch(state);
  const replacement = { ...contact, email: 'replacement@example.test', subject: 'replacement' };
  for (const actor of [contact, replacement]) {
    apply(state, lead, { action: 'invite', project: project.id, email: actor.email }, leads);
    apply(state, actor, { action: 'redeem', token: state.mail.at(-1).token }, leads);
  }
  const task = project.tasks[0];
  apply(state, contact, { action: 'comment', project: project.id, task: task.id, text: 'Shared approval note' }, leads);
  const privateNote = 'Lead-only approval note';
  apply(state, lead, { action: 'comment', project: project.id, task: task.id, text: privateNote, visibility: 'lead' }, leads);
  task.files.push({ id: 'approval', name: 'approval.txt', size: 3, visibility: 'customer' });
  const address = origin + '/?project=' + project.id + '&task=' + task.id;
  const operator = await session(t, state, lead);
  await operator.goto(address);
  await expect(operator.getByText(privateNote, { exact: true })).toBeVisible();
  let outage = false;
  let failedReads = 0;
  const page = await session(t, state, contact, { failSnapshot() {
    if (outage) failedReads++;
    return outage;
  } });
  await page.goto(address);
  await page.bringToFront();
  const file = page.getByRole('link', { name: 'approval.txt' });
  const note = page.getByText('Shared approval note');
  const title = page.getByRole('heading', { name: task.title, exact: true });
  await expect(title).toBeVisible();
  await expect(file).toBeVisible();
  await expect(note).toBeVisible();
  await expect(page.getByText(privateNote, { exact: true })).toHaveCount(0);
  const path = await file.getAttribute('href');
  const downloadStatus = () => page.evaluate(async href => (await fetch(href)).status, path);
  assert.equal(await downloadStatus(), 200);
  await page.evaluate(() => {
    window.__contactDocument = { focusChanges: 0, startedFocused: document.hasFocus() };
    for (const event of ['focus', 'blur', 'popstate']) {
      window.addEventListener(event, () => { window.__contactDocument.focusChanges++; });
    }
  });
  const payload = { ...task, action: 'edit-task', project: project.id, task: task.id, assignee: replacement.email };
  outage = true;
  const updated = await operator.evaluate(async body => {
    const response = await fetch('/api/workspace', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return response.status;
  }, payload);
  assert.equal(updated, 200);
  await expect(page.getByText('Your work is temporarily unavailable. Reconnecting…')).toBeVisible({ timeout: 12_000 });
  await expect(title).toHaveCount(0);
  await expect(file).toHaveCount(0);
  await expect(note).toHaveCount(0);
  assert.equal(await downloadStatus(), 404);
  await expect.poll(() => failedReads, { timeout: 8_000 }).toBeGreaterThanOrEqual(2);
  outage = false;
  await expect(page.getByText('This task is unavailable.')).toBeVisible({ timeout: 8_000 });
  await expect(title).toHaveCount(0);
  await expect(file).toHaveCount(0);
  await expect(note).toHaveCount(0);
  await expect(page).toHaveURL(address);
  assert.deepEqual(await page.evaluate(() => window.__contactDocument), { focusChanges: 0, startedFocused: true });
  await expect(page.getByText(privateNote, { exact: true })).toHaveCount(0);
  const newOwner = await session(t, state, replacement);
  await newOwner.goto(address);
  await expect(newOwner.getByText('Shared approval note', { exact: true })).toBeVisible();
  await expect(newOwner.getByText(privateNote, { exact: true })).toHaveCount(0);
  await expect(operator.getByText(privateNote, { exact: true })).toBeVisible();
});

test('stationary Overdue hides stale owners during an outage and recovers without reload', async t => {
  const state = workspace();
  const project = launch(state);
  const replacement = { ...contact, email: 'replacement@example.test', subject: 'replacement' };
  for (const actor of [contact, replacement]) {
    apply(state, lead, { action: 'invite', project: project.id, email: actor.email }, leads);
    apply(state, actor, { action: 'redeem', token: state.mail.at(-1).token }, leads);
  }
  const [task] = project.tasks;
  task.due = '2020-01-01';
  const editor = await session(t, state, lead);
  await editor.goto(origin);
  let outage = false;
  const page = await session(t, state, lead, { failSnapshot: () => outage });
  const address = origin + '/?view=overdue';
  await page.goto(address);
  await page.bringToFront();
  const row = page.getByRole('region', { name: 'Overdue tasks' }).getByRole('button', { name: new RegExp(task.title) });
  await expect(row).toContainText(contact.email);
  await page.evaluate(() => {
    window.__overdueFocusChanges = 0;
    for (const event of ['focus', 'blur']) {
      window.addEventListener(event, () => { window.__overdueFocusChanges++; });
    }
  });
  const body = { ...task, action: 'edit-task', project: project.id, task: task.id, assignee: replacement.email };
  outage = true;
  assert.equal(await editor.evaluate(async payload => (await fetch('/api/workspace', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  })).status, body), 200);
  await expect(page.getByText('Overdue tasks are temporarily unavailable. Reconnecting…')).toBeVisible({ timeout: 12_000 });
  await expect(row).toHaveCount(0);
  outage = false;
  await expect(row).toContainText(replacement.email, { timeout: 8_000 });
  await expect(row).not.toContainText(contact.email);
  await expect(page).toHaveURL(address);
  assert.equal(await page.evaluate(() => window.__overdueFocusChanges), 0);
});

test('a 120-character milestone wraps at phone width without document overflow', async t => {
  const state = workspace();
  const project = launch(state);
  const page = await session(t, state, lead, { phone: true });
  await page.goto(origin + '/?project=' + project.id);
  const title = page.getByRole('heading', { name: milestone, exact: true });
  await expect(title).toBeVisible();
  assert.ok(await title.evaluate(node => {
    const lineHeight = parseFloat(getComputedStyle(node).fontSize) * 1.5;
    return node.clientHeight > lineHeight * 2 && node.scrollWidth <= node.clientWidth &&
      document.documentElement.scrollWidth === innerWidth;
  }));
});

test('phone navigation follows forward Tab and returns focus after choosing a destination', async t => {
  const page = await session(t, workspace(), lead, { phone: true });
  await page.goto(origin);
  const toggle = page.getByRole('button', { name: 'Toggle navigation' });
  await toggle.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('navigation').getByRole('button', { name: 'Projects' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('navigation').getByRole('button', { name: 'Plans' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Plans', exact: true })).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeFocused();
  assert.ok(await toggle.evaluate(node => node.matches(':focus-visible')));
});

test('invitation failure offers safe recovery and account switching keeps the invitation', async t => {
  const state = workspace();
  const project = launch(state);
  apply(state, lead, { action: 'invite', project: project.id, email: contact.email }, leads, new Date('2025-01-01'));
  const expired = state.mail[0].token;
  const expiredPage = await session(t, state, contact);
  await expiredPage.goto(origin + '/?invite=' + expired);
  const expiredAlert = expiredPage.getByRole('region', { name: 'Project invitation' }).getByRole('alert');
  const [expiredResponse] = await Promise.all([
    expiredPage.waitForResponse(response => response.url() === origin + '/api/workspace' && response.request().method() === 'POST'),
    expiredPage.getByRole('button', { name: 'Accept invitation' }).click(),
  ]);
  assert.equal(expiredResponse.status(), 410);
  await expect(expiredAlert).toContainText(/ask your project lead for a new link/i);
  await expect(expiredPage.getByRole('button', { name: 'Accept invitation' })).toHaveCount(0);
  await expect(expiredPage.getByRole('button', { name: 'Switch account' })).toHaveCount(0);
  await expect(expiredAlert).not.toContainText(expired);

  apply(state, lead, { action: 'invite', project: project.id, email: contact.email }, leads);
  const invite = state.mail.at(-1).token;
  const wrong = await session(t, state, { ...contact, email: 'wrong@example.test' });
  await wrong.goto(origin + '/?invite=' + invite);
  const [denied] = await Promise.all([
    wrong.waitForResponse(response => response.url() === origin + '/api/workspace' && response.request().method() === 'POST'),
    wrong.getByRole('button', { name: 'Accept invitation' }).click(),
  ]);
  assert.equal(denied.status(), 403);
  const accountAlert = wrong.getByRole('region', { name: 'Project invitation' }).getByRole('alert');
  await expect(accountAlert).toContainText('switch accounts');
  await expect(accountAlert).not.toContainText(invite);
  assert.ok(!(await wrong.locator('main').innerText()).includes(contact.email));
  await wrong.getByRole('button', { name: 'Switch account' }).click();
  await expect(wrong.getByText('Continue as ' + contact.email, { exact: false })).toBeVisible();
  assert.equal(new URL(wrong.url()).searchParams.get('invite'), invite);
  await wrong.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(wrong.getByRole('heading', { name: 'Cedar launch' })).toBeVisible();
});

test('a lead can transfer an expired invite’s task from the replacement invitation form', async t => {
  const state = workspace();
  const project = launch(state);
  apply(state, lead, { action: 'invite', project: project.id, email: 'former@example.test' }, leads, new Date('2025-01-01'));
  const page = await session(t, state, lead);
  await page.goto(origin + '/?project=' + project.id);
  await page.getByRole('button', { name: 'Invite contact' }).click();
  await page.getByLabel('Contact email').fill(contact.email);
  await page.getByRole('checkbox', { name: /transfer unfinished tasks/ }).check();
  await page.getByRole('form', { name: 'Invite a customer contact' })
    .getByRole('button', { name: 'Send invitation', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Invite a customer contact' })).toHaveCount(0);
  assert.equal(project.tasks[0].assignee, contact.email);
  const customer = await session(t, state, contact);
  await customer.goto(origin + '/?invite=' + state.mail.at(-1).token);
  await customer.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(customer.getByRole('button', { name: /Customer approval/ })).toBeVisible();
});

test('a lead can resend an invitation after the delivery window ends', async t => {
  const state = workspace();
  const project = launch(state);
  const previousTime = new Date(Date.now() - 24 * 3_600_000);
  apply(state, lead, { action: 'invite', project: project.id, email: contact.email }, leads, previousTime);
  const original = state.mail[0].token;
  const page = await session(t, state, lead);
  await page.goto(origin + '/?project=' + project.id);
  await expect(page.getByText('Delivery could not be confirmed for ' + contact.email + '.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Resend invitation' }).click();
  await expect(page.getByLabel('Contact email')).toHaveValue(contact.email);
  await page.getByRole('form', { name: 'Invite a customer contact' })
    .getByRole('button', { name: 'Send invitation', exact: true }).click();
  await expect(page.getByRole('form', { name: 'Invite a customer contact' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Resend invitation' })).toHaveCount(0);
  assert.equal(state.mail.length, 1);
  assert.notEqual(state.mail[0].token, original);
});

test('failed sign-in feedback and retry links survive with or without a workspace session', async t => {
  for (const actor of [lead, undefined]) {
    for (const destination of ['invite=private_link', 'project=project&task=task']) {
      const page = await session(t, workspace(), actor);
      await page.goto(origin + '/?signin=failed&' + destination);
      await expect(page.getByRole('main').getByRole('alert')).toContainText('Sign-in could not finish');
      const action = page.getByRole('link', { name: actor ? 'Retry sign-in' : 'Sign in to Neander Customer Onboarding' });
      assert.equal(await action.getAttribute('href'), '/api/workspace/auth/login?' + destination + (actor ? '' : '&switch=1'));
      await action.click();
      await expect(page).toHaveURL(origin + '/?' + destination);
      await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
    }
  }
});

test('managed sign-in preserves a pending invitation through email-link redemption', async t => {
  const page = await session(t, workspace(), undefined, { phone: true });
  const destination = '/?invite=fixture_invitation';
  const providerLink = 'https://tenant.example.test/action?' + new URLSearchParams({
    oobCode: 'fixture-code', continueUrl: origin + destination + '&signin=link',
  });
  const attempts = [];
  await page.route('**/api/workspace/auth/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith('/login')) {
      return route.fulfill({ status: 303, headers: { location: origin + destination + '&signin=start' } });
    }
    attempts.push([url.pathname, url.search, request.postDataJSON()]);
    return route.fulfill({ json: url.pathname.endsWith('/redeem') ? { destination: origin + destination } : { accepted: true } });
  });
  await page.goto(origin + destination + '&signin=failed');
  await page.getByRole('link', { name: 'Sign in to Neander Customer Onboarding' }).click();
  await page.getByLabel('Email address').fill(contact.email);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('receive a sign-in link');
  await page.getByLabel('Sign-in link (if you have one)').fill(providerLink);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page).toHaveURL(origin + destination);
  assert.deepEqual(attempts, [
    ['/api/workspace/auth/link', '?invite=fixture_invitation', { email: contact.email }],
    ['/api/workspace/auth/redeem', '?invite=fixture_invitation', { email: contact.email, code: 'fixture-code' }],
  ]);
});

test('a signed-out contact gets recovery guidance on an expired invitation and can accept its replacement', async t => {
  const state = workspace();
  const project = launch(state);
  const invite = now => apply(state, lead, { action: 'invite', project: project.id, email: contact.email }, leads, now);
  invite(new Date('2025-01-01'));
  const expired = state.mail[0].token;
  let replacement;
  let exchanges = 0;
  const page = await session(t, state, undefined, { phone: true, onAuthRedeem(data, query) {
    assert.deepEqual(data, { email: contact.email, code: 'replacement-code' });
    assert.equal(query, '?invite=' + replacement);
    exchanges++;
    return contact;
  } });
  await page.route('**/api/workspace/auth/login?*', route => {
    const { search } = new URL(route.request().url());
    const destination = new URLSearchParams(search);
    destination.delete('switch');
    destination.set('signin', 'start');
    return route.fulfill({ status: 303, headers: { location: origin + '/?' + destination } });
  });
  await page.route('**/api/workspace/auth/link?*', route => {
    assert.equal(new URL(route.request().url()).search, '?invite=' + expired);
    assert.deepEqual(route.request().postDataJSON(), { email: contact.email });
    return route.fulfill({ json: { accepted: true } });
  });
  await page.goto(origin + '/?invite=' + expired);
  await page.getByRole('link', { name: 'Sign in to Neander Customer Onboarding' }).click();
  await page.getByLabel('Email address').fill(contact.email);
  await page.getByRole('button', { name: 'Continue', exact: true }).press('Enter');
  const guidance = page.getByRole('status');
  await expect(guidance).toContainText('ask your project lead for a new invitation');
  for (const detail of [expired, project.name, contact.email]) await expect(guidance).not.toContainText(detail);
  assert.equal(exchanges, 0);

  invite(new Date());
  replacement = state.mail[0].token;
  assert.notEqual(replacement, expired);
  const destination = '/?invite=' + replacement;
  await page.goto(origin + destination + '&oobCode=replacement-code');
  await page.getByLabel('Email address').fill(contact.email);
  await page.getByRole('button', { name: 'Sign in', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Accept invitation', exact: true }).click();
  await expect(page).toHaveURL(origin + '/?project=' + project.id);
  await expect(page.getByRole('heading', { name: project.name, exact: true })).toBeVisible();
  assert.equal(exchanges, 1);
});

async function controlRequestClock(page) {
  await page.clock.install();
  // Use the controllable page clock for fetch timeouts in this journey.
  await page.addInitScript(() => {
    AbortSignal.timeout = milliseconds => {
      const controller = new AbortController();
      window.setTimeout(() => controller.abort(new DOMException('Request timed out', 'TimeoutError')), milliseconds);
      return controller.signal;
    };
  });
}

test('managed redemption can finish after the ordinary mutation deadline', async t => {
  const state = workspace();
  const project = launch(state);
  const query = '?project=' + project.id + '&task=' + project.tasks[1].id;
  let exchanges = 0;
  const release = Promise.withResolvers();
  const page = await session(t, state, undefined, { async onAuthRedeem(data, destination) {
    assert.deepEqual(data, { email: lead.email, code: 'publisher-code' });
    assert.equal(destination, query);
    exchanges++;
    await release.promise;
    return lead;
  } });
  await controlRequestClock(page);
  const address = origin + '/' + query;
  try {
    await page.goto(address + '&oobCode=publisher-code');
    await page.getByLabel('Email address').fill(lead.email);
    await Promise.all([
      page.waitForRequest(origin + '/api/workspace/auth/redeem' + query, { timeout: 5_000 }),
      page.getByRole('button', { name: 'Sign in', exact: true }).click(),
    ]);
    await page.clock.runFor(31_000);
    await expect(page.getByRole('button', { name: 'Please wait…', exact: true })).toBeDisabled();
    release.resolve();
    await expect(page).toHaveURL(address);
    await expect(page.getByRole('heading', { name: 'Lead review', exact: true })).toBeVisible();
    assert.equal(exchanges, 1);
  } finally {
    release.resolve();
  }
});

test('the first publisher can request a sign-in link after the ordinary mutation deadline', async t => {
  const state = workspace();
  const project = launch(state);
  const query = '?project=' + project.id + '&task=' + project.tasks[1].id;
  const entry = origin + '/' + query + '&signin=start';
  const release = Promise.withResolvers();
  const requests = [];
  const page = await session(t, state, undefined, { phone: true, async onAuthLink(data, destination) {
    requests.push([data, destination]);
    await release.promise;
  } });
  await controlRequestClock(page);
  try {
    await page.goto(entry);
    await page.getByLabel('Email address').fill(lead.email);
    await Promise.all([
      page.waitForRequest(origin + '/api/workspace/auth/link' + query, { timeout: 5_000 }),
      page.getByRole('button', { name: 'Continue', exact: true }).press('Enter'),
    ]);
    await page.clock.runFor(24_000);
    await expect(page.getByRole('button', { name: 'Please wait…', exact: true })).toBeDisabled();
    release.resolve();
    await expect(page.getByRole('status')).toContainText('receive a sign-in link');
    await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
    await expect(page).toHaveURL(entry);
    assert.deepEqual(requests, [[{ email: lead.email }, query]]);
  } finally {
    release.resolve();
  }
});

test('switching accounts from a phone reminder opens the original task', async t => {
  const state = workspace();
  const project = launch(state);
  apply(state, lead, { action: 'invite', project: project.id, email: contact.email }, leads);
  apply(state, contact, { action: 'redeem', token: state.mail[0].token }, leads);
  const address = origin + '/?project=' + project.id + '&task=' + project.tasks[0].id;
  for (const viaAccountMenu of [false, true]) {
    const page = await session(t, state, { ...contact, email: 'wrong@example.test' }, { phone: true });
    await page.goto(address);
    await expect(page.getByRole('heading', { name: 'Project unavailable' })).toBeVisible();
    if (viaAccountMenu) {
      await page.getByLabel('Account for Contact').click();
      await page.getByRole('button', { name: 'Sign out' }).click();
      await expect(page).toHaveURL(address);
      const signIn = page.getByRole('link', { name: 'Sign in to Neander Customer Onboarding' });
      await expect(signIn).toHaveAttribute('href', /[&?]switch=1$/);
      await signIn.click();
    } else {
      await page.getByRole('button', { name: 'Switch account' }).click();
    }
    await expect(page.getByRole('heading', { name: 'Customer approval' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Mark complete' })).toBeEnabled();
    await expect(page).toHaveURL(address);
  }
});

for (const phone of [false, true]) {
  test(`task selection moves keyboard focus into its detail at ${phone ? 'phone' : 'desktop'} width`, async t => {
    const state = workspace();
    const project = launch(state);
    apply(state, lead, { action: 'invite', project: project.id, email: contact.email }, leads);
    apply(state, contact, { action: 'redeem', token: state.mail[0].token }, leads);
    const page = await session(t, state, contact, { phone });
    await page.goto(origin + '/?project=' + project.id);
    await page.getByRole('button', { name: /Customer approval/ }).focus();
    await page.keyboard.press('Enter');
    const title = page.getByRole('heading', { name: 'Customer approval' });
    await expect(title).toBeFocused();
    assert.ok(await title.evaluate(node => node.matches(':focus-visible')));
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Mark complete' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: /Customer approval.*Complete/ })).toBeVisible();
    assert.ok(project.tasks[0].completedAt);
    await expect(title).toBeFocused();
    assert.ok(await title.evaluate(node => node.matches(':focus-visible')));
    await page.keyboard.press('Tab');
    await expect(page.getByLabel(/Evidence file/)).toBeFocused();
  });

  test(`keyboard opens and saves an existing plan at ${phone ? 'phone' : 'desktop'} width`, async t => {
    const state = workspace();
    const page = await session(t, state, lead, { phone });
    await page.goto(origin + '/?view=plans');
    await page.getByRole('button', { name: /Pilot/ }).focus();
    await page.keyboard.press('Enter');
    const title = page.getByRole('heading', { name: 'Edit plan' });
    await expect(title).toBeFocused();
    assert.ok(await title.evaluate(node => node.matches(':focus-visible')));
    await page.keyboard.press('Tab');
    const name = page.getByLabel('Plan name');
    await expect(name).toBeFocused();
    await name.fill('Updated pilot');
    await page.keyboard.press('Enter');
    await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
    assert.equal(state.plans[0].name, 'Updated pilot');
    const plans = page.getByRole('heading', { name: 'Plans', exact: true });
    await expect(plans).toBeFocused();
    assert.ok(await plans.evaluate(node => node.matches(':focus-visible')));
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: '＋ New plan', exact: true })).toBeFocused();
  });
}

test('keyboard go-live moves focus to the project title at phone width', async t => {
  const state = workspace();
  const project = launch(state);
  for (const task of project.tasks) {
    apply(state, lead, { action: 'complete', project: project.id, task: task.id }, leads);
  }
  const page = await session(t, state, lead, { phone: true });
  await page.goto(origin + '/?project=' + project.id);
  const submit = page.getByRole('button', { name: 'Mark go-live', exact: true });
  await submit.focus();
  await page.keyboard.press('Enter');
  await expect(submit).toHaveCount(0);
  assert.ok(project.liveAt);
  const title = page.getByRole('heading', { name: project.name, exact: true, level: 1 });
  await expect(title).toBeFocused();
  assert.ok(await title.evaluate(node => node.matches(':focus-visible')));
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Invite contact' })).toBeFocused();
});

test('a 120-character task title wraps in the phone detail view', async t => {
  const state = workspace();
  const title = 'W'.repeat(120);
  state.plans[0].tasks[0].title = title;
  const project = launch(state);
  const page = await session(t, state, lead, { phone: true });
  await page.goto(origin + '/?project=' + project.id);
  await page.getByRole('button', { name: new RegExp(title) }).click();
  const heading = page.getByRole('region', { name: title, exact: true })
    .getByRole('heading', { name: title, exact: true, level: 2 });
  await expect(heading).toBeVisible();
  assert.ok(await heading.evaluate(node => node.clientHeight > parseFloat(getComputedStyle(node).lineHeight) &&
    node.scrollWidth <= node.clientWidth && document.documentElement.scrollWidth === innerWidth));
});

test('a new plan retries a lost response and confirms the single saved plan', async t => {
  const state = workspace();
  const page = await session(t, state, lead, { loseAction: 'save-plan' });
  await page.goto(origin + '/?view=plans');
  await page.getByRole('button', { name: /New plan/ }).click();
  await page.getByLabel('Plan name').fill('Retry plan');
  await page.getByRole('button', { name: /Add task/ }).click();
  await page.getByLabel('Task title').fill('Review');
  await page.getByLabel('Milestone').fill('Kickoff');
  const save = page.getByRole('button', { name: 'Save plan' });
  await save.click();
  await expect(page.getByRole('main').getByRole('alert')).toBeVisible();
  assert.equal(state.plans.filter(plan => plan.name === 'Retry plan').length, 1);
  await save.click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(save).toHaveCount(0);
  assert.equal(state.plans.filter(plan => plan.name === 'Retry plan').length, 1);
});

test('a contact sees both audiences before sharing and a comment retries a lost response', async t => {
  const state = workspace();
  const project = launch(state);
  apply(state, lead, { action: 'invite', project: project.id, email: contact.email }, leads);
  apply(state, contact, { action: 'redeem', token: state.mail[0].token }, leads);
  const task = project.tasks[0];
  const page = await session(t, state, contact, { phone: true, loseAction: 'comment' });
  await page.goto(origin + '/?project=' + project.id + '&task=' + task.id);
  const audience = /Project leads and the assigned contact.*reassigned, the new contact can see it/;
  await expect(page.getByText(audience)).toHaveCount(2);
  const comment = page.getByRole('textbox', { name: 'Comment' });
  await expect(comment).toHaveAccessibleDescription(audience);
  await expect(page.getByLabel('Evidence file')).toHaveAccessibleDescription(audience);
  await comment.fill('Please review the approval.');
  const post = page.getByRole('button', { name: 'Post comment' });
  await post.click();
  await expect(page.getByRole('main').getByRole('alert')).toBeVisible();
  assert.equal(task.comments.length, 1);
  await post.click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(comment).toHaveValue('');
  await expect(page.getByText('Please review the approval.')).toHaveCount(1);
  assert.equal(task.comments.length, 1);
});

test('older comments stay accessible across pages and respect the task audience', async t => {
  const state = workspace();
  const project = launch(state);
  apply(state, lead, { action: 'invite', project: project.id, email: contact.email }, leads);
  apply(state, contact, { action: 'redeem', token: state.mail[0].token }, leads);
  const task = project.tasks[0];
  const longNote = 'W'.repeat(3000);
  task.comments.push({ id: 'old-shared', author: contact.name, text: longNote, at: '2026-01-01T00:00:00Z', visibility: 'customer' });
  task.comments.push({ id: 'old-private', author: lead.name, text: 'Earlier internal note', at: '2026-01-01T00:00:00Z', visibility: 'lead' });
  for (let index = 0; index < commentPageSize; index++) {
    task.comments.push({ id: 'shared-' + index, author: contact.name, text: 'Recent note ' + index,
      at: '2026-01-02T00:00:00Z', visibility: 'customer' });
  }
  const address = origin + '/?project=' + project.id + '&task=' + task.id;
  const phone = await session(t, state, contact, { phone: true });
  await phone.route('**/comments?before=*', route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await phone.goto(address);
  const older = phone.getByRole('button', { name: 'Older comments' });
  await expect(phone.locator('.comments li')).toHaveCount(commentPageSize);
  await older.focus();
  await phone.keyboard.press('Enter');
  await expect(phone.getByRole('main').getByRole('alert')).toHaveText('Could not load older comments. Try again.');
  await expect(older).toBeFocused();
  await phone.keyboard.press('Enter');
  await expect(phone.getByRole('heading', { name: 'Comments' })).toBeFocused();
  await expect(phone.getByText(longNote, { exact: true })).toBeVisible();
  await expect(phone.getByText('Earlier internal note')).toHaveCount(0);
  await expect(older).toHaveCount(0);
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await phone.getByRole('button', { name: 'Latest comments' }).click();
  await expect(phone.locator('.comments li')).toHaveCount(commentPageSize);
  await expect(phone.getByText(longNote, { exact: true })).toHaveCount(0);

  const desktop = await session(t, state, lead);
  await desktop.goto(address);
  await desktop.getByRole('button', { name: 'Older comments' }).click();
  await expect(desktop.getByText('Earlier internal note')).toBeVisible();
  await expect(desktop.getByText(longNote, { exact: true })).toBeVisible();
});

test('only the lead sees recovery controls on full tasks and can confirm one removal per section', async t => {
  const state = workspace();
  const project = launch(state);
  apply(state, lead, { action: 'invite', project: project.id, email: contact.email }, leads);
  apply(state, contact, { action: 'redeem', token: state.mail[0].token }, leads);
  const task = project.tasks[0];
  task.comments = Array.from({ length: taskCommentLimit }, (_, index) => ({
    id: 'note-' + index, author: contact.name, text: 'Note ' + index, at: '2026-01-01T00:00:00Z', visibility: 'customer',
  }));
  task.files = Array.from({ length: taskEvidenceLimit }, (_, index) => ({
    id: 'file-' + index, name: 'File ' + index, size: 1, visibility: 'customer',
  }));
  const address = origin + '/?project=' + project.id + '&task=' + task.id;
  const desktop = await session(t, state, contact);
  await desktop.goto(address);
  await expect(desktop.getByRole('link', { name: 'File 0' })).toBeVisible();
  await expect(desktop.getByRole('button', { name: /^Remove (comment|evidence)/ })).toHaveCount(0);

  const phone = await session(t, state, lead, { phone: true });
  await phone.goto(address);
  const removeFile = phone.getByRole('button', { name: 'Remove evidence File 0', exact: true });
  await expect(removeFile).toBeVisible();
  assert.ok((await removeFile.boundingBox()).height >= 44);
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  phone.once('dialog', dialog => dialog.dismiss());
  await removeFile.click();
  await expect(phone.getByRole('link', { name: 'File 0' })).toBeVisible();
  phone.once('dialog', dialog => dialog.accept());
  await removeFile.focus();
  await phone.keyboard.press('Enter');
  await expect(phone.getByRole('heading', { name: 'Private evidence' })).toBeFocused();
  await expect(phone.getByRole('link', { name: 'File 0' })).toHaveCount(0);
  await expect(phone.getByRole('button', { name: /^Remove evidence/ })).toHaveCount(0);

  const removeComment = phone.getByRole('button', { name: 'Remove comment by Contact, Note 99', exact: true });
  phone.once('dialog', dialog => dialog.accept());
  await removeComment.focus();
  await phone.keyboard.press('Enter');
  await expect(phone.getByRole('heading', { name: 'Comments' })).toBeFocused();
  await expect(phone.getByText('Note 99', { exact: true })).toHaveCount(0);
  await expect(phone.getByRole('button', { name: /^Remove comment/ })).toHaveCount(0);
  assert.equal(task.comments.length, taskCommentLimit - 1);
  assert.equal(task.files.length, taskEvidenceLimit - 1);
});

test('invitation form retries after a lost response without replacing the first link', async t => {
  const state = workspace();
  const project = launch(state);
  const page = await session(t, state, lead, { loseInvite: true });
  await page.goto(origin + '/?project=' + project.id);
  await page.getByRole('button', { name: 'Invite contact' }).click();
  await page.getByLabel('Contact email').fill(contact.email);
  const send = page.getByRole('form', { name: 'Invite a customer contact' })
    .getByRole('button', { name: 'Send invitation', exact: true });
  await send.click();
  await expect(page.getByRole('main').getByRole('alert')).toBeVisible();
  const token = state.mail[0].token;
  await send.click();
  await expect(send).toHaveCount(0);
  assert.equal(state.mail.length, 1);
  assert.equal(apply(state, contact, { action: 'redeem', token }, leads), project.id);
});

test('a slow contact upload preserves the selected file, unsent comment and upload key through snapshot expiry', async t => {
  const state = workspace();
  const project = launch(state);
  apply(state, lead, { action: 'invite', project: project.id, email: contact.email }, leads);
  apply(state, contact, { action: 'redeem', token: state.mail[0].token }, leads);
  const release = Promise.withResolvers();
  t.after(release.resolve);
  const keys = [];
  const page = await session(t, state, contact, { loseUpload: true, async onUpload(key) {
    keys.push(key);
    if (keys.length === 1) await release.promise;
  } });
  await page.goto(origin + '/?project=' + project.id + '&task=' + project.tasks[0].id);
  await page.getByLabel('Evidence file').setInputFiles({ name: 'approval.txt', mimeType: 'text/plain', buffer: Buffer.from('yes') });
  const upload = page.getByRole('button', { name: 'Upload evidence' });
  const comment = page.getByRole('textbox', { name: 'Comment', exact: true });
  await comment.fill('Unsent approval details');
  try {
    await upload.click();
    await expect(page.getByText('Your work is temporarily unavailable. Reconnecting…')).toBeVisible({ timeout: 12_000 });
    await expect(comment).toHaveCount(0);
  } finally {
    release.resolve();
  }
  await expect(page.getByRole('main').getByRole('alert')).toBeVisible();
  await expect(comment).toHaveValue('Unsent approval details');
  const file = page.getByLabel('Evidence file');
  await expect(file).toHaveValue(/approval\.txt$/);
  await upload.click();
  await expect(page.getByText('Evidence uploaded.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'approval.txt' })).toHaveCount(1);
  assert.equal(project.tasks[0].files.length, 1);
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  await expect(comment).toHaveValue('Unsent approval details');
});

test('retry recovers a stalled first snapshot and preserves the invitation destination', async t => {
  const state = workspace();
  const project = launch(state);
  apply(state, lead, { action: 'invite', project: project.id, email: contact.email }, leads);
  const address = origin + '/?invite=' + state.mail[0].token;
  const release = Promise.withResolvers();
  let retrying = false;
  let stalled = false;
  const page = await session(t, state, contact, { async onSnapshot() {
    if (!retrying) {
      stalled = true;
      await release.promise;
    }
  } });
  try {
    await page.goto(address);
    await expect(page.getByText('Checking your session…', { exact: true })).toBeVisible();
    const welcome = page.getByRole('main');
    const retry = welcome.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeVisible({ timeout: 8_000 });
    await expect(welcome.getByRole('alert')).toHaveText('Could not check your session. Try again.');
    assert.equal(stalled, true);
    await page.evaluate(() => { window.__snapshotRetryDocument = true; });
    retrying = true;
    await retry.press('Enter');
    const invite = page.getByRole('region', { name: 'Project invitation' });
    await expect(invite).toBeVisible();
    await expect(page).toHaveURL(address);
    assert.equal(await page.evaluate(() => window.__snapshotRetryDocument), true);
    await invite.getByRole('button', { name: 'Accept invitation', exact: true }).click();
    await expect(page).toHaveURL(origin + '/?project=' + project.id);
    await expect(page.getByRole('heading', { name: project.name, exact: true })).toBeVisible();
  } finally {
    release.resolve();
  }
});

test('keyboard retry preserves the scrubbed sign-in code through a stalled session check', async t => {
  const state = workspace();
  const project = launch(state);
  const query = '?project=' + project.id + '&task=' + project.tasks[1].id;
  const address = origin + '/' + query;
  let exchanges = 0;
  const page = await session(t, state, undefined, { onAuthRedeem(data, destination) {
    assert.deepEqual(data, { email: lead.email, code: 'original-code' });
    assert.equal(destination, query);
    exchanges++;
    return lead;
  } });
  const release = Promise.withResolvers();
  await page.route('**/api/workspace', async route => {
    await release.promise;
    await route.abort('failed').catch(() => {});
  }, { times: 1 });
  try {
    await page.goto(address + '&oobCode=original-code');
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeVisible({ timeout: 8_000 });
    await expect(page).toHaveURL(address + '&signin=link');
    await page.evaluate(() => { window.__snapshotRetryDocument = true; });
    await Promise.all([
      page.waitForResponse(response => response.url() === origin + '/api/workspace' && response.status() === 401),
      retry.press('Enter'),
    ]);
    await expect(page.getByText('Checking your session…', { exact: true })).toHaveCount(0);
    const submit = page.getByRole('button', { name: 'Sign in', exact: true });
    await expect(submit).toBeVisible();
    await expect(page).toHaveURL(address + '&signin=link');
    assert.equal(await page.evaluate(() => window.__snapshotRetryDocument), true);
    await expect(page.getByLabel('Sign-in link (if you have one)')).toHaveCount(0);
    await page.getByLabel('Email address').fill(lead.email);
    await submit.press('Enter');
    await expect(page).toHaveURL(address);
    await expect(page.getByRole('heading', { name: 'Lead review', exact: true })).toBeVisible();
    assert.equal(exchanges, 1);
  } finally {
    release.resolve();
  }
});

test('a committed upload clears saving after its snapshot stalls and restores the draft through polling', async t => {
  const state = workspace();
  const project = launch(state);
  const [task] = project.tasks;
  apply(state, lead, { action: 'invite', project: project.id, email: contact.email }, leads);
  apply(state, contact, { action: 'redeem', token: state.mail[0].token }, leads);
  const release = Promise.withResolvers();
  let stallNextRead = false;
  let stalledReads = 0;
  let outage = false;
  let uploads = 0;
  const page = await session(t, state, contact, {
    onUpload() {
      uploads++;
      outage = true;
      stallNextRead = true;
    },
    async onSnapshot() {
      if (!stallNextRead) return;
      stallNextRead = false;
      stalledReads++;
      await release.promise;
    },
    failSnapshot: () => outage,
  });
  try {
    const address = origin + '/?project=' + project.id + '&task=' + task.id;
    await page.goto(address);
    const comment = page.getByRole('textbox', { name: 'Comment', exact: true });
    await comment.fill('Unsent approval details');
    await page.evaluate(() => { window.__postSaveDocument = true; });
    await page.getByLabel('Evidence file').setInputFiles({ name: 'approval.txt', mimeType: 'text/plain', buffer: Buffer.from('yes') });
    await page.getByRole('button', { name: 'Upload evidence', exact: true }).click();
    await expect(page.getByText('Evidence uploaded.', { exact: true })).toBeVisible();
    await expect.poll(() => stalledReads).toBe(1);
    assert.equal(task.files.length, 1);
    await expect(page.getByRole('main')).toHaveAttribute('aria-busy', 'false', { timeout: 8_000 });
    await expect(page.getByText('Refreshing your workspace…')).toBeVisible();
    await expect(page.getByText('Your work is temporarily unavailable. Reconnecting…')).toBeVisible({ timeout: 12_000 });
    outage = false;
    // Keep the stalled route held so recovery can only come from another GET.
    await expect(page.getByRole('link', { name: 'approval.txt', exact: true })).toHaveCount(1, { timeout: 8_000 });
    await expect(comment).toHaveValue('Unsent approval details');
    await expect(page.getByRole('button', { name: 'Post comment', exact: true })).toBeEnabled();
    await expect(page.getByText('Refreshing your workspace…')).toHaveCount(0);
    await expect(page).toHaveURL(address);
    assert.equal(await page.evaluate(() => window.__postSaveDocument), true);
    assert.equal(uploads, 1);
    assert.equal(task.files.length, 1);
  } finally {
    release.resolve();
  }
});

test('a committed upload with a stalled response resumes polling and retries the original upload', async t => {
  const state = workspace();
  const project = launch(state);
  const [task] = project.tasks;
  apply(state, lead, { action: 'invite', project: project.id, email: contact.email }, leads);
  apply(state, contact, { action: 'redeem', token: state.mail[0].token }, leads);
  const release = Promise.withResolvers();
  const keys = [];
  const page = await session(t, state, contact, { async onUpload(key) {
    keys.push(key);
    if (keys.length === 1) await release.promise;
  } });
  const address = origin + '/?project=' + project.id + '&task=' + task.id;
  try {
    await page.goto(address);
    const comment = page.getByRole('textbox', { name: 'Comment', exact: true });
    const evidence = page.getByLabel('Evidence file');
    const upload = page.getByRole('button', { name: 'Upload evidence', exact: true });
    const main = page.getByRole('main');
    await comment.fill('Unsent approval details');
    await evidence.setInputFiles({ name: 'approval.txt', mimeType: 'text/plain', buffer: Buffer.from('yes') });
    await page.evaluate(() => { window.__uploadResponseDocument = true; });
    await upload.click();
    await expect.poll(() => task.files.length).toBe(1);
    await expect(main).toHaveAttribute('aria-busy', 'true');
    await expect(page.getByText('Your work is temporarily unavailable. Reconnecting…')).toBeVisible({ timeout: 12_000 });
    await expect(main.getByRole('alert')).toHaveText(/could not confirm the change/, { timeout: 25_000 });
    await expect(main).toHaveAttribute('aria-busy', 'false');
    await expect(page.getByRole('link', { name: 'approval.txt', exact: true })).toHaveCount(1);
    await expect(comment).toHaveValue('Unsent approval details');
    await expect(evidence).toHaveValue(/approval\.txt$/);
    await expect(upload).toBeEnabled();
    await upload.click();
    await expect(page.getByText('Evidence uploaded.', { exact: true })).toBeVisible();
    await expect(main).toHaveAttribute('aria-busy', 'false');
    await expect(page.getByRole('link', { name: 'approval.txt', exact: true })).toHaveCount(1);
    await expect(comment).toHaveValue('Unsent approval details');
    assert.equal(keys.length, 2);
    assert.equal(keys[0], keys[1]);
    assert.equal(task.files.length, 1);
    await expect(page).toHaveURL(address);
    assert.equal(await page.evaluate(() => window.__uploadResponseDocument), true);
  } finally {
    release.resolve();
  }
});

test('milestone rows show distinct assignees and unassigned work at desktop and phone widths', async t => {
  const state = workspace();
  const project = launch(state);
  const [approval, review] = project.tasks;
  const names = ['Cedar' + 'W'.repeat(100), 'Vale' + 'M'.repeat(100)];
  const people = [contact, { ...contact, email: 'vale@example.test', subject: 'vale' }];
  for (const [index, person] of people.entries()) {
    apply(state, lead, { action: 'invite', project: project.id, email: person.email }, leads);
    apply(state, { ...person, name: names[index] }, { action: 'redeem', token: state.mail.at(-1).token }, leads);
  }
  Object.assign(review, { owner: 'customer', assignee: people[1].email });
  project.tasks.push({ ...approval, id: 'extra', title: 'Collect evidence', assignee: '' });
  const legacyEmail = 'legacy@example.test';
  project.contacts[legacyEmail] = 'legacy';
  project.tasks.push({ ...approval, id: 'legacy', title: 'Review account history', assignee: legacyEmail });
  const page = await session(t, state, lead);
  await page.goto(origin + '/?project=' + project.id);
  const rows = page.getByRole('region', { name: 'Milestones and tasks' });
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 812 });
    await expect(rows.getByRole('heading', { name: milestone, exact: true })).toBeVisible();
    for (const [index, task] of [approval, review].entries()) {
      const row = rows.getByRole('button', { name: new RegExp(task.title) });
      await expect(row.getByText(`${names[index]} (${people[index].email})`, { exact: true })).toBeVisible();
      await expect(row).toContainText(`Assigned to ${names[index]} (${people[index].email})`);
    }
    await expect(rows.getByRole('button', { name: /Collect evidence/ })).toContainText('Unassigned');
    const legacy = rows.getByRole('button', { name: /Review account history/ });
    await expect(legacy.getByText(legacyEmail, { exact: true })).toBeVisible();
    await expect(legacy).toContainText('Assigned to ' + legacyEmail);
    assert.equal(await rows.evaluate(region => region.scrollWidth <= region.clientWidth), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
});

test('long message captions and their actions fit at 375 and 640 pixels', async t => {
  const previous = process.env.HARBORSTEP_ORIGIN;
  process.env.HARBORSTEP_ORIGIN = 'https://harborstep.example.test';
  t.after(() => {
    if (previous === undefined) delete process.env.HARBORSTEP_ORIGIN;
    else process.env.HARBORSTEP_ORIGIN = previous;
  });
  const context = await browser.newContext();
  t.after(() => context.close());
  await context.route('**/*', route => route.abort());
  const page = await context.newPage();
  for (const width of [375, 640]) {
    await page.setViewportSize({ width, height: 812 });
    for (const kind of ['invitation', 'reminder']) {
      const { html } = mailMessage({ kind, project: 'project', task: 'task', token: kind === 'invitation' ? 'token' : undefined }, milestone);
      await page.setContent(html);
      await expect(page.locator('img')).toHaveCount(0);
      await expect(page.getByRole('link', { name: kind === 'invitation' ? 'Open invitation' : 'Open task' })).toBeVisible();
      const dimensions = await page.locator('main').evaluate(card => {
        const caption = card.querySelector('p:nth-of-type(2)');
        const action = card.querySelector('a');
        return {
          wraps: caption.scrollWidth <= caption.clientWidth,
          multiline: caption.offsetHeight > 28,
          fits: card.getBoundingClientRect().right >= action.getBoundingClientRect().right &&
            document.documentElement.scrollWidth === innerWidth,
        };
      });
      assert.equal(dimensions.wraps, true);
      assert.equal(dimensions.fits, true);
      if (kind === 'invitation') assert.equal(dimensions.multiline, true);
    }
  }
});

test('gallery', { skip: process.env.GALLERY !== '1' }, async t => {
  const now = new Date('2026-03-09T10:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const state = workspace();
  for (const task of state.plans[0].tasks) task.milestone = 'Workspace setup';
  const project = launch(state);
  for (const [name, customer] of [['Team onboarding', 'Maple Studio'], ['Product launch', 'Coast Design']]) {
    apply(state, lead, { action: 'launch', name, customer, plan: state.plans[0].id }, leads);
  }
  const page = await session(t, state, lead);
  await page.clock.setFixedTime(now);
  async function capture(name) {
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(0, 0);
    await page.screenshot({ path: '.neander/screenshots/' + name + '.png', animations: 'disabled' });
  }
  await page.goto(origin);
  await expect(page.getByText('Maple Studio', { exact: true }).first()).toBeVisible();
  await capture('cover');
  await page.getByRole('button', { name: /Launch project/ }).first().click();
  await page.getByLabel('Project name').fill('Partner onboarding');
  await capture('workspace');
  await page.goto(origin + '/?project=' + project.id);
  await expect(page.getByRole('heading', { name: 'Cedar launch' })).toBeVisible();
  await capture('project');
  await page.goto(origin + '/?project=' + project.id + '&task=' + project.tasks[1].id);
  await expect(page.getByText('Lead review', { exact: true }).first()).toBeVisible();
  await capture('task');
  await page.goto(origin + '/?view=plans');
  await page.getByRole('button', { name: /Pilot/ }).click();
  await expect(page.getByRole('heading', { name: 'Edit plan' })).toBeVisible();
  await capture('plan');
});
