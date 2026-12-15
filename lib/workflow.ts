import { createHash, randomBytes, randomUUID } from 'node:crypto';

export type Owner = 'lead' | 'customer';
export type Actor = { email: string; name: string; subject: string; lead: boolean };
export type Lead = { email: string; name: string };
export type PlanTask = { id: string; title: string; milestone: string; owner: Owner; days: number; dependencies: string[] };
export type Plan = { id: string; name: string; tasks: PlanTask[] };
export type Evidence = { id: string; name: string; size: number; visibility: Owner };
export type Task = Omit<PlanTask, 'days'> & {
  due: string; assignee: string; completedAt?: string;
  comments: { id: string; author: string; text: string; at: string; visibility: Owner }[];
  files: Evidence[];
};
export type Project = {
  id: string; name: string; customer: string; plan: string; lead: string; liveAt?: string;
  contacts: Record<string, string>; tasks: Task[];
};
type Invite = { digest: string; project: string; email: string; expires: string; redeemed?: boolean };
export type Mail = {
  id: string; kind: 'invitation' | 'reminder'; to: string; project: string; created: string;
  task?: string; token?: string; sent?: string;
};
export type Workspace = { plans: Plan[]; projects: Project[]; invites: Invite[]; mail: Mail[] };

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

export function blocked(project: Project, task: Task) {
  return task.dependencies.some(key => !project.tasks.find(item => item.id === key)?.completedAt);
}

export function snapshot(state: Workspace, actor: Actor, leads: Lead[], now = new Date()) {
  const projects = state.projects.filter(project => actor.lead || project.contacts[actor.email] === actor.subject);
  return {
    actor: { email: actor.email, name: actor.name, lead: actor.lead },
    today: date(now),
    leads: actor.lead ? leads : [],
    plans: actor.lead ? state.plans : [],
    projects: projects.map(project => ({
      id: project.id, name: project.name, customer: project.customer,
      plan: actor.lead ? project.plan : '', lead: actor.lead ? project.lead : '', liveAt: project.liveAt,
      contacts: actor.lead ? [...new Set([
        ...Object.keys(project.contacts),
        ...state.invites.filter(item => item.project === project.id && !item.redeemed && item.expires > now.toISOString())
          .map(item => item.email),
      ])] : [],
      tasks: project.tasks.filter(task => actor.lead || (task.owner === 'customer' && task.assignee === actor.email))
        .map(task => ({
          ...task, blocked: blocked(project, task), dependencies: actor.lead ? task.dependencies : [],
          files: task.files.filter(file => actor.lead || file.visibility === 'customer'),
          comments: task.comments.filter(comment => actor.lead || comment.visibility === 'customer'),
        })),
    })),
  };
}

function savePlan(state: Workspace, input: Record<string, unknown>) {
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
  if (existing) Object.assign(existing, { name, tasks });
  else state.plans.push({ id: id(), name, tasks });
}

function launch(state: Workspace, actor: Actor, input: Record<string, unknown>, now: Date) {
  const plan = state.plans.find(item => item.id === input.plan);
  if (!plan) throw missing();
  const keys = new Map(plan.tasks.map(task => [task.id, id()]));
  const project: Project = {
    id: id(), name: field(input.name, 'a project name'), customer: field(input.customer, 'a customer name'),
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

function invite(state: Workspace, project: Project, input: Record<string, unknown>, now: Date) {
  const to = email(input.email);
  if (project.contacts[to]) throw new AppError(409, 'This contact already has project access.');
  const token = randomBytes(32).toString('base64url');
  const previous = new Set(state.invites.filter(item => item.project === project.id && item.email === to).map(item => item.digest));
  state.invites = state.invites.filter(item => !previous.has(item.digest) && item.expires > now.toISOString());
  state.mail = state.mail.filter(item => !item.token || !previous.has(digest(item.token)));
  state.invites.push({ digest: digest(token), project: project.id, email: to, expires: addDays(now, 7).toISOString() });
  const messageId = id();
  state.mail.push({ id: messageId, kind: 'invitation', to, project: project.id, created: now.toISOString(), token });
  for (const task of project.tasks) {
    if (task.owner === 'customer' && !task.assignee && !task.completedAt) task.assignee = to;
  }
  return messageId;
}

export function redeem(state: Workspace, actor: Actor, token: string, now = new Date()) {
  const invitation = state.invites.find(item => item.digest === digest(token) && item.email === actor.email);
  if (!invitation || invitation.expires <= now.toISOString()) throw missing();
  const project = state.projects.find(item => item.id === invitation.project);
  if (!project) throw missing();
  if (project.contacts[actor.email] === actor.subject) return project.id;
  if (invitation.redeemed || project.contacts[actor.email]) throw missing();
  invitation.redeemed = true;
  project.contacts[actor.email] = actor.subject;
  return project.id;
}

function editTask(state: Workspace, project: Project, task: Task, input: Record<string, unknown>, leads: Lead[], now: Date) {
  if (task.completedAt) throw new AppError(409, 'Reopen the task before editing it.');
  const due = field(input.due, 'a deadline');
  const parsed = new Date(due + 'T00:00:00.000Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(parsed.valueOf()) || date(parsed) !== due) {
    throw new AppError(400, 'Enter a valid deadline.');
  }
  const type = owner(input.owner);
  const assignee = type === 'customer' && !input.assignee ? '' : email(input.assignee);
  const invited = assignee && state.invites.some(item =>
    item.project === project.id && item.email === assignee && !item.redeemed && item.expires > now.toISOString());
  if ((type === 'lead' && !leads.some(lead => lead.email === assignee)) ||
      (type === 'customer' && assignee && !project.contacts[assignee] && !invited)) {
    throw new AppError(400, 'Choose a lead or an invited contact from this project.');
  }
  const updated = {
    ...task, title: field(input.title, 'a task title'), milestone: field(input.milestone, 'a milestone'),
    due, owner: type, assignee, dependencies: dependencies(input.dependencies),
  };
  checkGraph(project.tasks.map(item => item.id === task.id ? updated : item));
  Object.assign(task, updated);
}

export function apply(state: Workspace, actor: Actor, input: Record<string, unknown>, leads: Lead[], now = new Date()) {
  const action = input.action;
  if (action === 'redeem') return redeem(state, actor, field(input.token, 'an invitation', 64), now);
  if (action === 'save-plan' || action === 'launch' || action === 'sample') {
    if (!actor.lead) throw missing();
    if (action === 'save-plan') return savePlan(state, input);
    if (action === 'launch') return launch(state, actor, input, now).id;
    if (!state.plans.length && !state.projects.length) {
      savePlan(state, { name: 'Pilot onboarding', tasks: [
        { id: 'prepare', title: 'Prepare kickoff', milestone: 'Kickoff', owner: 'lead', days: 0, dependencies: [] },
        { id: 'approve', title: 'Approve launch checklist', milestone: 'Launch readiness', owner: 'customer', days: 3, dependencies: [] },
        { id: 'access', title: 'Confirm production access', milestone: 'Launch readiness', owner: 'lead', days: 5, dependencies: ['approve'] },
      ] });
      for (const customer of ['Cedar Tools', 'Vale Studio']) {
        launch(state, actor, { name: customer + ' onboarding', customer, plan: state.plans[0].id }, now);
      }
    }
    return;
  }
  const project = projectFor(state, actor, field(input.project, 'a project'));
  if (action === 'invite' || action === 'go-live') {
    if (!actor.lead) throw missing();
    if (action === 'invite') return invite(state, project, input, now);
    if (project.tasks.some(task => !task.completedAt)) throw new AppError(409, 'Complete all required tasks before go-live.');
    project.liveAt ??= now.toISOString();
    return;
  }
  const task = taskFor(project, actor, field(input.task, 'a task'));
  if (action === 'comment') {
    const visibility = actor.lead ? input.visibility ?? 'lead' : 'customer';
    if (visibility !== 'lead' && visibility !== 'customer') throw new AppError(400, 'Choose a comment audience.');
    if (visibility === 'customer' && task.owner !== 'customer') throw new AppError(409, 'This task is internal.');
    task.comments.push({
      id: id(), author: actor.name, text: field(input.text, 'a comment', 3000), at: now.toISOString(),
      visibility,
    });
    return;
  }
  if (project.liveAt) throw new AppError(409, 'This project has already gone live.');
  if (action === 'complete') {
    if (blocked(project, task)) throw new AppError(409, 'Complete the dependencies first.');
    task.completedAt ??= now.toISOString();
    return;
  }
  if (action === 'reopen' && actor.lead) {
    if (project.tasks.some(item => item.completedAt && item.dependencies.includes(task.id))) {
      throw new AppError(409, 'Reopen completed dependent tasks first.');
    }
    delete task.completedAt;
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
  state.mail = state.mail.filter(item => item.created >= cutoff);
  const existing = new Set(state.mail.map(item => item.id));
  for (const project of state.projects) {
    for (const task of project.tasks) {
      const to = currentRecipient(project, task, leads, now);
      if (!to) continue;
      const key = digest(`${date(now)}|${project.id}|${task.id}|${to}`);
      if (existing.has(key)) continue;
      state.mail.push({ id: key, kind: 'reminder', to, project: project.id, task: task.id, created: now.toISOString() });
    }
  }
}
