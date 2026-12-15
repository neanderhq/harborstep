import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { AppError, email } from './workflow.ts';
import { integration, origin, setting } from './services.ts';

export type Identity = { email: string; name: string; subject: string };
type Destination = { invite?: string; project?: string; task?: string };
type Login = Destination & { verifier: string; state: string; deadline?: number };
export const sessionCookie = '__Host-harborstep';
const loginCookie = '__Host-harborstep-login';
export function loginCookieName(parameters: URLSearchParams) {
  const state = parameters.get('state');
  return state && /^[a-zA-Z0-9_-]{43}$/.test(state) ? `${loginCookie}-${state}` : undefined;
}
export const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: true, path: '/' } as const;
export const sessionSeconds = 8 * 60 * 60;
export const loginSeconds = sessionSeconds;
const authorizationSeconds = 600;
const random = () => randomBytes(32).toString('base64url');

export function equal(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function sign(value: string) {
  const key = setting('HARBORSTEP_SESSION_SECRET');
  if (Buffer.byteLength(key) < 32) throw new AppError(503, 'Harborstep setup is incomplete.');
  return createHmac('sha256', key).update(value).digest('base64url');
}

function seal(value: unknown, purpose: string, seconds: number) {
  const text = Buffer.from(JSON.stringify({ purpose, value, exp: Date.now() + seconds * 1000 })).toString('base64url');
  return text + '.' + sign(text);
}

function open<T>(value: string | undefined, purpose: string): T | undefined {
  if (!value) return;
  const [text, signature, extra] = value.split('.');
  if (!text || !signature || extra !== undefined || !equal(sign(text), signature)) return;
  try {
    const payload = JSON.parse(Buffer.from(text, 'base64url').toString());
    if (payload.purpose === purpose && payload.exp > Date.now()) return payload.value as T;
  } catch { /* Treat invalid cookies as signed out. */ }
}

export const session = (value: string | undefined) => open<Identity>(value, 'session');
export const sessionValue = (value: Identity) => seal(value, 'session', sessionSeconds);
const callback = () => origin() + '/api/workspace/auth/callback';
const safeKey = (value: string | null) => value && /^[a-zA-Z0-9_-]{1,64}$/.test(value) ? value : undefined;

function destination(parameters: URLSearchParams): Destination {
  return { invite: safeKey(parameters.get('invite')), project: safeKey(parameters.get('project')), task: safeKey(parameters.get('task')) };
}

function callbackLogin(parameters: URLSearchParams, cookie: string | undefined) {
  const login = open<Login>(cookie, 'login');
  if (login && equal(login.state, parameters.get('state') ?? '')) return login;
}

export function loginCallbackCookie(parameters: URLSearchParams, getCookie: (name: string) => string | undefined) {
  const name = loginCookieName(parameters);
  if (!name) return;
  const value = getCookie(name);
  if (value) return { name, value };
  const legacy = getCookie(loginCookie);
  if (callbackLogin(parameters, legacy)) return { name: loginCookie, value: legacy };
}

export function loginFailureTarget(parameters: URLSearchParams, cookie: string | undefined, isCallback: boolean) {
  const saved = isCallback ? callbackLogin(parameters, cookie) : destination(parameters);
  const target = new URL('/', origin());
  target.searchParams.set('signin', 'failed');
  for (const key of ['invite', 'project', 'task'] as const) {
    if (saved?.[key]) target.searchParams.set(key, saved[key]);
  }
  return target;
}

async function discovery() {
  const issuer = setting('HARBORSTEP_OIDC_ISSUER');
  if (new URL(issuer).protocol !== 'https:') throw new AppError(503, 'Harborstep setup is incomplete.');
  const data = await integration<{
    issuer: string; authorization_endpoint: string; token_endpoint: string; userinfo_endpoint: string;
  }>(issuer.replace(/\/$/, '') + '/.well-known/openid-configuration');
  if (data.issuer !== issuer || [data.authorization_endpoint, data.token_endpoint, data.userinfo_endpoint]
    .some(endpoint => !endpoint || new URL(endpoint).protocol !== 'https:')) {
    throw new AppError(502, 'Managed sign-in is unavailable.');
  }
  return data;
}

export async function beginLogin(parameters: URLSearchParams) {
  const discoveryData = await discovery();
  const value: Login = {
    ...destination(parameters), verifier: random(), state: random(), deadline: Date.now() + authorizationSeconds * 1000,
  };
  const redirect = new URL(discoveryData.authorization_endpoint);
  redirect.search = new URLSearchParams({
    client_id: setting('HARBORSTEP_OIDC_CLIENT_ID'), response_type: 'code', scope: 'openid email profile',
    redirect_uri: callback(), state: value.state, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(value.verifier).digest('base64url'),
  }).toString();
  if (parameters.get('switch') === '1') redirect.searchParams.set('prompt', 'select_account');
  return { redirect, cookie: seal(value, 'login', loginSeconds), cookieName: `${loginCookie}-${value.state}` };
}

export async function finishLogin(parameters: URLSearchParams, cookie: string | undefined) {
  const login = callbackLogin(parameters, cookie);
  const code = parameters.get('code');
  if (!login || !code || (login.deadline !== undefined && login.deadline <= Date.now())) {
    throw new AppError(400, 'Sign-in expired. Start again from Harborstep.');
  }
  const data = await discovery();
  const tokens = await integration<{ access_token: string }>(data.token_endpoint, {
    method: 'POST', body: new URLSearchParams({
      grant_type: 'authorization_code', code, redirect_uri: callback(), code_verifier: login.verifier,
      client_id: setting('HARBORSTEP_OIDC_CLIENT_ID'), client_secret: setting('HARBORSTEP_OIDC_CLIENT_SECRET'),
    }),
  });
  if (!tokens.access_token) throw new AppError(401, 'Managed sign-in did not return an account.');
  const user = await integration<{ sub: string; email: string; email_verified: boolean; name?: string }>(
    data.userinfo_endpoint, { headers: { Authorization: `Bearer ${tokens.access_token}` } },
  );
  if (user.email_verified !== true || typeof user.sub !== 'string' || !user.sub || user.sub.length > 255) {
    throw new AppError(401, 'Sign in with a verified email address.');
  }
  const address = email(user.email);
  return {
    identity: { email: address, name: typeof user.name === 'string' ? user.name.slice(0, 120) || address : address, subject: user.sub },
    invite: login.invite, project: login.project, task: login.task,
  };
}
