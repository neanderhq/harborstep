import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';

const configured = new URL(process.env.NEANDER_CERTIFICATION_ORIGIN);
assert.equal(configured.protocol, 'https:', 'Require the disposable staging origin');
assert.equal(configured.href, configured.origin + '/', 'Require an origin without a path');
const origin = configured.origin;
const inbox = process.env.NEANDER_CERTIFICATION_INBOX?.toLowerCase();
const mailToken = process.env.NEANDER_CERTIFICATION_MAIL_TOKEN;
const output = process.argv[2];
assert.ok(inbox && mailToken && output, 'Require the publisher test inbox and output path');
const root = '/api/workspace';
const run = 'Certification ' + randomUUID();
let session;

async function app(path, { data, body, headers = {}, status = 200, anonymous = false } = {}) {
  const method = data || body ? 'POST' : 'GET';
  const response = await fetch(origin + path, {
    method, body: data ? JSON.stringify(data) : body,
    headers: {
      ...(method === 'POST' ? { origin } : {}),
      ...(data ? { 'content-type': 'application/json' } : {}),
      ...(!anonymous && session ? { cookie: session } : {}), ...headers,
    },
    redirect: 'error', signal: AbortSignal.timeout(40_000),
  });
  assert.equal(response.status, status, method + ' ' + path.split('?')[0]);
  return response;
}

const read = async (path = '') => (await app(root + path)).json();
const action = async data => (await app(root, { data })).json();

async function mailbox(path) {
  const response = await fetch('https://api.mail.tm' + path, {
    headers: { Authorization: 'Bearer ' + mailToken }, redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, 200, 'Read the dedicated staging inbox');
  return response.json();
}

function actionLink(value, match) {
  let url = URL.parse(value);
  for (let depth = 0; url && depth < 3; depth++) {
    const next = URL.parse(url.searchParams.get('continueUrl') ?? '');
    if (match(url, next)) return url;
    url = URL.parse(url.searchParams.get('link') ?? '');
  }
}

async function waitFor(readValue, limit, label) {
  const deadline = Date.now() + limit;
  while (Date.now() < deadline) {
    const value = await readValue();
    if (value) return value;
    await pause(4000);
  }
  assert.fail(label);
}

const seen = new Set();
async function findMail(subject, match, label) {
  return waitFor(async () => {
    for (const entry of (await mailbox('/messages'))['hydra:member']) {
      if (seen.has(entry.id) || !subject(entry.subject)) continue;
      const message = await mailbox('/messages/' + encodeURIComponent(entry.id));
      if (!message.to?.some(item => item.address.toLowerCase() === inbox)) continue;
      for (const candidate of (message.text ?? '').match(/https:\/\/[^\s<>]+/g) ?? []) {
        const link = actionLink(candidate, match);
        if (link) {
          seen.add(entry.id);
          return { id: entry.id, link };
        }
      }
    }
  }, 240_000, label);
}

async function signIn(marker) {
  // A new fixture ID identifies the provider email for this login and no other run.
  const query = '?project=' + marker;
  await app(root + '/auth/link' + query, { data: { email: inbox }, anonymous: true });
  const { link, id } = await findMail(() => true, (url, next) => {
    const target = next?.origin === origin ? next : url;
    return target.origin === origin && target.searchParams.get('project') === marker &&
      target.searchParams.get('signin') === 'link' && url.searchParams.has('oobCode');
  }, 'The managed tenant did not deliver a matching sign-in link');
  const response = await app(root + '/auth/redeem' + query, {
    data: { email: inbox, code: link.searchParams.get('oobCode') }, anonymous: true,
  });
  session = response.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-harborstep='))?.split(';')[0];
  assert.ok(session, 'Establish the managed publisher session');
  assert.equal((await read()).actor.lead, true, 'Bind the verified first publisher as lead');
  return id;
}

await app('/api/health');
await app(root, { status: 401 });
await app(root + '/jobs/reminders', { data: {}, status: 401 });
const signInReceipt = await signIn(randomUUID());
const baseline = await read();
assert.equal(baseline.projects.length, 0);
assert.equal(baseline.plans.length, 1);
const planName = run + ' plan';
await action({ action: 'save-plan', name: planName, creationKey: randomUUID(),
  tasks: [
    { id: 'internal', title: 'Check the launch brief', milestone: 'Readiness', owner: 'lead', days: 0, dependencies: [] },
    { id: 'contact', title: 'Approve the handoff', milestone: 'Readiness', owner: 'customer', days: 14, dependencies: ['internal'] },
  ],
});
const plan = (await read()).plans.find(item => item.name === planName);
assert.ok(plan, 'Read the saved plan from PostgreSQL');
const { result: project } = await action({
  action: 'launch', name: run, customer: 'Fictional Cedar Tools', plan: plan.id, launchKey: randomUUID(),
});
const opened = await read('/projects/' + project);
const task = opened.tasks.find(item => item.owner === 'lead').id;
const customerTask = opened.tasks.find(item => item.owner === 'customer').id;

const contents = 'Fictional private launch evidence for ' + run;
const uploaded = await app(root + '/evidence/' + project + '/' + task, {
  body: contents, status: 201, headers: { 'x-evidence-name': 'launch.txt', 'x-evidence-visibility': 'lead', 'x-evidence-key': randomUUID() },
});
const { id: file } = await uploaded.json();
const download = root + '/evidence/' + project + '/' + task + '/' + file;
await app(download, { anonymous: true, status: 401 });
assert.equal(await (await app(download)).text(), contents);

await action({ action: 'invite', project, email: inbox, inviteKey: randomUUID() });
const invitation = await findMail(subject => subject.includes(run) && /invitation/i.test(subject),
  url => url.origin === origin && url.searchParams.has('invite'), 'No invitation reached the test inbox');
const invite = { action: 'redeem', token: invitation.link.searchParams.get('invite') };
await app(root, { data: invite, anonymous: true, status: 401 });
assert.equal((await action(invite)).result, project);

const reminder = await findMail(subject => subject.includes(run) && /reminder/i.test(subject),
  url => url.origin === origin && url.searchParams.get('project') === project && url.searchParams.get('task') === task,
  'No scheduled due-task reminder reached the test inbox');
const job = await waitFor(async () => {
  const state = await read('/jobs/status');
  if (state.lastRun && state.invocation && state.messages.some(item => item.kind === 'reminder' && item.project === project && item.task === task)) return state;
}, 60_000, 'No managed function execution or SES reminder acknowledgement was recorded');
assert.match(job.schedule, /^arn:[^:]+:scheduler:[^:]+:\d+:schedule\//);
const invitationSend = job.messages.find(item => item.project === project && item.kind === 'invitation');
const reminderSend = job.messages.find(item => item.project === project && item.task === task);
assert.ok(invitationSend?.providerId && reminderSend?.providerId, 'Require the SES message IDs returned by the real sends');

await action({ action: 'complete', project, task });
await action({ action: 'complete', project, task: customerTask });
await action({ action: 'go-live', project });
const later = await waitFor(async () => {
  const state = await read('/jobs/status');
  if (state.lastRun > job.lastRun && state.invocation !== job.invocation) return state;
}, 240_000, 'No subsequent managed tick arrived after task completion');
assert.equal(later.messages.filter(item => item.kind === 'reminder' && item.project === project).length, 1);

const signedOut = session;
await signIn(randomUUID());
assert.ok(session !== signedOut, 'Establish a separate session for the same lead');
await app(root + '/auth/logout', { data: {}, headers: { cookie: signedOut } });
await app(root, { headers: { cookie: signedOut }, status: 401 });
const comment = { action: 'comment', project, task, text: 'Certification after sign-out', creationKey: randomUUID() };
await app(root, { data: comment, headers: { cookie: signedOut }, status: 401 });
await app(root, { anonymous: true, status: 401 });
const afterSignOut = await read('/projects/' + project);
assert.ok(afterSignOut.liveAt, 'Read go-live state in the separate active session');
assert.ok(!afterSignOut.tasks.find(item => item.id === task).comments.some(item => item.text === comment.text),
  'Reject the signed-out session before changing workspace data');
await action(comment);
const afterComment = await read('/projects/' + project);
assert.ok(afterComment.tasks.find(item => item.id === task).comments.some(item => item.text === comment.text),
  'Save a workspace change in the separate active session');
assert.equal(await (await app(download)).text(), contents);
assert.ok((await read()).plans.some(item => item.id === plan.id));

const passed = reference => ({ status: 'passed', reference });
await writeFile(output, JSON.stringify({
  auth: passed('Managed first-publisher sign-in email ' + signInReceipt +
    '. Signed-out session received 401 for read and mutation. Separate session read and saved successfully.'),
  database: passed('Saved plan ' + plan.id + ' and go-live project ' + project + ' reopened after sign-out'),
  storage: passed('Private object ' + file + ' matched uploaded bytes twice and denied anonymous access'),
  email: passed('Invitation inbox ' + invitation.id + ' / SES ' + invitationSend.providerId +
    ', reminder inbox ' + reminder.id + ' / SES ' + reminderSend.providerId),
  scheduling: passed(job.schedule + ' ran again after completion with one reminder for project ' + project),
  functions: passed('Lambda invocation ' + job.invocation + ' recorded after the scheduled send to SES ' + reminderSend.providerId),
}) + '\n');
