import { createHash, randomBytes, randomUUID } from 'node:crypto';

export type Owner = 'lead' | 'customer';
export type Actor = { email: string; name: string; subject: string; lead: boolean };
export type Lead = { email: string; name: string; subject?: string };
export type PlanTask = { id: string; title: string; milestone: string; owner: Owner; days: number; dependencies: string[] };
export type Plan = { id: string; name: string; tasks: PlanTask[]; version?: number };
type CreationRequest = { key: string; details: string };
type StoredPlan = Plan & { creationRequest?: CreationRequest };
export type Evidence = { id: string; name: string; size: number; visibility: Owner; fingerprint?: string; objectId?: string };
type EvidenceReservation = {
  project: string; task: string; fileId: string; objectId: string; fingerprint: string;
  expiresAt: number; reclaiming?: true; visibility?: Owner;
};
export type Task = Omit<PlanTask, 'days'> & {
  due: string; assignee: string; completedAt?: string; version?: number;
  comments: { id: string; author: string; text: string; at: string; visibility: Owner; creationRequest?: CreationRequest }[];
  files: Evidence[];
  removedCommentReceipts?: { creationRequest: CreationRequest }[];
  removedEvidenceReceipts?: { id: string; fingerprint: string; objectId?: string }[];
};
export type Project = {
  id: string; name: string; customer: string; plan: string; lead: string; liveAt?: string;
  contacts: Record<string, string>; contactNames?: Record<string, string>;
  tasks: Task[]; launchRequest?: { key: string; details: string };
};
type Invite = { digest: string; project: string; email: string; expires: string; redeemed?: boolean; update?: number };
type InviteRequest = { key: string; details: string; project: string; message: string; expires: string };
export type Mail = {
  id: string; kind: 'invitation' | 'reminder'; to: string; project: string; created: string;
  task?: string; token?: string; sent?: string; payload?: string; privateReminder?: true;
  invitationUpdate?: number; superseded?: true;
  reminderHandoff?: { key: string; expires: string };
  reminderAttemptedAt?: string;
  invitationAttemptedAt?: string;
  mailProvider?: 'ses';
  providerMessageId?: string;
  reminderResolution?: { outcome: 'accepted' | 'not-accepted'; evidence: string; resolvedAt: string };
};
export type Workspace = {
  plans: StoredPlan[]; projects: Project[]; invites: Invite[]; mail: Mail[];
  inviteRequests?: InviteRequest[]; templateSeeded?: true;
  evidenceReservations?: EvidenceReservation[];
  legacyEvidenceRemovals?: { project: string; task: string; file: string }[];
  evidenceStorageId?: string;
  evidenceSweepPage?: string;
  reminderSchedule?: { fingerprint: string; arn: string; lastRun?: string; invocation?: string };
};

export function deferMail(state: Workspace, id: string) {
  const index = state.mail.findIndex(item => item.id === id && !item.sent);
  if (index >= 0) state.mail.push(...state.mail.splice(index, 1));
}

export class AppError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const day = 86_400_000;
export const id = () => randomUUID();
export const date = (now: Date) => now.toISOString().slice(0, 10);
const addDays = (now: Date, days: number) => new Date(now.getTime() + day * days);
// Bound retries of confirmed rejections and retention of active invitation payloads.
export const mailCutoff = (now: Date) => new Date(now.getTime() - 23 * 3_600_000).toISOString();
export const pendingMail = (mail: Mail, cutoff: string) =>
  !mail.sent && !mail.reminderResolution && (mail.reminderAttemptedAt ?? mail.created) >= cutoff;
const missing = () => new AppError(404, 'This item is unavailable.');
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AppError(400, 'Enter valid details.');
  return value as Record<string, unknown>;
}

export function field(value: unknown, label: string, max = 120) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new AppError(400, `Enter ${label} (up to ${max} characters).`);
  }
  return value.trim();
}

export function email(value: unknown) {
  const address = field(value, 'a valid email address', 254).toLowerCase();
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(address)) {
    throw new AppError(400, 'Enter a valid email address.');
  }
  return address;
}

function owner(value: unknown): Owner {
  if (value === 'lead' || value === 'customer') return value;
  throw new AppError(400, 'Choose an ownership type.');
}

function dependencies(value: unknown) {
  if (!Array.isArray(value) || value.length > 60) throw new AppError(400, 'Choose valid dependencies.');
  return [...new Set(value.map(item => field(item, 'a dependency')))];
}

function checkGraph(tasks: { id: string; dependencies: string[] }[]) {
  const all = new Map(tasks.map(task => [task.id, task]));
  const checked = new Set<string>();
  const visiting = new Set<string>();
  function visit(key: string) {
    if (checked.has(key)) return;
    const task = all.get(key);
    if (!task || visiting.has(key)) throw new AppError(400, 'Dependencies must refer to existing tasks and cannot form a cycle.');
    visiting.add(key);
    task.dependencies.forEach(visit);
    visiting.delete(key);
    checked.add(key);
  }
  if (all.size !== tasks.length) throw new AppError(400, 'Task identifiers must be unique.');
  tasks.forEach(task => visit(task.id));
}

export function projectFor(state: Workspace, actor: Actor, key: string) {
  const project = state.projects.find(item => item.id === key);
  if (!project || (!actor.lead && project.contacts[actor.email] !== actor.subject)) throw missing();
  return project;
}

export function taskFor(project: Project, actor: Actor, key: string) {
  const task = project.tasks.find(item => item.id === key);
  if (!task || (!actor.lead && (task.owner !== 'customer' || task.assignee !== actor.email))) throw missing();
  return task;
}

export function evidenceFor(state: Workspace, actor: Actor, projectId: string, taskId: string, fileId: string) {
  const task = taskFor(projectFor(state, actor, projectId), actor, taskId);
  const file = task.files.find(item => item.id === fileId && (actor.lead || item.visibility === 'customer'));
  if (!file) throw missing();
  return file;
}

export const taskCommentLimit = 100;
export const sharedCommentLimit = 90;
export const taskEvidenceLimit = 30;
export const sharedEvidenceLimit = 25;
export const commentPageSize = 20;

const evidenceRemovalKey = (file: Evidence) => digest(file.objectId ?? file.id);

export function commentPage(task: Task, actor: Actor, before?: string) {
  const visible = (comment: Task['comments'][number]) => actor.lead || comment.visibility === 'customer';
  const end = before === undefined
    ? task.comments.length
    : task.comments.findIndex(comment => comment.id === before && visible(comment));
  if (end < 0) throw missing();
  const comments = [];
  let olderCommentsBefore: string | null = null;
  for (let index = end - 1; index >= 0; index--) {
    const comment = task.comments[index];
    if (!visible(comment)) continue;
    if (comments.length === commentPageSize) {
      olderCommentsBefore = comments[comments.length - 1].id;
      break;
    }
    const { id, author, text, at, visibility } = comment;
    comments.push({ id, author, text, at, visibility });
  }
  return { comments: comments.reverse(), olderCommentsBefore };
}

export function blocked(project: Project, task: Task) {
  return task.dependencies.some(key => !project.tasks.find(item => item.id === key)?.completedAt);
}

export function snapshot(state: Workspace, actor: Actor, leads: Lead[], now = new Date()) {
  const projects = state.projects.filter(project => actor.lead || project.contacts[actor.email] === actor.subject);
  return {
    actor: { email: actor.email, name: actor.name, lead: actor.lead },
    today: date(now),
    leads: actor.lead ? leads.map(({ email, name }) => ({ email, name })) : [],
    plans: actor.lead ? state.plans.map(({ id, name, tasks, version }) => ({ id, name, tasks, version: version ?? 0 })) : [],
    projects: projects.map(project => ({
      id: project.id, name: project.name, customer: project.customer,
      plan: actor.lead ? project.plan : '', lead: actor.lead ? project.lead : '', liveAt: project.liveAt,
      contacts: actor.lead ? [...new Set([
        ...Object.keys(project.contacts),
        ...state.invites.filter(item => item.project === project.id && !item.redeemed && item.expires > now.toISOString())
          .map(item => item.email),
      ])] : [],
      contactNames: actor.lead ? (project.contactNames ?? {}) : {},
      failedInvitations: actor.lead ? state.mail.filter(mail =>
        mail.kind === 'invitation' && mail.project === project.id &&
        ['unconfirmed', 'expired'].includes(invitationStatus(mail, now)) &&
        !Object.hasOwn(project.contacts, mail.to),
      ).map(mail => mail.to) : [],
      tasks: project.tasks.filter(task => actor.lead || (task.owner === 'customer' && task.assignee === actor.email))
        .map(task => ({
          id: task.id, title: task.title, milestone: task.milestone, owner: task.owner,
          due: task.due, assignee: task.assignee, completedAt: task.completedAt,
          version: actor.lead ? task.version ?? 0 : undefined,
          blocked: blocked(project, task), dependencies: actor.lead ? task.dependencies : [],
          canRemoveComment: actor.lead && task.comments.length >= taskCommentLimit,
          files: task.files.filter(file => actor.lead || file.visibility === 'customer')
            .map(file => ({
              id: file.id, name: file.name, size: file.size, visibility: file.visibility,
              removalKey: actor.lead && task.files.length >= taskEvidenceLimit ? evidenceRemovalKey(file) : undefined,
            })),
          ...commentPage(task, actor),
        })),
    })),
  };
}

function nextVersion(item: { version?: number }, expected: unknown) {
  const version = item.version ?? 0;
  if (expected !== version) throw new AppError(409, 'This record changed. Close the editor and reopen it to see the latest values before saving.');
  return version + 1;
}

function creationRequest(actor: Actor, value: unknown, details: unknown): CreationRequest | undefined {
  if (value === undefined) return;
  const key = field(value, 'a submission key', 64);
  return { key: digest(JSON.stringify([actor.subject, actor.email, key])), details: digest(JSON.stringify(details)) };
}

function replayCreation<T extends { creationRequest?: CreationRequest }>(items: T[], request?: CreationRequest) {
  if (!request) return;
  const existing = items.find(item => item.creationRequest?.key === request.key);
  if (existing && existing.creationRequest?.details !== request.details) {
    throw new AppError(409, 'This submission already saved with different details. Reopen the form to start a new submission.');
  }
  return existing;
}

function savePlan(state: Workspace, actor: Actor, input: Record<string, unknown>) {
  const existing = input.id ? state.plans.find(item => item.id === input.id) : undefined;
  if (input.id && !existing) throw missing();
  const name = field(input.name, 'a plan name');
  if (!Array.isArray(input.tasks) || !input.tasks.length || input.tasks.length > 60) {
    throw new AppError(400, 'Add between 1 and 60 tasks.');
  }
  const tasks = input.tasks.map(item => {
    const row = record(item);
    if (typeof row.days !== 'number' || !Number.isInteger(row.days) || row.days < 0 || row.days > 730) {
      throw new AppError(400, 'Enter a deadline offset from 0 to 730 days.');
    }
    return {
      id: field(row.id, 'a task identifier'), title: field(row.title, 'a task title'),
      milestone: field(row.milestone, 'a milestone'), owner: owner(row.owner),
      days: row.days, dependencies: dependencies(row.dependencies),
    };
  });
  checkGraph(tasks);
  if (existing) Object.assign(existing, { name, tasks, version: nextVersion(existing, input.version) });
  else {
    const request = creationRequest(actor, input.creationKey, [name, tasks]);
    if (!replayCreation(state.plans, request)) state.plans.push({ id: id(), name, tasks, creationRequest: request });
  }
}

function launch(state: Workspace, actor: Actor, input: Record<string, unknown>, now: Date) {
  const name = field(input.name, 'a project name');
  const customer = field(input.customer, 'a customer name');
  const planId = field(input.plan, 'a plan');
  const key = input.launchKey === undefined ? undefined : field(input.launchKey, 'a launch key', 64);
  const launchRequest = key ? {
    key: digest(JSON.stringify([actor.subject, actor.email, key])),
    details: digest(JSON.stringify([name, customer, planId])),
  } : undefined;
  const existing = launchRequest && state.projects.find(project => project.launchRequest?.key === launchRequest.key);
  if (existing && launchRequest) {
    if (existing.launchRequest?.details !== launchRequest.details) {
      throw new AppError(409, 'This launch already saved with different details. Cancel and reopen the launch form to start a separate project.');
    }
    return existing;
  }
  const plan = state.plans.find(item => item.id === planId);
  if (!plan) throw missing();
  const keys = new Map(plan.tasks.map(task => [task.id, id()]));
  const project: Project = {
    id: id(), name, customer, launchRequest,
    plan: plan.name, lead: actor.email, contacts: {},
    tasks: plan.tasks.map(({ days, ...task }) => ({
      ...task, id: keys.get(task.id)!, dependencies: task.dependencies.map(key => keys.get(key)!),
      due: date(addDays(now, days)), assignee: task.owner === 'lead' ? actor.email : '',
      files: [], comments: [],
    })),
  };
  state.projects.push(project);
  return project;
}

function invite(state: Workspace, actor: Actor, project: Project, input: Record<string, unknown>, now: Date) {
  const to = email(input.email);
  const requestKey = input.inviteKey === undefined ? undefined : field(input.inviteKey, 'an invitation key', 64);
  const key = requestKey && digest(JSON.stringify([actor.email, actor.subject, requestKey]));
  const details = digest(JSON.stringify([project.id, to, input.replaceUnavailable === true]));
  const timestamp = now.toISOString();
  const requests = (state.inviteRequests ?? []).filter(item => item.expires > timestamp);
  const existing = key && requests.find(item => item.key === key && item.project === project.id);
  if (existing) {
    if (existing.details !== details) throw new AppError(409, 'This invitation already saved with different details. Reopen the form to send a different invitation.');
    return existing.message;
  }
  if (project.contacts[to]) throw new AppError(409, 'This contact already has project access.');
  const transferable = project.tasks.filter(task => {
    if (task.owner !== 'customer' || task.completedAt || task.assignee === to) return false;
    return !task.assignee || (input.replaceUnavailable === true &&
      !Object.hasOwn(project.contacts, task.assignee) && !state.invites.some(item =>
        item.project === project.id && item.email === task.assignee && !item.redeemed && item.expires > timestamp));
  });
  for (const task of transferable) checkReminderHandoff(state, project.id, task.id, now);
  const token = randomBytes(32).toString('base64url');
  const previous = state.invites.find(item => item.project === project.id && item.email === to);
  const latestUpdate = state.mail.reduce((latest, item) =>
    item.kind === 'invitation' && item.project === project.id && item.to === to ?
      Math.max(latest, item.invitationUpdate ?? 0) : latest, previous ? previous.update ?? 0 : -1);
  const update = latestUpdate >= 0 ? latestUpdate + 1 : undefined;
  // Keep the latest record per recipient after expiry so replacement numbers stay monotonic.
  state.invites = state.invites.filter(item => item.project !== project.id || item.email !== to);
  state.mail = state.mail.filter(item => {
    if (item.kind !== 'invitation' || item.project !== project.id || item.to !== to) return true;
    if (!item.sent) return false;
    item.superseded = true;
    return true;
  });
  const expires = addDays(now, 7).toISOString();
  state.invites.push({ digest: digest(token), project: project.id, email: to, expires, update });
  const messageId = id();
  if (key) state.inviteRequests = [...requests, { key, details, project: project.id, message: messageId, expires }];
  state.mail.push({ id: messageId, kind: 'invitation', to, project: project.id, created: timestamp, token,
    invitationUpdate: update });
  for (const task of transferable) {
    task.assignee = to;
    task.version = (task.version ?? 0) + 1;
  }
  return messageId;
}

export function redeem(state: Workspace, actor: Actor, token: string, now = new Date()) {
  const invitation = state.invites.find(item => item.digest === digest(token));
  if (!invitation || invitation.expires <= now.toISOString()) {
    throw new AppError(410, 'This invitation is unavailable. Ask your project lead for a new link.');
  }
  if (invitation.email !== actor.email) {
    throw new AppError(403, 'To accept this invitation, switch accounts and sign in with the email that received it.');
  }
  const project = state.projects.find(item => item.id === invitation.project);
  if (!project) throw missing();
  if (project.contacts[actor.email] === actor.subject) return project.id;
  if (invitation.redeemed || project.contacts[actor.email]) throw missing();
  invitation.redeemed = true;
  project.contacts[actor.email] = actor.subject;
  (project.contactNames ??= {})[actor.email] = actor.name || actor.email;
  return project.id;
}

export function invitationSendFenced(mail: Mail) {
  return Boolean(mail.invitationAttemptedAt || mail.reminderHandoff || (mail.payload && mail.mailProvider !== 'ses'));
}

function activeMailHandoff(mail: Mail, now: Date) {
  return Boolean(mail.reminderHandoff && mail.reminderHandoff.expires > now.toISOString());
}

export function invitationStatus(mail: Mail | undefined, now: Date) {
  if (!mail || mail.superseded) return 'superseded';
  if (mail.sent) return 'accepted';
  if (activeMailHandoff(mail, now)) return 'queued';
  if (invitationSendFenced(mail)) return 'unconfirmed';
  return mail.created < mailCutoff(now) ? 'expired' : 'queued';
}

export function unconfirmedReminders(state: Workspace, now = new Date()) {
  return state.mail.flatMap(row => row.kind === 'reminder' && !row.sent && row.reminderAttemptedAt ? [{
    id: row.id, project: row.project, task: row.task, recipient: row.to,
    provider: row.mailProvider ?? 'historical',
    providerReference: row.mailProvider === 'ses' ? row.id : 'harborstep-' + row.id,
    firstAttemptAt: row.reminderAttemptedAt,
    reconcilable: !activeMailHandoff(row, now),
  }] : []);
}

function checkReminderHandoff(state: Workspace, project: string, task: string, now: Date) {
  const unresolved = state.mail.filter(item =>
    item.kind === 'reminder' && !item.sent && item.project === project && item.task === task);
  if (unresolved.some(item => activeMailHandoff(item, now))) {
    throw new AppError(409, 'A reminder is being sent. Retry the reassignment after the handoff finishes.');
  }
  if (unresolved.some(item => item.reminderAttemptedAt)) {
    throw new AppError(409, 'Reminder delivery is unconfirmed. Ask a Neander Customer Onboarding operator to reconcile it before reassigning.');
  }
}

export function reconcileReminder(
  state: Workspace, mailId: string, outcome: 'accepted' | 'not-accepted',
  evidence: string, acceptedAt?: string, now = new Date(),
) {
  if (!/^[\w.-]{1,100}$/.test(evidence) || !['accepted', 'not-accepted'].includes(outcome) ||
    (outcome === 'not-accepted' && acceptedAt !== undefined)) {
    throw new AppError(400, 'Provide a confirmed outcome and a safe provider evidence reference.');
  }
  const row = state.mail.find(item => item.id === mailId && item.kind === 'reminder');
  if (!row) throw missing();
  if (row.reminderResolution?.outcome === outcome && row.reminderResolution.evidence === evidence && row.sent === acceptedAt) return;
  const attempted = row.reminderAttemptedAt;
  if (row.sent || row.reminderResolution || !attempted || activeMailHandoff(row, now)) {
    throw new AppError(409, 'This reminder is unavailable for reconciliation.');
  }
  if (outcome === 'accepted') {
    const timestamp = new Date(acceptedAt ?? '');
    if (!Number.isFinite(timestamp.valueOf()) || acceptedAt !== timestamp.toISOString() ||
      acceptedAt < attempted || timestamp > now) throw new AppError(400, 'Provide the confirmed UTC acceptance time.');
    row.sent = acceptedAt;
  }
  row.reminderResolution = { outcome, evidence, resolvedAt: now.toISOString() };
  delete row.payload;
  delete row.reminderHandoff;
  delete row.reminderAttemptedAt;
}

function editTask(state: Workspace, project: Project, task: Task, input: Record<string, unknown>, leads: Lead[], now: Date) {
  if (task.completedAt) throw new AppError(409, 'Reopen the task before editing it.');
  const version = nextVersion(task, input.version);
  const due = field(input.due, 'a deadline');
  const parsed = new Date(due + 'T00:00:00.000Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(parsed.valueOf()) || date(parsed) !== due) {
    throw new AppError(400, 'Enter a valid deadline.');
  }
  const type = owner(input.owner);
  const assignee = type === 'customer' && !input.assignee ? '' : email(input.assignee);
  if (type !== task.owner || assignee !== task.assignee) checkReminderHandoff(state, project.id, task.id, now);
  const invited = assignee && state.invites.some(item =>
    item.project === project.id && item.email === assignee && !item.redeemed && item.expires > now.toISOString());
  if ((type === 'lead' && !leads.some(lead => lead.email === assignee)) ||
      (type === 'customer' && assignee && !project.contacts[assignee] && !invited)) {
    throw new AppError(400, 'Choose a lead or an invited contact from this project.');
  }
  const updated = {
    ...task, title: field(input.title, 'a task title'), milestone: field(input.milestone, 'a milestone'),
    due, owner: type, assignee, dependencies: dependencies(input.dependencies), version,
  };
  checkGraph(project.tasks.map(item => item.id === task.id ? updated : item));
  Object.assign(task, updated);
}

const pilotTasks: PlanTask[] = [
  { id: 'prepare', title: 'Prepare kickoff', milestone: 'Kickoff', owner: 'lead', days: 0, dependencies: [] },
  { id: 'approve', title: 'Approve launch checklist', milestone: 'Launch readiness', owner: 'customer', days: 3, dependencies: [] },
  { id: 'access', title: 'Confirm production access', milestone: 'Launch readiness', owner: 'lead', days: 5, dependencies: ['approve'] },
];

export function seedTemplate(state: Workspace) {
  if (state.templateSeeded || state.plans.length || state.projects.length || state.invites.length || state.mail.length) return;
  state.plans.push({ id: id(), name: 'Pilot onboarding', tasks: structuredClone(pilotTasks), version: 0 });
  state.templateSeeded = true;
}

export function apply(state: Workspace, actor: Actor, input: Record<string, unknown>, leads: Lead[], now = new Date()) {
  const action = input.action;
  if (action === 'redeem') return redeem(state, actor, field(input.token, 'an invitation', 64), now);
  if (action === 'save-plan' || action === 'launch' || action === 'sample') {
    if (!actor.lead) throw missing();
    if (action === 'save-plan') return savePlan(state, actor, input);
    if (action === 'launch') return launch(state, actor, input, now).id;
    if (!state.plans.length && !state.projects.length) {
      savePlan(state, actor, { name: 'Pilot onboarding', tasks: pilotTasks });
      for (const customer of ['Cedar Tools', 'Vale Studio']) {
        launch(state, actor, { name: customer + ' onboarding', customer, plan: state.plans[0].id }, now);
      }
    }
    return;
  }
  const project = projectFor(state, actor, field(input.project, 'a project'));
  if (action === 'invite' || action === 'go-live') {
    if (!actor.lead) throw missing();
    if (action === 'invite') return invite(state, actor, project, input, now);
    if (project.tasks.some(task => !task.completedAt)) throw new AppError(409, 'Complete all required tasks before go-live.');
    project.liveAt ??= now.toISOString();
    return;
  }
  const task = taskFor(project, actor, field(input.task, 'a task'));
  if (action === 'comment') {
    const visibility = input.visibility ?? (actor.lead ? 'lead' : 'customer');
    if (visibility !== 'lead' && visibility !== 'customer') throw new AppError(400, 'Choose a comment audience.');
    if (visibility === 'lead' && !actor.lead) throw new AppError(403, 'Lead access is required to post an internal comment.');
    if (visibility === 'customer' && task.owner !== 'customer') throw new AppError(409, 'This task is internal.');
    const text = field(input.text, 'a comment', 3000);
    const request = creationRequest(actor, input.creationKey, [visibility, text]);
    if (replayCreation(task.comments, request) || replayCreation(task.removedCommentReceipts ?? [], request)) return;
    if (task.comments.length >= taskCommentLimit) throw new AppError(409, 'This task has reached its comment limit.');
    if (visibility === 'customer' && task.comments.filter(item => item.visibility === 'customer').length >= sharedCommentLimit) {
      throw new AppError(409, 'This task has reached its shared comment limit.');
    }
    task.comments.push({
      id: id(), author: actor.name, text, at: now.toISOString(), visibility, creationRequest: request,
    });
    return;
  }
  if (action === 'remove-comment' || action === 'remove-evidence') {
    if (!actor.lead) throw missing();
    const item = field(input.item, 'an item to remove');
    if (action === 'remove-comment') {
      const index = task.comments.findIndex(comment => comment.id === item);
      if (index < 0) return;
      if (task.comments.length < taskCommentLimit) throw new AppError(409, 'Comments can only be removed when the task is at its comment limit.');
      const [{ creationRequest }] = task.comments.splice(index, 1);
      if (creationRequest) {
        // Keep the latest removals for retries without retaining the removed text.
        const receipts = task.removedCommentReceipts ??= [];
        receipts.push({ creationRequest });
        if (receipts.length > taskCommentLimit) receipts.shift();
      }
      return;
    }
    const index = task.files.findIndex(file => evidenceRemovalKey(file) === item);
    if (index < 0) return;
    if (task.files.length < taskEvidenceLimit) throw new AppError(409, 'Evidence can only be removed when the task is at its evidence limit.');
    // The inventory sweep already reclaims unreferenced files with reserved object IDs.
    const file = task.files[index];
    if (!file.objectId) {
      const removals = state.legacyEvidenceRemovals ??= [];
      if (removals.length >= 30) throw new AppError(409, 'Evidence cleanup is pending. Try again after the next cleanup.');
      removals.push({ project: project.id, task: task.id, file: file.id });
    }
    // Keyed uploads use a digest as their ID. Unkeyed uploads have no replay identity.
    if (file.fingerprint && /^[a-f0-9]{64}$/.test(file.id)) {
      const receipts = task.removedEvidenceReceipts ??= [];
      receipts.push({ id: file.id, fingerprint: file.fingerprint, objectId: file.objectId });
      if (receipts.length > taskEvidenceLimit) receipts.shift();
    }
    task.files.splice(index, 1);
    return;
  }
  if (project.liveAt) throw new AppError(409, 'This project has already gone live.');
  if (action === 'complete') {
    if (blocked(project, task)) throw new AppError(409, 'Complete the dependencies first.');
    if (!task.completedAt) {
      task.completedAt = now.toISOString();
      task.version = (task.version ?? 0) + 1;
    }
    return;
  }
  if (action === 'reopen' && actor.lead) {
    if (project.tasks.some(item => item.completedAt && item.dependencies.includes(task.id))) {
      throw new AppError(409, 'Reopen completed dependent tasks first.');
    }
    if (task.completedAt) {
      delete task.completedAt;
      task.version = (task.version ?? 0) + 1;
    }
    return;
  }
  if (action === 'edit-task' && actor.lead) return editTask(state, project, task, input, leads, now);
  throw missing();
}

export function currentRecipient(project: Project, task: Task | undefined, leads: Lead[], now: Date) {
  if (!task || project.liveAt || task.completedAt || !task.assignee || task.due > date(now)) return '';
  if (task.owner === 'lead') return leads.some(lead => lead.email === task.assignee) ? task.assignee : '';
  return project.contacts[task.assignee] ? task.assignee : '';
}

export function queueReminders(state: Workspace, leads: Lead[], now: Date) {
  const cutoff = addDays(now, -7).toISOString();
  state.mail = state.mail.filter(item => item.created >= cutoff || (item.sent && item.sent >= cutoff) ||
    (item.reminderResolution && item.reminderResolution.resolvedAt >= cutoff) ||
    (item.reminderAttemptedAt && !item.sent) || (item.kind === 'invitation' && !item.sent &&
    !state.projects.some(project => project.id === item.project && Object.hasOwn(project.contacts, item.to))));
  const retryCutoff = mailCutoff(now);
  for (const item of state.mail) {
    if (item.kind === 'invitation' && !item.sent && item.created < retryCutoff) {
      delete item.token;
      delete item.payload;
    }
  }
  const today = date(now);
  const existing = new Set(state.mail.map(item => item.id));
  for (const project of state.projects) {
    for (const task of project.tasks) {
      const to = currentRecipient(project, task, leads, now);
      if (!to) continue;
      const key = digest(`${today}|${project.id}|${task.id}|${to}`);
      if (existing.has(key)) continue;
      if (state.mail.some(item => item.kind === 'reminder' && item.project === project.id &&
        item.task === task.id && item.to === to && (pendingMail(item, retryCutoff) ||
          (!item.sent && item.reminderAttemptedAt) || item.sent?.slice(0, 10) === today))) continue;
      state.mail.push({ id: key, kind: 'reminder', to, project: project.id, task: task.id, created: now.toISOString() });
    }
  }
}
