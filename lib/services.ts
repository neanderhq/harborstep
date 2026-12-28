import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { Pool } from 'pg';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import type { Storage } from '@google-cloud/storage';
import { AppError, currentRecipient, date, deferMail, digest, id, invitationSendFenced, invitationStatus, mailCutoff, pendingMail, projectFor, sharedEvidenceLimit, taskEvidenceLimit, taskFor } from './workflow.ts';
import type { Actor, Evidence, Lead, Mail, Owner, Workspace } from './workflow.ts';

const integrationTimeout = 12_000;
// Use the same CommonJS SDK instance that the platform's preloader resolves.
const require = createRequire(import.meta.url);
const { Storage: StorageClient } = require('@google-cloud/storage') as typeof import('@google-cloud/storage');
let pool: Pool | undefined;
let storage: Storage | undefined;

export function setting(name: string) {
  const value = process.env[name];
  if (!value) throw new AppError(503, 'Neander Customer Onboarding setup is incomplete.');
  return value;
}

export function origin() {
  const value = setting('HARBORSTEP_ORIGIN');
  const url = new URL(value);
  if (url.protocol !== 'https:' || value !== url.origin) throw new AppError(503, 'Neander Customer Onboarding setup is incomplete.');
  return url.origin;
}

export async function sql(query: string, params: unknown[] = []) {
  const connection = setting('DATABASE_URL');
  if (!pool) {
    const database = URL.parse(connection);
    if (!database?.hostname || !['postgresql:', 'postgres:'].includes(database.protocol)) {
      throw new AppError(503, 'Neander Customer Onboarding requires a PostgreSQL connection.');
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
  if (!row) throw new AppError(503, 'Apply the Neander Customer Onboarding database migration.');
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
    'Sign in with your Neander Customer Onboarding account to review the task.';
  const escape = (text: string) => text.replace(/[&<>"']/g, char => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] ?? char
  ));
  const wrapHtml = (text: string) => text.split(/(\s+)/u).map(part =>
    (part.match(/\S{1,16}/gu) ?? [part]).map(escape).join('<wbr>')).join('');
  return {
    subject: `Neander Customer Onboarding · ${invite ? heading : 'Task reminder'} for ${projectName.replace(/\s+/gu, ' ')}`,
    text: `Neander Customer Onboarding\n\n${heading}\n${caption}\n\n${label}: ${url.href}\n\n${detail}`,
    html: `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;background:#f5f5f5;color:#171717;font:16px/1.6 system-ui,sans-serif"><main style="box-sizing:border-box;max-width:560px;margin:24px auto;background:#fff;padding:24px;border:1px solid #e5e5e5;border-radius:10px"><p><strong>Neander Customer Onboarding</strong></p><h1 style="font-size:23px;line-height:1.3">${heading}</h1><p style="overflow-wrap:anywhere;word-break:break-word">${wrapHtml(caption)}</p><p><a style="display:inline-block;background:#171717;color:white;padding:10px 16px;border-radius:6px" href="${escape(url.href)}">${label}</a></p><p style="overflow-wrap:anywhere;word-break:break-word">${wrapHtml(detail)}</p></main></body></html>`,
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
      ? !invitationSendFenced(mail) &&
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
    } else if (mail.kind === 'invitation' ? invitationStatus(mail, checkedAt) === 'unconfirmed' :
      !mail.sent && mail.reminderAttemptedAt) {
      unconfirmed++;
    }
  }
  return { sent, failed, remaining, ...(unconfirmed ? { unconfirmed } : {}) };
}

export async function invitationDelivery(messageId: string) {
  await deliver(1, messageId);
  const { state } = await read();
  const mail = state.mail.find(item => item.id === messageId);
  return invitationStatus(mail, new Date());
}

function evidenceBucket() {
  const bucket = setting('NEANDER_STORAGE_BUCKET');
  storage ??= new StorageClient({ timeout: integrationTimeout, retryOptions: { autoRetry: false } });
  return storage.bucket(bucket);
}

const storageCode = (error: unknown) => (error as { code?: number } | null)?.code;

async function uploadObject(key: string, bytes: Uint8Array<ArrayBuffer>, contentHash: string) {
  const file = evidenceBucket().file(key);
  try {
    await file.save(Buffer.from(bytes), {
      resumable: false, contentType: 'application/octet-stream', preconditionOpts: { ifGenerationMatch: 0 },
    });
  } catch (error) {
    if (storageCode(error) !== 412) {
      throw new AppError(502, 'Evidence storage is temporarily unavailable.');
    }
    const saved = await readObject(key);
    if (hashBytes(saved) !== contentHash) throw new AppError(409, 'This upload already saved with different content. Choose the file again.');
  }
}

const hashBytes = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const evidencePrefix = 'harborstep-evidence/';
const reservedKey = (objectId: string) => evidencePrefix + objectId;
const reservationDuration = 15 * 60_000;
const uploadWindow = 2 * integrationTimeout;

const legacyEvidenceKey = (project: string, task: string, file: string) => `harborstep/${project}/${task}/${file}`;

export const objectKey = (project: string, task: string, file: Evidence) =>
  file.objectId ? reservedKey(file.objectId) : legacyEvidenceKey(project, task, file.id);

export async function saveEvidence(
  projectId: string, taskId: string, actorFor: (leads: Lead[]) => Actor,
  name: string, bytes: Uint8Array<ArrayBuffer>, visibility: Owner, requestKey?: string,
) {
  const contentHash = hashBytes(bytes);
  const fingerprint = digest(JSON.stringify([name, visibility, contentHash]));
  const unkeyedId = id();
  const objectId = id();
  const expired = () => new AppError(409, 'This upload reservation expired. Retry the upload shortly.');
  function target(workspace: Workspace, roster: Lead[]) {
    const current = actorFor(roster);
    const task = taskFor(projectFor(workspace, current, projectId), current, taskId);
    const fileId = requestKey ? digest(JSON.stringify([current.email, current.subject, requestKey])) : unkeyedId;
    if (visibility === 'lead' && !current.lead) throw new AppError(404, 'This item is unavailable.');
    if (visibility === 'customer' && task.owner !== 'customer') {
      throw new AppError(400, 'Internal tasks can only hold internal evidence.');
    }
    const existing = task.files.find(file => file.id === fileId) ??
      task.removedEvidenceReceipts?.find(receipt => receipt.id === fileId);
    const reservations = workspace.evidenceReservations?.filter(row => row.project === projectId && row.task === taskId) ?? [];
    const pending = reservations.find(row => row.fileId === fileId);
    if ((existing && existing.fingerprint !== fingerprint) || (pending && pending.fingerprint !== fingerprint)) {
      throw new AppError(409, 'This upload already saved with different details. Choose the file again.');
    }
    return { task, fileId, existing, pending, reservations };
  }

  const { state, leads } = await read();
  const completed = target(state, leads).existing;
  if (completed) return completed.id;
  const reservation = await change((workspace, roster) => {
    const { task, fileId, existing, pending, reservations } = target(workspace, roster);
    if (existing) return { fileId };
    const now = Date.now();
    if (pending) {
      if (pending.reclaiming || pending.expiresAt - now < uploadWindow) throw expired();
      return { fileId, pending };
    }
    if (task.files.length + reservations.length >= taskEvidenceLimit) {
      throw new AppError(409, 'This task has reached its evidence limit.');
    }
    if (visibility === 'customer') {
      const shared = task.files.filter(file => file.visibility === 'customer').length;
      // Reservations from before the split may belong to contacts. Count them as shared until they settle.
      const sharedPending = reservations.filter(row => row.visibility !== 'lead').length;
      if (shared + sharedPending >= sharedEvidenceLimit) throw new AppError(409, 'This task has reached its shared evidence limit.');
    }
    const storageId = workspace.evidenceStorageId ??= id();
    const created = {
      project: projectId, task: taskId, fileId, objectId: storageId + '/' + objectId, fingerprint,
      expiresAt: now + reservationDuration, visibility,
    };
    (workspace.evidenceReservations ??= []).push(created);
    return { fileId, pending: created };
  });
  const { fileId, pending } = reservation;
  if (!pending) return fileId;
  if (pending.expiresAt - Date.now() < uploadWindow) throw expired();
  await uploadObject(reservedKey(pending.objectId), bytes, contentHash);
  await change((workspace, roster) => {
    const latest = target(workspace, roster);
    if (latest.existing?.objectId === pending.objectId) return;
    if (latest.pending?.objectId !== pending.objectId || latest.pending.reclaiming || latest.pending.expiresAt <= Date.now()) {
      throw expired();
    }
    latest.task.files.push({ id: fileId, name, size: bytes.length, visibility, fingerprint, objectId: pending.objectId });
    workspace.evidenceReservations = workspace.evidenceReservations?.filter(row => row.objectId !== pending.objectId);
  });
  return fileId;
}

async function deleteEvidenceGeneration(key: string, generation: string | number | undefined) {
  if (!generation || !/^\d+$/.test(String(generation))) throw new Error('Evidence object generation is unavailable.');
  await evidenceBucket().file(key, { preconditionOpts: { ifGenerationMatch: generation } }).delete({ ignoreNotFound: true });
}

async function reclaimExpiredEvidence(state: Workspace) {
  const now = Date.now();
  if (!state.evidenceReservations?.some(row => row.expiresAt <= now)) return;
  const claimed = await change(workspace => {
    const expired = workspace.evidenceReservations?.filter(row => row.expiresAt <= now).slice(0, 8) ?? [];
    // Fencing and finalization use the same workspace revision.
    for (const row of expired) row.reclaiming = true;
    return expired;
  });
  const results = await Promise.allSettled(claimed.map(async row => {
    const key = reservedKey(row.objectId);
    try {
      const [metadata] = await evidenceBucket().file(key).getMetadata();
      await deleteEvidenceGeneration(key, metadata.generation);
    } catch (error) {
      if (storageCode(error) !== 404) throw error;
    }
    return row.objectId;
  }));
  const attempted = new Set(claimed.map(row => row.objectId));
  const removed = new Set(results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []));
  if (attempted.size) await change(workspace => {
    const rows = workspace.evidenceReservations ?? [];
    // Let later reservations progress even if a single generation cannot be deleted yet.
    workspace.evidenceReservations = [
      ...rows.filter(row => !attempted.has(row.objectId)),
      ...rows.filter(row => attempted.has(row.objectId) && !removed.has(row.objectId)),
    ];
  });
  if (results.some(result => result.status === 'rejected')) throw new Error('Evidence cleanup needs another attempt.');
}

async function reclaimLateEvidence(state: Workspace) {
  if (!state.evidenceStorageId) return;
  const bucket = evidenceBucket();
  const prefix = reservedKey(state.evidenceStorageId + '/');
  const pageToken = state.evidenceSweepPage;
  const [files, next] = await bucket.getFiles({ prefix, maxResults: 32, autoPaginate: false, pageToken });
  // Read after listing. Object IDs are reserved before creation and never reused.
  const { state: latest } = await read();
  if (latest.evidenceStorageId !== state.evidenceStorageId) return;
  const retained = new Set(latest.evidenceReservations?.map(row => row.objectId));
  for (const project of latest.projects) for (const task of project.tasks) {
    for (const file of task.files) if (file.objectId) retained.add(file.objectId);
  }
  const orphans = files.filter(file => {
    return file.name.startsWith(prefix) && /^[0-9a-f-]{36}$/.test(file.name.slice(prefix.length)) &&
      !retained.has(file.name.slice(evidencePrefix.length));
  });
  const results = await Promise.allSettled(orphans.map(file => deleteEvidenceGeneration(file.name, file.metadata.generation)));
  if (next?.pageToken !== pageToken) await change(workspace => {
    if (workspace.evidenceStorageId === state.evidenceStorageId && workspace.evidenceSweepPage === pageToken) {
      workspace.evidenceSweepPage = next?.pageToken;
    }
  });
  if (results.some(result => result.status === 'rejected')) throw new Error('Evidence cleanup needs another attempt.');
}

async function reclaimRemovedLegacyEvidence(state: Workspace) {
  if (!state.legacyEvidenceRemovals?.length) return;
  // Failed keys go to the back so they cannot stall cleanup of later removals.
  const keyFor = ({ project, task, file }: NonNullable<Workspace['legacyEvidenceRemovals']>[number]) =>
    legacyEvidenceKey(project, task, file);
  const keys = state.legacyEvidenceRemovals.slice(0, 8).map(keyFor);
  const results = await Promise.allSettled(keys.map(async key => {
    try {
      const [metadata] = await evidenceBucket().file(key).getMetadata();
      await deleteEvidenceGeneration(key, metadata.generation);
    } catch (error) {
      if (storageCode(error) !== 404) throw error;
    }
    return key;
  }));
  const attempted = new Set(keys);
  const removed = new Set(results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []));
  await change(workspace => {
    const rows = workspace.legacyEvidenceRemovals ?? [];
    workspace.legacyEvidenceRemovals = [
      ...rows.filter(row => !attempted.has(keyFor(row))),
      ...rows.filter(row => attempted.has(keyFor(row)) && !removed.has(keyFor(row))),
    ];
  });
  if (results.some(result => result.status === 'rejected')) throw new Error('Evidence cleanup needs another attempt.');
}

export async function reclaimEvidence() {
  try {
    const { state } = await read();
    // Inventory catches a provider write that arrives after its reservation was reclaimed.
    const results = await Promise.allSettled([
      reclaimExpiredEvidence(state), reclaimLateEvidence(state), reclaimRemovedLegacyEvidence(state),
    ]);
    if (results.every(result => result.status === 'fulfilled')) return;
  } catch { /* Cleanup can retry on the next scheduled invocation. */ }
  console.warn('Harborstep evidence cleanup needs another attempt.');
}

export async function readObject(key: string) {
  const file = evidenceBucket().file(key);
  try {
    const [bytes] = await file.download();
    return new Uint8Array(bytes);
  } catch {
    throw new AppError(502, 'Evidence storage is temporarily unavailable.');
  }
}
