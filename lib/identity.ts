import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { AppError, digest, email, field } from './workflow.ts';
import { change, origin, read, setting, sql } from './services.ts';

export type Identity = { email: string; name: string; subject: string };
export const sessionCookie = '__Host-harborstep';
export const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: true, path: '/' } as const;
export const sessionSeconds = 8 * 60 * 60;
// Use Node's loader for platform mounts that exist only after the image starts.
const requireRuntime = process.getBuiltinModule('node:module').createRequire(join(process.cwd(), 'package.json'));

export function equal(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function sign(purpose: string, value: string) {
  const key = setting('HARBORSTEP_SESSION_SECRET');
  if (Buffer.byteLength(key) < 32) throw new AppError(503, 'Neander Customer Onboarding setup is incomplete.');
  return createHmac('sha256', key).update(purpose + '\0' + value).digest('base64url');
}

function tenant() {
  return {
    projectId: setting('NEANDER_AUTH_PROJECT_ID'),
    tenantId: setting('NEANDER_AUTH_TENANT_ID'),
    apiKey: setting('NEANDER_AUTH_API_KEY'),
  };
}

function tenantSubject(uid: string) {
  const { projectId, tenantId } = tenant();
  return 'identity-platform:' + digest(JSON.stringify([projectId, tenantId, uid]));
}

export async function sessionValue(identity: Identity) {
  const id = randomUUID();
  const expires = Date.now() + sessionSeconds * 1000;
  const value = Buffer.from(JSON.stringify({ id, identity, expires })).toString('base64url');
  const cookie = value + '.' + sign('managed-session', value);
  await sql(`WITH expired AS (DELETE FROM harborstep_sessions WHERE expires_at <= now())
    INSERT INTO harborstep_sessions (id, expires_at) VALUES ($1, $2)`, [id, new Date(expires)]);
  return cookie;
}

function sessionDetails(cookie: string | undefined) {
  if (!cookie) return;
  const [value, signature, extra] = cookie.split('.');
  if (!value || !signature || extra !== undefined || !equal(sign('managed-session', value), signature)) return;
  try {
    const details = JSON.parse(Buffer.from(value, 'base64url').toString()) as {
      id?: string; identity: Identity; expires: number;
    };
    if (details.id && details.expires > Date.now()) return details;
  } catch { /* Treat invalid cookies as signed out. */ }
}

export async function session(cookie: string | undefined) {
  const details = sessionDetails(cookie);
  if (!details) return;
  const active = await sql('SELECT id FROM harborstep_sessions WHERE id = $1 AND expires_at > now()', [details.id]);
  if (active.rows.length) return details.identity;
}

export async function revokeSession(cookie: string | undefined) {
  const details = sessionDetails(cookie);
  if (details) await sql('DELETE FROM harborstep_sessions WHERE id = $1', [details.id]);
}

export function destination(parameters: URLSearchParams) {
  const target = new URL('/', origin());
  for (const key of ['invite', 'project', 'task']) {
    const value = parameters.get(key);
    if (value && /^[a-zA-Z0-9_-]{1,64}$/.test(value)) target.searchParams.set(key, value);
  }
  return target;
}

async function publisherEmail() {
  const endpoint = process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL;
  try {
    if (!endpoint) {
      const helper = process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER;
      if (!helper) return;
      if (!isAbsolute(helper)) throw new Error('Expected a mounted Preview helper');
      const { requestPreviewOwner } = requireRuntime(helper) as { requestPreviewOwner(): Promise<string | null> };
      const owner = await requestPreviewOwner();
      return owner === null ? undefined : email(owner);
    }

    const runtime = URL.parse(process.env.NEANDER_PUBLISHED_RUNTIME_URL ?? '');
    if (process.env.NEANDER_AUTH_CREDENTIAL_MODE !== 'app-pass' || !runtime ||
        runtime.protocol !== 'https:' || runtime.href !== `${runtime.origin}/` ||
        endpoint !== `${runtime.origin}/cloud/auth/first-publisher`) {
      throw new Error('Invalid first-publisher binding');
    }
    const { requestFirstPublisher } = requireRuntime('/run/secrets/publisher.cjs') as {
      requestFirstPublisher(): Promise<Response>;
    };
    const response = await requestFirstPublisher();
    if (!response.ok) throw new Error('First-publisher lookup failed');
    const publisher = await response.json() as { email: string };
    return email(publisher.email);
  } catch {
    throw new AppError(503, 'Workspace setup is temporarily unavailable.');
  }
}

async function identityRequest(action: string, payload: Record<string, unknown>) {
  const { tenantId, apiKey } = tenant();
  const url = new URL('https://identitytoolkit.googleapis.com/v1/accounts:' + action);
  url.searchParams.set('key', apiKey);
  return fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, tenantId }), redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
  });
}

export async function sendSignInLink(input: Record<string, unknown>, target: URL) {
  const address = email(input.email);
  const { state, leads } = await read();
  const invite = target.searchParams.get('invite');
  const known = leads.some(lead => lead.email === address) ||
    state.projects.some(project => Object.hasOwn(project.contacts, address)) ||
    state.invites.some(row => row.email === address && !row.redeemed && row.expires > new Date().toISOString() &&
      invite && row.digest === digest(invite));
  if (!known) {
    if (leads.length) return;
    const publisher = await publisherEmail();
    if (!publisher) throw new AppError(503, 'Publish this workspace in Neander to set up the first lead.');
    if (address !== publisher) return;
  }
  target.searchParams.set('signin', 'link');
  const response = await identityRequest('sendOobCode', {
    requestType: 'EMAIL_SIGNIN', email: address, continueUrl: target.href, canHandleCodeInApp: true,
  });
  if (response.status === 429) throw new AppError(429, 'Wait a moment before requesting another link.');
  if (!response.ok) throw new AppError(503, 'Sign-in links are temporarily unavailable.');
}

export async function redeemSignInLink(input: Record<string, unknown>): Promise<Identity> {
  const address = email(input.email);
  const code = field(input.code, 'a sign-in code', 2048);
  const response = await identityRequest('signInWithEmailLink', { email: address, oobCode: code });
  if (response.status >= 500) throw new AppError(503, 'Managed sign-in is temporarily unavailable.');
  if (!response.ok) throw new AppError(401, 'This sign-in link is invalid or expired. Request a new link.');
  const result = await response.json() as { idToken?: string; localId?: string };
  if (!result.idToken || !result.localId) throw new AppError(502, 'Managed sign-in did not return an account.');

  // The token comes directly from the managed exchange; lookup verifies it at the provider.
  const { projectId, tenantId } = tenant();
  let claims: { aud?: string; iss?: string; sub?: string; firebase?: { tenant?: string } };
  try {
    claims = JSON.parse(Buffer.from(result.idToken.split('.')[1], 'base64url').toString());
  } catch {
    throw new AppError(502, 'Managed sign-in returned an invalid account token.');
  }
  if (claims?.aud !== projectId || claims.iss !== 'https://securetoken.google.com/' + projectId ||
      claims.sub !== result.localId || claims.firebase?.tenant !== tenantId) {
    throw new AppError(403, 'Sign in with this workspace’s verified account.');
  }
  const check = await identityRequest('lookup', { idToken: result.idToken });
  if (!check.ok) throw new AppError(502, 'Managed sign-in could not verify this account.');
  const { users } = await check.json() as { users?: { localId: string; email: string; emailVerified: boolean; disabled?: boolean; displayName?: string }[] };
  const user = users?.[0];
  if (!user || user.localId !== result.localId || user.emailVerified !== true || user.disabled || email(user.email) !== address) {
    throw new AppError(403, 'Sign in with a verified email address.');
  }
  const identity = { subject: tenantSubject(user.localId), email: address, name: user.displayName?.slice(0, 120) || address };
  await bindMembership(identity);
  return identity;
}

async function bindMembership(identity: Identity) {
  const { state, leads } = await read();
  if (!leads.length && identity.email === await publisherEmail()) {
    // The unique partial index serializes competing first-publisher claims.
    await sql(`INSERT INTO harborstep_leads (email, name, subject, first_publisher)
      SELECT $1, $2, $3, true WHERE NOT EXISTS (SELECT 1 FROM harborstep_leads)
      ON CONFLICT DO NOTHING`, [identity.email, identity.name, identity.subject]);
  } else if (leads.some(lead => lead.email === identity.email && !lead.subject)) {
    await sql('UPDATE harborstep_leads SET subject = $2 WHERE email = $1 AND subject IS NULL',
      [identity.email, identity.subject]);
  }
  if (state.projects.some(project => project.contacts[identity.email]?.startsWith('legacy:'))) {
    await change(workspace => {
      for (const project of workspace.projects) {
        if (project.contacts[identity.email]?.startsWith('legacy:')) project.contacts[identity.email] = identity.subject;
      }
    });
  }
}
