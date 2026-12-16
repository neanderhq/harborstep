import { createHash } from 'node:crypto';
import { Pool } from 'pg';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { AppError, currentRecipient, date, deferMail, digest, id, invitationHandoffUnconfirmed, mailCutoff, pendingMail, projectFor, taskFor } from './workflow.ts';
import type { Actor, Lead, Mail, Owner, Workspace } from './workflow.ts';

const integrationTimeout = 12_000;
let pool: Pool | undefined;

export function setting(name: string) {
  const value = process.env[name];
  if (!value) throw new AppError(503, 'Harborstep setup is incomplete.');
  return value;
}

export function origin() {
  const value = setting('HARBORSTEP_ORIGIN');
  const url = new URL(value);
  if (url.protocol !== 'https:' || value !== url.origin) throw new AppError(503, 'Harborstep setup is incomplete.');
  return url.origin;
}

function integrationResponse(url: string | URL, options: RequestInit) {
  return fetch(url, { ...options, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(integrationTimeout) });
}

export function integration<T>(url: string | URL, options: RequestInit = {}) {
  return integrationResponse(url, options)
    .then(async response => {
      if (!response.ok) throw new AppError(502, 'A connected service is unavailable. Try again.');
      return await response.json() as T;
    });
}

export async function sql(query: string, params: unknown[] = []) {
  const connection = setting('DATABASE_URL');
  if (!pool) {
    const database = URL.parse(connection);
    if (!database?.hostname || !['postgresql:', 'postgres:'].includes(database.protocol)) {
      throw new AppError(503, 'Harborstep requires a PostgreSQL connection.');
    }
    pool = new Pool({
      connectionString: connection, max: 5, allowExitOnIdle: true,
      connectionTimeoutMillis: integrationTimeout, statement_timeout: integrationTimeout,
    });
    // A provider disconnect on an idle client is handled when the pool replaces it.
    pool.on('error', () => {});
  }
  try {
    return await pool.query<Record<string, string>>(query, params);
  } catch {
    throw new AppError(502, 'A connected service is unavailable. Try again.');
  }
}

export async function read() {
  const result = await sql(`SELECT revision::text, data::text,
    COALESCE((SELECT json_agg(lead ORDER BY name) FROM harborstep_leads AS lead), '[]')::text AS leads
    FROM harborstep_workspace WHERE id = 1`);
  const row = result.rows[0];
  if (!row) throw new AppError(503, 'Apply the Harborstep database migration.');
  return { revision: row.revision, state: JSON.parse(row.data) as Workspace, leads: JSON.parse(row.leads) as Lead[] };
}

export async function change<T>(update: (state: Workspace, leads: Lead[]) => T) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const { state, leads, revision } = await read();
    const value = update(state, leads);
    const saved = await sql(
      'UPDATE harborstep_workspace SET data = $1::jsonb, revision = revision + 1 WHERE id = 1 AND revision = $2::bigint RETURNING id::text',
      [JSON.stringify(state), revision],
    );
    if (saved.rows.length) return value;
    await new Promise(resolve => setTimeout(resolve, 15 * (attempt + 1) + Math.random() * 25));
  }
  throw new AppError(409, 'Another update is in progress. Please retry.');
}

export function mailMessage(mail: Mail, projectName: string) {
  const url = new URL('/', origin());
  if (mail.token) url.searchParams.set('invite', mail.token);
  else {
    url.searchParams.set('project', mail.project);
    if (mail.task) url.searchParams.set('task', mail.task);
  }
  const invite = mail.kind === 'invitation';
  const heading = invite ? (mail.invitationUpdate ? `Updated onboarding invitation ${mail.invitationUpdate}` : 'Your onboarding invitation') :
    'An onboarding task needs attention';
  const caption = invite ? `You’ve been invited to ${projectName}.` : `An assigned task in ${projectName} needs your attention.`;
  const label = invite ? 'Open invitation' : 'Open task';
  const detail = invite ? `Sign in using the email address that received this invitation. The link expires after seven days. For ${projectName}, use the invitation with the highest update number. If the link is unavailable, ask this project’s lead for a new invitation.` :
    'Sign in with your Harborstep account to review the task.';
  const escape = (text: string) => text.replace(/[&<>"']/g, char => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] ?? char
  ));
  const wrapHtml = (text: string) => text.split(/(\s+)/u).map(part =>
    (part.match(/\S{1,16}/gu) ?? [part]).map(escape).join('<wbr>')).join('');
  return {
    subject: `Harborstep · ${invite ? heading : 'Task reminder'} for ${projectName.replace(/\s+/gu, ' ')}`,
    text: `Harborstep\n\n${heading}\n${caption}\n\n${label}: ${url.href}\n\n${detail}`,
    html: `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;background:#f5f5f5;color:#171717;font:16px/1.6 system-ui,sans-serif"><main style="box-sizing:border-box;max-width:560px;margin:24px auto;background:#fff;padding:24px;border:1px solid #e5e5e5;border-radius:10px"><p><strong>Harborstep</strong></p><h1 style="font-size:23px;line-height:1.3">${heading}</h1><p style="overflow-wrap:anywhere;word-break:break-word">${wrapHtml(caption)}</p><p><a style="display:inline-block;background:#171717;color:white;padding:10px 16px;border-radius:6px" href="${escape(url.href)}">${label}</a></p><p style="overflow-wrap:anywhere;word-break:break-word">${wrapHtml(detail)}</p></main></body></html>`,
  };
}

function eligibleReminder(mail: Mail, state: Workspace, leads: Lead[], now: Date) {
  const project = state.projects.find(item => item.id === mail.project);
  return project && currentRecipient(project, project.tasks.find(task => task.id === mail.task), leads, now) === mail.to &&
    !state.mail.some(item => item.kind === 'reminder' && item.project === mail.project && item.task === mail.task &&
      item.to === mail.to && item.sent?.slice(0, 10) === date(now));
}

function deliverableMail(mail: Mail, state: Workspace, leads: Lead[], now: Date) {
  return pendingMail(mail, mailCutoff(now)) && !mail.superseded &&
    (mail.kind === 'invitation'
      ? !invitationHandoffUnconfirmed(mail) &&
        state.invites.some(invite => invite.project === mail.project && invite.email === mail.to &&
          !invite.redeemed && invite.expires > now.toISOString() && mail.token && invite.digest === digest(mail.token))
      : !mail.reminderAttemptedAt && (!mail.payload || mail.mailProvider === 'ses' || !mail.reminderHandoff) &&
        eligibleReminder(mail, state, leads, now));
}

function sesPayload(mail: Mail, projectName: string) {
  const { subject, text, html } = mailMessage(mail, projectName);
  const part = (value: string) => ({ Data: value, Charset: 'UTF-8' });
  return JSON.stringify({
    FromEmailAddress: setting('NEANDER_EMAIL_FROM'),
    ConfigurationSetName: setting('AWS_SES_CONFIGURATION_SET'),
    Destination: { ToAddresses: [mail.to] },
    Content: { Simple: { Subject: part(subject), Body: { Text: part(text), Html: part(html) } } },
    EmailTags: [{ Name: 'harborstep-delivery', Value: mail.id }],
  });
}

export async function deliver(batchSize = 20, messageId?: string) {
  const { state, leads } = await read();
  const now = new Date();
  const candidates = state.mail.filter(item => (!messageId || item.id === messageId) &&
    deliverableMail(item, state, leads, now));
  const attempted = new Set<string>();
  let sent = 0;
  let failed = 0;
  for (const candidate of candidates.slice(0, batchSize)) {
    attempted.add(candidate.id);
    const client = new SESv2Client({ region: setting('AWS_REGION'), maxAttempts: 1 });
    const key = id();
    let claimed = false;
    let rejected = false;
    try {
      // Resolve runtime credentials before recording an attempt.
      await client.config.credentials();
      const payload = await change((workspace, currentLeads) => {
        const time = new Date();
        const mail = workspace.mail.find(item => item.id === candidate.id);
        if (!mail || !deliverableMail(mail, workspace, currentLeads, time)) return;
        const project = workspace.projects.find(item => item.id === mail.project);
        if (!project) return;
        // A legacy reminder without an attempt or claim can safely use a fresh SES envelope.
        if (!mail.payload || mail.mailProvider !== 'ses') mail.payload = sesPayload(mail, project.name);
        mail.mailProvider = 'ses';
        if (mail.kind === 'reminder') mail.privateReminder = true;
        return mail.payload;
      });
      if (!payload) continue;
      const lease = await change((workspace, currentLeads) => {
        const time = new Date();
        const mail = workspace.mail.find(item => item.id === candidate.id);
        if (!mail || mail.payload !== payload || !deliverableMail(mail, workspace, currentLeads, time)) return;
        const expires = time.getTime() + 60_000;
        mail.reminderHandoff = { key, expires: new Date(expires).toISOString() };
        if (mail.kind === 'reminder') mail.reminderAttemptedAt = time.toISOString();
        else mail.invitationAttemptedAt = time.toISOString();
        return expires;
      });
      if (!lease) continue;
      claimed = true;
      if (lease - Date.now() < integrationTimeout) {
        rejected = true;
        throw new AppError(409, 'Mail handoff expired.');
      }
      let providerMessageId: string | undefined;
      try {
        const accepted = await client.send(new SendEmailCommand(JSON.parse(payload)),
          { abortSignal: AbortSignal.timeout(integrationTimeout) });
        providerMessageId = accepted.MessageId;
      } catch (error) {
        const status = (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode;
        rejected = status !== undefined && [400, 401, 403, 404, 422, 429].includes(status);
        throw error;
      }
      if (!providerMessageId) throw new AppError(502, 'The mail service did not confirm acceptance.');
      const saved = await change(workspace => {
        const row = workspace.mail.find(item => item.id === candidate.id);
        if (row?.reminderHandoff?.key !== key) return false;
        row.sent = new Date().toISOString();
        row.providerMessageId = providerMessageId;
        delete row.token;
        delete row.payload;
        delete row.reminderHandoff;
        delete row.reminderAttemptedAt;
        delete row.invitationAttemptedAt;
        return true;
      });
      if (saved) sent++;
    } catch {
      failed++;
      try {
        await change(workspace => {
          const row = workspace.mail.find(item => item.id === candidate.id);
          if (!row || (row.reminderHandoff && row.reminderHandoff.key !== key)) return;
          if (claimed) {
            delete row.reminderHandoff;
            // SES has no idempotency key. Only a confirmed rejection can be sent again.
            if (rejected) {
              delete row.reminderAttemptedAt;
              delete row.invitationAttemptedAt;
            }
          }
          deferMail(workspace, candidate.id);
        });
      } catch { /* The attempt record still prevents duplicate handoffs. */ }
    } finally {
      client.destroy();
    }
  }
  const latest = await read();
  const checkedAt = new Date();
  let remaining = 0;
  let unconfirmed = 0;
  for (const mail of latest.state.mail) {
    if (messageId && mail.id !== messageId) continue;
    if (deliverableMail(mail, latest.state, latest.leads, checkedAt)) {
      if (!attempted.has(mail.id)) remaining++;
    } else if (!mail.sent && (mail.reminderAttemptedAt || mail.invitationAttemptedAt)) {
      unconfirmed++;
    }
  }
  return { sent, failed, remaining, ...(unconfirmed ? { unconfirmed } : {}) };
}

export async function invitationDelivery(messageId: string) {
  await deliver(1, messageId);
  const { state } = await read();
  const mail = state.mail.find(item => item.id === messageId);
  if (!mail || mail.superseded) return 'superseded';
  if (mail.sent) return 'accepted';
  if (invitationHandoffUnconfirmed(mail)) return 'unconfirmed';
  return mail.created < mailCutoff(new Date()) ? 'expired' : 'queued';
}

let storageToken: { value: string; expires: number } | undefined;
async function storageHeaders() {
  if (!storageToken || storageToken.expires <= Date.now()) {
    const result = await integration<{ access_token: string; expires_in: number }>(
      'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
      { headers: { 'Metadata-Flavor': 'Google' } },
    );
    storageToken = { value: result.access_token, expires: Date.now() + Math.max(0, result.expires_in - 60) * 1000 };
  }
  return { Authorization: `Bearer ${storageToken.value}` };
}

async function uploadObject(key: string, bytes: Uint8Array<ArrayBuffer>, contentHash: string) {
  const bucket = encodeURIComponent(setting('NEANDER_STORAGE_BUCKET'));
  const url = new URL(`https://storage.googleapis.com/upload/storage/v1/b/${bucket}/o`);
  url.search = new URLSearchParams({ uploadType: 'media', name: key, ifGenerationMatch: '0' }).toString();
  const response = await fetch(url, {
    method: 'POST', headers: { ...await storageHeaders(), 'Content-Type': 'application/octet-stream' }, body: bytes,
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12_000),
  });
  if (response.status === 412) {
    const saved = await new Response(await readObject(key)).arrayBuffer();
    if (hashBytes(new Uint8Array(saved)) !== contentHash) throw new AppError(409, 'This upload already saved with different content. Choose the file again.');
  } else if (!response.ok) {
    throw new AppError(502, 'Evidence storage is temporarily unavailable.');
  }
}

const hashBytes = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export const objectKey = (project: string, task: string, file: string) => `harborstep/${project}/${task}/${file}`;

export async function saveEvidence(
  projectId: string, taskId: string, actorFor: (leads: Lead[]) => Actor,
  name: string, bytes: Uint8Array<ArrayBuffer>, visibility: Owner, requestKey?: string,
) {
  const contentHash = hashBytes(bytes);
  const fingerprint = digest(JSON.stringify([name, visibility, contentHash]));
  const { state, leads } = await read();
  const actor = actorFor(leads);
  const fileId = requestKey ? digest(JSON.stringify([actor.email, actor.subject, requestKey])) : id();
  function target(workspace: Workspace, roster: Lead[]) {
    const current = actorFor(roster);
    const task = taskFor(projectFor(workspace, current, projectId), current, taskId);
    if (visibility === 'lead' && !current.lead) throw new AppError(404, 'This item is unavailable.');
    if (visibility === 'customer' && task.owner !== 'customer') {
      throw new AppError(400, 'Internal tasks can only hold internal evidence.');
    }
    const existing = task.files.find(file => file.id === fileId);
    if (existing && existing.fingerprint !== fingerprint) {
      throw new AppError(409, 'This upload already saved with different details. Choose the file again.');
    }
    if (!existing && task.files.length >= 30) throw new AppError(409, 'This task has reached its evidence limit.');
    return { task, existing };
  }
  if (target(state, leads).existing) return fileId;
  await uploadObject(objectKey(projectId, taskId, fileId), bytes, contentHash);
  await change((workspace, roster) => {
    const { task, existing } = target(workspace, roster);
    if (!existing) task.files.push({ id: fileId, name, size: bytes.length, visibility, fingerprint });
  });
  return fileId;
}

export async function readObject(key: string) {
  const bucket = encodeURIComponent(setting('NEANDER_STORAGE_BUCKET'));
  const response = await fetch(`https://storage.googleapis.com/storage/v1/b/${bucket}/o/${encodeURIComponent(key)}?alt=media`,
    { headers: await storageHeaders(), cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12_000) });
  if (!response.ok || !response.body) throw new AppError(502, 'Evidence storage is temporarily unavailable.');
  return response.body;
}
