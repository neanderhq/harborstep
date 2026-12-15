import { NextRequest, NextResponse } from 'next/server';
import { apply, AppError, evidenceFor, field, projectFor, queueReminders, snapshot } from '../../../../lib/workflow';
import type { Actor, Lead } from '../../../../lib/workflow';
import { beginLogin, cookieOptions, equal, finishLogin, loginCallbackCookie, loginFailureTarget, loginSeconds, session, sessionCookie, sessionSeconds, sessionValue } from '../../../../lib/identity';
import { change, deliver, invitationDelivery, objectKey, origin, read, readObject, saveEvidence, setting } from '../../../../lib/services';

import { body, readAction } from '../../../../lib/request-body';

type Context = { params: Promise<{ path?: string[] }> };
const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
const json = (result: unknown, status = 200) => NextResponse.json(result, { status, headers });
const notFound = () => new AppError(404, 'This item is unavailable.');

function handleError(error: unknown) {
  if (error instanceof AppError) return json({ error: error.message }, error.status);
  return json({ error: 'Harborstep could not finish the request. Try again.' }, 502);
}

function identity(request: NextRequest) {
  const value = session(request.cookies.get(sessionCookie)?.value);
  if (!value) throw new AppError(401, 'Sign in to open Harborstep.');
  return value;
}

function withRole(value: ReturnType<typeof identity>, leads: Lead[]): Actor {
  const lead = leads.find(item => item.email === value.email);
  return { ...value, name: lead?.name ?? value.name, lead: Boolean(lead) };
}

function sameOrigin(request: NextRequest) {
  if (request.headers.get('origin') !== origin()) throw new AppError(403, 'This request is unavailable.');
}

function redirect(url: URL) {
  return NextResponse.redirect(url, { status: 303, headers });
}

async function evidenceUpload(request: NextRequest, projectId: string, taskId: string) {
  const user = identity(request);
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
  const isCallback = path.join('/') === 'auth/callback';
  let login: ReturnType<typeof loginCallbackCookie> = undefined;
  try {
    if (path.join('/') === 'auth/login') {
      const login = await beginLogin(request.nextUrl.searchParams);
      const response = redirect(login.redirect);
      response.cookies.set(login.cookieName, login.cookie, { ...cookieOptions, maxAge: loginSeconds });
      return response;
    }
    if (isCallback) {
      login = loginCallbackCookie(request.nextUrl.searchParams, name => request.cookies.get(name)?.value);
      const auth = await finishLogin(request.nextUrl.searchParams, login?.value);
      const target = new URL('/', origin());
      if (auth.invite) target.searchParams.set('invite', auth.invite);
      if (auth.project) target.searchParams.set('project', auth.project);
      if (auth.task) target.searchParams.set('task', auth.task);
      const response = redirect(target);
      response.cookies.set(sessionCookie, sessionValue(auth.identity), { ...cookieOptions, maxAge: sessionSeconds });
      if (login) response.cookies.set(login.name, '', { ...cookieOptions, maxAge: 0 });
      return response;
    }
    const user = identity(request);
    const { state, leads } = await read();
    const actor = withRole(user, leads);
    if (!path.length) return json(snapshot(state, actor, leads));
    if (path[0] === 'evidence' && path.length === 4) {
      const [, project, task, file] = path;
      const item = evidenceFor(state, actor, project, task, file);
      const bytes = await readObject(objectKey(project, task, file));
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
    throw notFound();
  } catch (error) {
    if (path[0] === 'auth') {
      try {
        const target = loginFailureTarget(request.nextUrl.searchParams, login?.value, isCallback);
        const response = redirect(target);
        if (login) response.cookies.set(login.name, '', { ...cookieOptions, maxAge: 0 });
        return response;
      } catch { /* Return the configuration error when no public origin is configured. */ }
    }
    return handleError(error);
  }
}

export async function POST(request: NextRequest, { params }: Context) {
  const path = (await params).path ?? [];
  try {
    if (path.join('/') === 'jobs/reminders') {
      const key = setting('HARBORSTEP_SCHEDULER_SECRET');
      if (key.length < 32 || !equal(request.headers.get('authorization') ?? '', 'Bearer ' + key)) {
        throw new AppError(401, 'This job requires scheduler authorization.');
      }
      await change((state, leads) => queueReminders(state, leads, new Date()));
      const delivery = await deliver();
      return json(delivery, delivery.failed || delivery.remaining ? 503 : 200);
    }
    sameOrigin(request);
    if (path.join('/') === 'auth/logout') {
      const response = json({ signedOut: true });
      response.cookies.set(sessionCookie, '', { ...cookieOptions, maxAge: 0 });
      return response;
    }
    if (path[0] === 'evidence' && path.length === 3) return await evidenceUpload(request, path[1], path[2]);
    if (path.length) throw notFound();
    const user = identity(request);
    const input = await readAction(request);
    const result = await change((state, leads) => apply(state, withRole(user, leads), input, leads));
    if (input.action === 'invite' && result) {
      try {
        return json({ delivery: await invitationDelivery(result) });
      } catch {
        return json({ delivery: 'queued' });
      }
    }
    return json({ result });
  } catch (error) { return handleError(error); }
}
