import { after, NextRequest, NextResponse } from 'next/server';
import { apply, AppError, commentPage, evidenceFor, field, projectFor, snapshot, taskFor, unconfirmedReminders } from '../../../../lib/workflow';
import type { Actor, Lead } from '../../../../lib/workflow';
import { cookieOptions, destination, equal, redeemSignInLink, revokeSession, sendSignInLink, session, sessionCookie, sessionSeconds, sessionValue } from '../../../../lib/identity';
import type { Identity } from '../../../../lib/identity';
import { change, invitationDelivery, objectKey, origin, read, readObject, saveEvidence } from '../../../../lib/services';
import { ensureReminderSchedule, runReminders, schedulerAuthorization } from '../../../../lib/reminders';
import { body, readAction } from '../../../../lib/request-body';
import { createSignInBudget } from '../../../../lib/sign-in-budget';

type Context = { params: Promise<{ path?: string[] }> };
const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
const json = (result: unknown, status = 200) => NextResponse.json(result, { status, headers });
const notFound = () => new AppError(404, 'This item is unavailable.');
const checkSignInBudget = createSignInBudget();

function handleError(error: unknown) {
  if (error instanceof AppError) return json({ error: error.message }, error.status);
  return json({ error: 'Neander Customer Onboarding could not finish the request. Try again.' }, 502);
}

async function identity(request: NextRequest) {
  const value = await session(request.cookies.get(sessionCookie)?.value);
  if (!value) throw new AppError(401, 'Sign in to open Neander Customer Onboarding.');
  return value;
}

function withRole(value: Identity, leads: Lead[]): Actor {
  const lead = leads.find(item => item.email === value.email && item.subject === value.subject);
  return { ...value, name: lead?.name ?? value.name, lead: Boolean(lead) };
}

let scheduleRegistration: Promise<void> | undefined;

function registerSchedule() {
  return scheduleRegistration ??= ensureReminderSchedule()
    .catch(() => { console.warn('Harborstep could not register its managed reminder schedule.'); })
    .finally(() => { scheduleRegistration = undefined; });
}

function sameOrigin(request: NextRequest) {
  if (request.headers.get('origin') !== origin()) throw new AppError(403, 'This request is unavailable.');
}

function redirect(url: URL) {
  return NextResponse.redirect(url, { status: 303, headers });
}

async function evidenceUpload(request: NextRequest, projectId: string, taskId: string) {
  const user = await identity(request);
  const visibility = request.headers.get('x-evidence-visibility') === 'lead' ? 'lead' : 'customer';
  const key = request.headers.get('x-evidence-key');
  if (key !== null && !/^[a-zA-Z0-9_-]{1,64}$/.test(key)) throw new AppError(400, 'Choose the file again.');
  let name: string;
  try {
    name = field(decodeURIComponent(request.headers.get('x-evidence-name') ?? ''), 'a file name', 180);
    if ([...name].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) throw new Error();
  } catch {
    throw new AppError(400, 'Choose a file with a valid name.');
  }
  const bytes = await body(request, 8 * 1024 * 1024);
  if (!bytes.length) throw new AppError(400, 'Choose a nonempty file.');
  const fileId = await saveEvidence(projectId, taskId, leads => withRole(user, leads), name, bytes, visibility, key ?? undefined);
  return json({ id: fileId }, 201);
}

export async function GET(request: NextRequest, { params }: Context) {
  const path = (await params).path ?? [];
  try {
    if (path.join('/') === 'auth/login') {
      const target = destination(request.nextUrl.searchParams);
      target.searchParams.set('signin', 'start');
      return redirect(target);
    }
    const user = await identity(request);
    const { state, leads } = await read();
    const actor = withRole(user, leads);
    if (!path.length) {
      // A signed-in lead can recover a failed registration on a later workspace load.
      if (actor.lead && !state.reminderSchedule) after(registerSchedule);
      return json(snapshot(state, actor, leads));
    }
    if (path.join('/') === 'jobs/status' && actor.lead) {
      return json({
        schedule: state.reminderSchedule?.arn,
        lastRun: state.reminderSchedule?.lastRun,
        invocation: state.reminderSchedule?.invocation,
        unconfirmedReminders: unconfirmedReminders(state),
        messages: state.mail.filter(mail => mail.providerMessageId).map(mail => ({
          kind: mail.kind, project: mail.project, task: mail.task, sent: mail.sent, providerId: mail.providerMessageId,
        })),
      });
    }
    if (path[0] === 'evidence' && path.length === 4) {
      const [, project, task, file] = path;
      const item = evidenceFor(state, actor, project, task, file);
      const bytes = await readObject(objectKey(project, task, item));
      const name = encodeURIComponent(item.name).replace(/['()*]/g, value => '%' + value.charCodeAt(0).toString(16));
      return new Response(bytes, { headers: {
        ...headers, 'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': `attachment; filename*=UTF-8''${name}`,
      } });
    }
    if (path[0] === 'projects' && path.length === 2) {
      projectFor(state, actor, path[1]);
      const data = snapshot(state, actor, leads);
      return json(data.projects.find(project => project.id === path[1]));
    }
    if (path[0] === 'projects' && path[2] === 'tasks' && path[4] === 'comments' && path.length === 5) {
      const task = taskFor(projectFor(state, actor, path[1]), actor, path[3]);
      const before = request.nextUrl.searchParams.get('before');
      return json(commentPage(task, actor, before === null ? undefined : field(before, 'a comment cursor')));
    }
    throw notFound();
  } catch (error) { return handleError(error); }
}

export async function POST(request: NextRequest, { params }: Context) {
  const path = (await params).path ?? [];
  try {
    if (path.join('/') === 'jobs/reminders') {
      if (!equal(request.headers.get('authorization') ?? '', 'Bearer ' + schedulerAuthorization())) {
        throw new AppError(401, 'This job requires scheduler authorization.');
      }
      const invocation = request.headers.get('x-harborstep-invocation');
      if (!invocation || !/^[a-f0-9-]{36}$/.test(invocation)) throw new AppError(400, 'Invalid reminder invocation.');
      const delivery = await runReminders(invocation);
      const status = delivery.failed || delivery.remaining ? 503 : delivery.requiresReconciliation ? 409 : 200;
      return json(delivery, status);
    }
    sameOrigin(request);
    if (path.join('/') === 'auth/link') {
      const input = await readAction(request, 2 * 1024);
      checkSignInBudget('link', request.headers, input.email);
      await sendSignInLink(input, destination(request.nextUrl.searchParams));
      return json({ accepted: true });
    }
    if (path.join('/') === 'auth/redeem') {
      // Leave room for a 2,048-character code even if JSON escapes each character.
      const input = await readAction(request, 16 * 1024);
      checkSignInBudget('redeem', request.headers);
      const user = await redeemSignInLink(input);
      const response = json({ signedIn: true, destination: destination(request.nextUrl.searchParams).href });
      response.cookies.set(sessionCookie, await sessionValue(user), { ...cookieOptions, maxAge: sessionSeconds });
      return response;
    }
    if (path.join('/') === 'auth/logout') {
      await revokeSession(request.cookies.get(sessionCookie)?.value);
      const response = json({ signedOut: true });
      response.cookies.set(sessionCookie, '', { ...cookieOptions, maxAge: 0 });
      return response;
    }
    if (path[0] === 'evidence' && path.length === 3) return await evidenceUpload(request, path[1], path[2]);
    if (path.length) throw notFound();
    const user = await identity(request);
    const input = await readAction(request);
    const result = await change((state, leads) => {
      const actor = withRole(user, leads);
      return { value: apply(state, actor, input, leads), lead: actor.lead };
    });
    if (result.lead && ['launch', 'sample', 'invite'].includes(String(input.action))) {
      after(registerSchedule);
    }
    if (input.action === 'invite' && result.value) {
      try {
        return json({ delivery: await invitationDelivery(result.value) });
      } catch {
        return json({ delivery: 'queued' });
      }
    }
    return json({ result: result.value });
  } catch (error) { return handleError(error); }
}
