import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError, digest, email, field } from './workflow.ts';
import { change, integration, origin, read, setting, sql } from './services.ts';

export type Identity = { email: string; name: string; subject: string };
export const sessionCookie = '__Host-harborstep';
export const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: true, path: '/' } as const;
export const sessionSeconds = 8 * 60 * 60;

export function equal(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function sign(purpose: string, value: string) {
  const key = setting('HARBORSTEP_SESSION_SECRET');
  if (Buffer.byteLength(key) < 32) throw new AppError(503, 'Harborstep setup is incomplete.');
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

export function sessionValue(identity: Identity) {
  const value = Buffer.from(JSON.stringify({ identity, expires: Date.now() + sessionSeconds * 1000 })).toString('base64url');
  return value + '.' + sign('managed-session', value);
}

export function session(cookie: string | undefined) {
  if (!cookie) return;
  const [value, signature, extra] = cookie.split('.');
  if (!value || !signature || extra !== undefined || !equal(sign('managed-session', value), signature)) return;
  try {
    const { identity, expires } = JSON.parse(Buffer.from(value, 'base64url').toString()) as {
      identity: Identity; expires: number;
    };
    if (expires > Date.now()) return identity;
  } catch { /* Treat invalid cookies as signed out. */ }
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
  if (!endpoint) return;
  const url = URL.parse(endpoint);
  if (!url || url.protocol !== 'https:' || url.pathname !== '/cloud/auth/first-publisher' ||
      url.username || url.password || url.search || url.hash) {
    throw new AppError(503, 'Workspace setup is temporarily unavailable.');
  }
  const metadata = new URL('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity');
  metadata.searchParams.set('audience', url.href);
  const token = await fetch(metadata, {
    headers: { 'Metadata-Flavor': 'Google' }, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
  });
  if (!token.ok) throw new AppError(503, 'Workspace setup is temporarily unavailable.');
  const publisher = await integration<{ email: string }>(url, {
    method: 'POST', headers: { Authorization: 'Bearer ' + await token.text() },
  });
  return email(publisher.email);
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
