'use client';

import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { readSignInLink } from '../lib/sign-in-link';
import type { commentPage, Plan, PlanTask, snapshot } from '../lib/workflow';

type Data = ReturnType<typeof snapshot>;
type Project = Data['projects'][number];
type Task = Project['tasks'][number];
type Run = (payload: Record<string, unknown>) => Promise<boolean>;
type View = { section: string; project: string; task: string; invite: string; focusProject?: boolean };
const api = '/api/workspace';
const home: View = { section: 'projects', project: '', task: '', invite: '' };
const refreshInterval = 5_000;
const snapshotLifetime = 10_000;
const mutationTimeout = 20_000;
// First-publisher link requests and redemption can each span several managed calls.
const signInTimeout = 90_000;
const reconnecting = <p className="notice" role="status">Your work is temporarily unavailable. Reconnecting…</p>;

function locationView(): View {
  const query = new URLSearchParams(window.location.search);
  return {
    section: query.get('view') || 'projects', project: query.get('project') || '',
    task: query.get('task') || '', invite: query.get('invite') || '',
  };
}

const displayDate = (value: string) => new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(value));
const message = (error: unknown) => error instanceof Error ? error.message : 'Could not finish the request. Try again.';

class RequestError extends Error {
  constructor(readonly status: number, detail: string) { super(detail); }
}

async function request<T>(path = '', options?: RequestInit): Promise<T> {
  const signal = options?.signal ?? (options?.method === 'POST' ? AbortSignal.timeout(mutationTimeout) : undefined);
  const response = await fetch(api + path, { cache: 'no-store', ...options, signal });
  if (response.status === 401 && !options?.method) {
    await response.text();
    throw new Error('signed-out');
  }
  const result = await response.json();
  if (!response.ok) throw new RequestError(response.status, result.error || 'Could not finish the request. Try again.');
  return result;
}

function readSnapshot(signal?: AbortSignal) {
  const deadline = AbortSignal.timeout(refreshInterval);
  return request<Data>('', { signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
}

function Icon({ name }: { name: string }) {
  const paths: Record<string, ReactNode> = {
    logo: <><path d="M12 3v15m-4-8H5a3 3 0 0 0 3 3h8a3 3 0 0 0 3-3h-3"/><circle cx="12" cy="5" r="2"/><path d="M4 16c1 4 4 5 8 5s7-1 8-5"/></>,
    projects: <><rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 10h18m-12 0v10"/></>,
    plans: <><path d="M6 3h9l4 4v14H6zM9 12h7m-7 4h7m-1-13v5h4"/></>,
    overdue: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
    arrow: <path d="M9 18l6-6-6-6"/>,
    back: <path d="M19 12H5m7 7-7-7 7-7"/>,
    people: <><circle cx="9" cy="8" r="3"/><path d="M3 20v-2a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v2m1-15a3 3 0 0 1 0 6m2 3a4 4 0 0 1 3 4v2"/></>,
    menu: <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></>,
    check: <path d="m5 12 4 4L19 6"/>,
  };
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

function Logo() { return <span className="logo"><Icon name="logo" /></span>; }
function Badge({ children, kind = '' }: { children: ReactNode; kind?: string }) {
  return <span className={'badge ' + kind}>{children}</span>;
}
function Empty({ children }: { children: ReactNode }) { return <div className="empty">{children}</div>; }

function taskStatus(task: Task, today: string) {
  if (task.completedAt) return { label: 'Complete', kind: 'good' };
  if (task.blocked) return { label: 'Blocked', kind: 'warn' };
  if (task.due < today) return { label: 'Overdue', kind: 'danger' };
  return { label: 'Open', kind: '' };
}

function ProjectList({ data, open, run, pending }: { data: Data; open: (id: string) => void; run: Run; pending: boolean }) {
  const [launch, setLaunch] = useState('');
  const [filter, setFilter] = useState('');
  const projects = data.projects.filter(project => (project.name + ' ' + project.customer).toLowerCase().includes(filter.toLowerCase()));
  const live = data.projects.filter(project => project.liveAt).length;
  const overdue = data.projects.flatMap(project => project.tasks).filter(task => !task.completedAt && task.due < data.today).length;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (await run({ action: 'launch', ...Object.fromEntries(form), launchKey: launch })) setLaunch('');
  }

  return <>
    <div className="page-title">
      <div><h1>{data.actor.lead ? 'Projects' : 'Your onboarding'}</h1>
        <p>{data.actor.lead ? 'Track customer onboarding from kickoff to go-live.' : 'Complete your assigned tasks and share evidence securely.'}</p></div>
      {data.actor.lead && <button className="primary" disabled={pending || !data.plans.length} onClick={() => setLaunch(launch ? '' : crypto.randomUUID())} aria-expanded={Boolean(launch)}>＋ Launch project</button>}
    </div>
    {launch && <form className="surface form-grid" onSubmit={submit}>
      <h2 className="full">Launch from a plan</h2>
      <label>Project name<input name="name" required maxLength={120} /></label>
      <label>Customer<input name="customer" required maxLength={120} /></label>
      <label>Plan<select name="plan" required>{data.plans.map(plan => <option key={plan.id} value={plan.id}>{plan.name}</option>)}</select></label>
      <div className="form-actions"><button type="button" disabled={pending} onClick={() => setLaunch('')}>Cancel</button><button className="primary" disabled={pending}>Launch project</button></div>
    </form>}
    {data.actor.lead && <div className="stats">
      <div className="surface stat"><span><Icon name="projects" /> Active projects</span><strong>{data.projects.length - live}</strong></div>
      <div className="surface stat"><span><Icon name="overdue" /> Overdue tasks</span><strong>{overdue}</strong></div>
      <div className="surface stat"><span><Icon name="check" /> Live projects</span><strong>{live}</strong></div>
    </div>}
    <section className="surface collection" aria-labelledby="project-list-heading">
      <div className="section-head"><h2 id="project-list-heading">{data.actor.lead ? 'All projects' : 'Assigned projects'}</h2>
        {data.projects.length > 0 && <label className="search"><span className="sr-only">Search projects</span><input type="search" placeholder="Search projects…" value={filter} onChange={event => setFilter(event.target.value)} /></label>}
      </div>
      {!projects.length && <Empty>{filter ? 'No projects match your search.' : data.actor.lead ? 'Create a plan to launch your first project.' : 'Open a project invitation to get started.'}
        {data.actor.lead && !filter && !data.projects.length && !data.plans.length &&
          <button disabled={pending} onClick={() => void run({ action: 'sample' })}>Load fictional pilot</button>}
      </Empty>}
      {projects.map(project => {
        const complete = project.tasks.filter(task => task.completedAt).length;
        return <button className="record" type="button" onClick={() => open(project.id)} key={project.id}>
          <span className="record-icon"><Icon name="projects" /></span>
          <span className="record-main"><strong>{project.name}</strong><small>{project.customer}</small></span>
          <Badge kind={project.liveAt ? 'good' : ''}>{project.liveAt ? 'Live' : 'In progress'}</Badge>
          <span className="row-progress"><progress value={complete} max={project.tasks.length || 1} aria-label={project.name + ' task progress'} /><small>{complete}/{project.tasks.length} tasks</small></span>
          <Icon name="arrow" />
        </button>;
      })}
    </section>
  </>;
}

function PlanEditor({ plan, close, run, pending }: { plan?: Plan; close: () => void; run: Run; pending: boolean }) {
  const [name, setName] = useState(plan?.name ?? '');
  const [tasks, setTasks] = useState<PlanTask[]>(plan?.tasks ?? []);
  const [version] = useState(plan?.version ?? 0);
  const editorTitle = useRef<HTMLHeadingElement>(null);
  const creationKey = useRef('');
  useEffect(() => { editorTitle.current?.focus(); }, []);
  function update(key: string, values: Partial<PlanTask>) {
    setTasks(tasks.map(task => task.id === key ? { ...task, ...values } : task));
  }
  function remove(key: string) {
    setTasks(tasks.filter(task => task.id !== key).map(task => ({ ...task, dependencies: task.dependencies.filter(dependency => dependency !== key) })));
  }
  return <form className="surface form-grid" onSubmit={async event => {
    event.preventDefault();
    if (!plan) creationKey.current ||= crypto.randomUUID();
    if (await run({ action: 'save-plan', id: plan?.id, version, name, tasks, creationKey: creationKey.current || undefined })) close();
  }}>
    <h2 className="full" ref={editorTitle} tabIndex={-1}>{plan ? 'Edit plan' : 'New plan'}</h2>
    <label className="full">Plan name<input value={name} onChange={event => setName(event.target.value)} maxLength={120} required /></label>
    {tasks.map((task, index) => <fieldset className="task-fields full" key={task.id}>
      <legend>Task {index + 1}</legend>
      <div className="form-grid compact">
        <label>Task title<input required maxLength={120} value={task.title} onChange={event => update(task.id, { title: event.target.value })} /></label>
        <label>Milestone<input required maxLength={120} value={task.milestone} onChange={event => update(task.id, { milestone: event.target.value })} /></label>
        <label>Owner<select value={task.owner} onChange={event => update(task.id, { owner: event.target.value as PlanTask['owner'] })}><option value="lead">Internal lead</option><option value="customer">Customer contact</option></select></label>
        <label>Deadline (days after launch)<input type="number" min={0} max={730} required value={Number.isNaN(task.days) ? '' : task.days}
          onChange={event => update(task.id, { days: event.target.valueAsNumber })} /></label>
        {tasks.length > 1 && <label className="full">Dependencies<select multiple value={task.dependencies}
          onChange={event => update(task.id, { dependencies: Array.from(event.target.selectedOptions, option => option.value) })}>
          {tasks.filter(item => item.id !== task.id).map(item => <option key={item.id} value={item.id}>{item.title || 'Untitled task'}</option>)}
        </select></label>}
        <div className="full"><button type="button" onClick={() => remove(task.id)}>Remove task {index + 1}</button></div>
      </div>
    </fieldset>)}
    <div className="form-actions full">
      <button type="button" disabled={tasks.length >= 60} onClick={() => setTasks([...tasks, {
        id: crypto.randomUUID(), title: '', milestone: '', days: 0, owner: 'lead', dependencies: [],
      }])}>＋ Add task</button>
      <button type="button" onClick={close}>Cancel</button>
      <button className="primary" disabled={pending || !tasks.length}>Save plan</button>
    </div>
  </form>;
}

function Plans({ data, run, pending }: { data: Data; run: Run; pending: boolean }) {
  const [editing, setEditing] = useState<string | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  return <>
    <div className="page-title"><div><h1 ref={title} tabIndex={-1}>Plans</h1><p>Build reusable milestones and task dependencies for every launch.</p></div>
      <button className="primary" disabled={pending} onClick={() => setEditing('new')}>＋ New plan</button></div>
    {editing !== null && <PlanEditor key={editing} plan={data.plans.find(plan => plan.id === editing)} close={() => {
      setEditing(null);
      title.current?.focus();
    }} run={run} pending={pending} />}
    <section className="surface collection" aria-label="Reusable plans">
      {!data.plans.length && <Empty>No plans yet. Create a plan to set up your first launch.</Empty>}
      {data.plans.map(plan => <button className="record" key={plan.id} onClick={() => setEditing(plan.id)}>
        <span className="record-icon"><Icon name="plans" /></span><span className="record-main"><strong>{plan.name}</strong>
          <small>{new Set(plan.tasks.map(task => task.milestone)).size} milestones · {plan.tasks.length} tasks</small></span><Icon name="arrow" />
      </button>)}
    </section>
  </>;
}

function TaskEditor({ task, project, options, run, pending, close }: {
  task: Task; project: Project; options: Data['leads']; run: Run; pending: boolean; close: () => void;
}) {
  const [owner, setOwner] = useState(task.owner);
  const [version] = useState(task.version ?? 0);
  const addresses = new Set(project.contacts);
  if (task.owner === 'customer' && task.assignee) addresses.add(task.assignee);
  return <form className="form-grid compact" onSubmit={async event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const success = await run({ ...Object.fromEntries(form), action: 'edit-task', project: project.id, task: task.id, version, dependencies: form.getAll('dependencies') });
    if (success) close();
  }}>
    <label>Title<input name="title" required maxLength={120} defaultValue={task.title} /></label>
    <label>Milestone<input name="milestone" required maxLength={120} defaultValue={task.milestone} /></label>
    <label>Deadline<input name="due" type="date" required defaultValue={task.due} /></label>
    <label>Owner type<select name="owner" value={owner} onChange={event => setOwner(event.target.value as Task['owner'])}>
      <option value="lead">Internal lead</option><option value="customer">Customer contact</option></select></label>
    <label>Assigned to<select name="assignee" key={owner} defaultValue={owner === task.owner ? task.assignee : owner === 'lead' ? project.lead : ''}>
      {owner === 'lead' ? options.map(lead => <option key={lead.email} value={lead.email}>{lead.name} ({lead.email})</option>) :
        <><option value="">Unassigned</option>{[...addresses].map(address => <option key={address}>{address}</option>)}</>}
    </select></label>
    <label>Dependencies<select name="dependencies" multiple defaultValue={task.dependencies}>
      {project.tasks.filter(item => item.id !== task.id).map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
    </select></label>
    <div className="form-actions full"><button type="button" onClick={close}>Cancel</button><button className="primary" disabled={pending}>Save task</button></div>
  </form>;
}

function CommentHistory({ projectId, task, contactAudience, removeComment, pending }: {
  projectId: string; task: Task; contactAudience?: string; removeComment: (id: string) => Promise<boolean>; pending: boolean;
}) {
  const [older, setOlder] = useState<ReturnType<typeof commentPage>>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const title = useRef<HTMLHeadingElement>(null);
  const { comments, olderCommentsBefore } = older ?? task;

  async function loadOlder() {
    if (!olderCommentsBefore || loading) return;
    setLoading(true);
    setError('');
    try {
      const path = `/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(task.id)}/comments`;
      const query = new URLSearchParams({ before: olderCommentsBefore });
      setOlder(await request<ReturnType<typeof commentPage>>(path + '?' + query, { signal: AbortSignal.timeout(refreshInterval) }));
      title.current?.focus();
    } catch (failure) {
      if (message(failure) === 'signed-out' || (failure instanceof RequestError && failure.status === 404)) {
        setOlder(undefined);
      }
      setError('Could not load older comments. Try again.');
    } finally {
      setLoading(false);
    }
  }

  return <>
    <h3 ref={title} tabIndex={-1}>Comments</h3>
    {contactAudience && <p className="muted" id="comment-audience">{contactAudience}</p>}
    {comments.length ? <ul className="comments">{comments.map(comment => <li key={comment.id}>
      <strong>{comment.author}</strong> <small>{displayDate(comment.at)} · {comment.visibility === 'lead' ? 'Internal only' : 'Shared with assigned contact'}</small><p>{comment.text}</p>
      {task.canRemoveComment && <button type="button" className="remove-task-item" disabled={pending}
        aria-label={'Remove comment by ' + comment.author + ', ' + comment.text.slice(0, 60)} onClick={async () => {
          if (window.confirm('Permanently remove this comment to free one slot?') && await removeComment(comment.id)) {
            setOlder(undefined);
            setError('');
            title.current?.focus();
          }
        }}>Remove comment</button>}
    </li>)}</ul> : <p className="muted">No comments yet.</p>}
    {(olderCommentsBefore || older) && <div className="inline-actions">
      {olderCommentsBefore && <button type="button" aria-disabled={loading} onClick={() => void loadOlder()}>Older comments</button>}
      {older && <button type="button" aria-disabled={loading} onClick={() => {
        if (loading) return;
        setOlder(undefined);
        setError('');
        title.current?.focus();
      }}>Latest comments</button>}
    </div>}
    {loading && <p className="muted" role="status">Loading older comments…</p>}
    {error && <p className="notice" role="alert">{error}</p>}
  </>;
}

function TaskDetail({ project, task, data, run, upload, pending, expired }: {
  project: Project; task: Task; data: Data; run: Run; expired: boolean;
  upload: (project: string, task: string, file: File, visibility: string, key: string) => Promise<boolean>; pending: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [file, setFile] = useState<File>();
  const [text, setText] = useState('');
  const [commentHistoryVersion, setCommentHistoryVersion] = useState(0);
  const detailTitle = useRef<HTMLHeadingElement>(null);
  const evidenceTitle = useRef<HTMLHeadingElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const evidenceKey = useRef('');
  const commentKey = useRef('');
  useEffect(() => { detailTitle.current?.focus(); }, []);
  useEffect(() => {
    const input = fileInput.current;
    if (!input || !file || input.files?.length) return;
    const selection = new DataTransfer();
    selection.items.add(file);
    input.files = selection.files;
  }, [expired, file]);
  if (expired) return null;
  const status = taskStatus(task, data.today);
  const action = (name: string) => ({ action: name, project: project.id, task: task.id });
  const contactAudience = 'Project leads and the assigned contact can see this. If the task is reassigned, the new contact can see it.';

  return <section className="surface task-detail" aria-label={task.title}>
    <div className="section-head">
      <div className="title-status"><h2 tabIndex={-1} ref={detailTitle}>{task.title}</h2><Badge kind={status.kind}>{status.label}</Badge></div>
      <div className="inline-actions">
        {data.actor.lead && !project.liveAt && !task.completedAt && <button onClick={() => setEditing(!editing)} aria-expanded={editing}>Edit task</button>}
        {data.actor.lead && !project.liveAt && task.completedAt && <button disabled={pending} onClick={() => void run(action('reopen'))}>Reopen</button>}
        {!project.liveAt && !task.completedAt && <button className="primary" disabled={pending || task.blocked} onClick={async () => {
          if (await run(action('complete'))) detailTitle.current?.focus();
        }}>Mark complete</button>}
      </div>
    </div>
    <div className="detail-body">
      <dl className="properties"><div><dt>Deadline</dt><dd>{displayDate(task.due)}</dd></div>
        {data.actor.lead && <div><dt>Assigned to</dt><dd>{task.assignee || 'Unassigned'}</dd></div>}
        <div><dt>Milestone</dt><dd>{task.milestone}</dd></div>
      </dl>
      {task.blocked && <p className="notice">This task is waiting for a dependency to be completed.</p>}
      {data.actor.lead && task.dependencies.length > 0 && <p className="muted">Depends on {task.dependencies.map(key => project.tasks.find(item => item.id === key)?.title).join(', ')}</p>}
      {editing && data.actor.lead && <TaskEditor task={task} project={project} options={data.leads} run={run} close={() => setEditing(false)} pending={pending} />}
      <div className="detail-section">
        <h3 ref={evidenceTitle} tabIndex={-1}>Private evidence</h3>
        {!data.actor.lead && <p className="muted" id="evidence-audience">{contactAudience}</p>}
        {task.files.length ? <ul className="attachments">{task.files.map(file => <li key={file.id}>
          <a href={`${api}/evidence/${project.id}/${task.id}/${file.id}`}>{file.name}</a>
          {data.actor.lead && <Badge>{file.visibility === 'lead' ? 'Internal' : 'Shared with contact'}</Badge>}
          {file.removalKey && <button type="button" className="remove-task-item" disabled={pending}
            aria-label={'Remove evidence ' + file.name} onClick={async () => {
              if (window.confirm('Permanently remove this evidence file to free one slot?') &&
                  await run({ ...action('remove-evidence'), item: file.removalKey })) evidenceTitle.current?.focus();
            }}>Remove evidence</button>}
        </li>)}</ul> : <p className="muted">No evidence uploaded.</p>}
        <form className="inline-form" key={String(data.actor.lead)} onSubmit={async event => {
          event.preventDefault();
          const target = event.currentTarget;
          const form = new FormData(target);
          if (!file) return;
          evidenceKey.current ||= crypto.randomUUID();
          if (await upload(project.id, task.id, file, String(form.get('visibility') ?? 'customer'), evidenceKey.current)) {
            target.reset();
            if (fileInput.current) fileInput.current.value = '';
            setFile(undefined);
            evidenceKey.current = '';
          }
        }}>
          <label>Evidence file (up to 8 MB)<input ref={fileInput} type="file" name="file" required disabled={pending}
            aria-describedby={data.actor.lead ? undefined : 'evidence-audience'} onChange={event => {
              setFile(event.currentTarget.files?.[0]);
              evidenceKey.current = '';
            }} /></label>
          {data.actor.lead && <label>Visibility<select name="visibility">
            <option value="lead">Internal only</option>{task.owner === 'customer' && <option value="customer">Share with assigned contact</option>}
          </select></label>}
          <button disabled={pending}>Upload evidence</button>
        </form>
      </div>
      <div className="detail-section">
        <CommentHistory key={JSON.stringify([data.actor.email, data.actor.lead, commentHistoryVersion])} projectId={project.id}
          task={task} contactAudience={data.actor.lead ? undefined : contactAudience} pending={pending}
          removeComment={item => run({ ...action('remove-comment'), item })} />
        <form className="comment-form" key={String(data.actor.lead)} onSubmit={async event => {
          event.preventDefault();
          const target = event.currentTarget;
          const form = new FormData(target);
          commentKey.current ||= crypto.randomUUID();
          if (await run({ ...action('comment'), text, visibility: form.get('visibility'), creationKey: commentKey.current })) {
            target.reset();
            setText('');
            commentKey.current = '';
            setCommentHistoryVersion(version => version + 1);
          }
        }}>
          {data.actor.lead && <label>Comment audience<select name="visibility">
            <option value="lead">Internal only</option>
            {task.owner === 'customer' && <option value="customer">Share with assigned contact</option>}
          </select></label>}
          <label>Comment<textarea name="text" maxLength={3000} required rows={2} disabled={pending} value={text}
            onChange={event => { setText(event.currentTarget.value); commentKey.current = ''; }}
            aria-describedby={data.actor.lead ? undefined : 'comment-audience'} /></label>
          <div><button disabled={pending}>Post comment</button></div>
        </form>
      </div>
    </div>
  </section>;
}

function ProjectDetail({ project, taskId, data, run, upload, pending, open, focusOnOpen, expired }: {
  project: Project; taskId: string; data: Data; run: Run; upload: Parameters<typeof TaskDetail>[0]['upload'];
  pending: boolean; open: (project: string, task?: string) => void; focusOnOpen?: boolean; expired: boolean;
}) {
  const [inviting, setInviting] = useState<{ key: string; email: string } | null>(null);
  const projectTitle = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusOnOpen) projectTitle.current?.focus();
  }, [focusOnOpen]);
  const milestones = [...new Set(project.tasks.map(task => task.milestone))];
  const selected = project.tasks.find(task => task.id === taskId);
  const complete = project.tasks.filter(task => task.completedAt).length;
  return <>
    {expired ? reconnecting : <><div className="page-title"><div>
      <div className="title-status"><h1 ref={projectTitle} tabIndex={-1}>{project.name}</h1><Badge kind={project.liveAt ? 'good' : ''}>{project.liveAt ? 'Live' : 'In progress'}</Badge></div>
      <p>{project.customer}{project.plan && ' · ' + project.plan}</p>
    </div>{data.actor.lead && <div className="inline-actions">
      <button onClick={() => setInviting(inviting ? null : { key: crypto.randomUUID(), email: '' })} aria-expanded={Boolean(inviting)}><Icon name="people" /> Invite contact</button>
      {!project.liveAt && <button className="primary" disabled={pending || complete !== project.tasks.length}
        onClick={async () => {
          if (await run({ action: 'go-live', project: project.id })) projectTitle.current?.focus();
        }}>Mark go-live</button>}
    </div>}</div>
    {data.actor.lead && project.failedInvitations.map(email => <p className="notice" key={email}>
      Delivery could not be confirmed for {email}.{' '}
      <button disabled={pending} onClick={() => setInviting({ key: crypto.randomUUID(), email })}>Resend invitation</button>
    </p>)}
    {inviting && data.actor.lead && <form className="surface form-grid" key={inviting.key} aria-labelledby="invite-form-title" onSubmit={async event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      if (await run({ action: 'invite', project: project.id, email: form.get('email'), inviteKey: inviting.key,
        replaceUnavailable: form.has('replaceUnavailable') })) setInviting(null);
    }}>
      <h2 className="full" id="invite-form-title">Invite a customer contact</h2>
      <label>Contact email<input name="email" type="email" required maxLength={254} defaultValue={inviting.email} /></label>
      <p className="muted">Unassigned customer tasks go to this contact. They can open only tasks assigned to them.</p>
      <label className="invite-option full"><input type="checkbox" name="replaceUnavailable" />
        Also transfer unfinished tasks from contacts whose invitations are no longer active
      </label>
      <div className="form-actions full"><button type="button" onClick={() => setInviting(null)}>Cancel</button><button className="primary" disabled={pending}>Send invitation</button></div>
    </form>}</>}
    {selected ? <div className="selected-task">
      {!expired && <button className="breadcrumb" onClick={() => open(project.id)}><Icon name="back" /> All tasks</button>}
      <TaskDetail key={selected.id} project={project} task={selected} data={data} run={run} upload={upload} pending={pending} expired={expired} />
    </div> : !expired && taskId && <Empty>This task is unavailable.</Empty>}
    {!expired && <section className="surface collection" aria-label="Milestones and tasks">
      <div className="section-head"><h2>Milestones</h2><span className="muted">{complete} of {project.tasks.length} tasks complete</span></div>
      {!milestones.length && <Empty>No tasks assigned to you yet.</Empty>}
      {milestones.map(milestone => <div className="milestone" key={milestone}>
        <h3>{milestone}</h3>
        {project.tasks.filter(task => task.milestone === milestone).map(task => {
          const status = taskStatus(task, data.today);
          const name = task.owner === 'lead'
            ? data.leads.find(lead => lead.email === task.assignee)?.name
            : project.contactNames[task.assignee];
          return <button className="record" key={task.id} aria-current={task.id === taskId ? 'true' : undefined} onClick={() => open(project.id, task.id)}>
            <span className="record-main"><strong>{task.title}</strong>
              <small>{displayDate(task.due)}{data.actor.lead && ' · ' + (task.owner === 'lead' ? 'Internal' : 'Customer')}</small>
              {data.actor.lead && <small>{task.assignee ? <>Assigned to <span className="record-assignee">
                {name && name !== task.assignee ? `${name} (${task.assignee})` : task.assignee}
              </span></> : 'Unassigned'}</small>}
            </span>
            <Badge kind={status.kind}>{status.label}</Badge><Icon name="arrow" />
          </button>;
        })}
      </div>)}
    </section>}
  </>;
}

function Overdue({ data, open, expired }: { data: Data; open: (project: string, task: string) => void; expired: boolean }) {
  const rows = data.projects.flatMap(project => project.tasks.filter(task => !task.completedAt && task.due < data.today)
    .map(task => ({ project, task }))).sort((a, b) => a.task.due.localeCompare(b.task.due));
  return <><div className="page-title"><div><h1>Overdue</h1><p>Review incomplete tasks past their deadline.</p></div></div>
    {expired ? <p className="notice" role="status">Overdue tasks are temporarily unavailable. Reconnecting…</p> :
      <section className="surface collection" aria-label="Overdue tasks">
      {!rows.length && <Empty>No overdue tasks.</Empty>}
      {rows.map(({ project, task }) => <button className="record" key={task.id} onClick={() => open(project.id, task.id)}>
        <span className="record-main"><strong>{task.title}</strong><small>{project.name} · {task.assignee || 'Unassigned'}</small></span>
        <Badge kind="danger">{displayDate(task.due)}</Badge><Icon name="arrow" /></button>)}
    </section>}</>;
}

export default function Home() {
  const [data, setData] = useState<Data | null>(null);
  const [expiredSnapshot, setExpiredSnapshot] = useState<Data | null>(null);
  const [view, setView] = useState(home);
  const [session, setSession] = useState<'loading' | 'out' | 'in' | 'error'>('loading');
  const [snapshotAttempt, setSnapshotAttempt] = useState(0);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [refreshAfterSave, setRefreshAfterSave] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [signInForm, setSignInForm] = useState(false);
  const [signInCode, setSignInCode] = useState<ReturnType<typeof readSignInLink>>();
  const scrubbedSignInUrl = useRef<string>(null);
  const [signInStatus, setSignInStatus] = useState('');
  const [signInError, setSignInError] = useState('');
  const [signInPending, setSignInPending] = useState(false);
  const [failedSignIn, setFailedSignIn] = useState(false);
  const [failedInvite, setFailedInvite] = useState<{ token: string; reason: 'account' | 'unavailable' }>();
  const mobileToggle = useRef<HTMLButtonElement>(null);
  const workspaceNav = useRef<HTMLElement>(null);
  const isLead = data?.actor.lead;
  const watchWorkspace = !view.invite && (Boolean(view.project) || view.section === 'overdue' || isLead === false);
  const contactContentExpired = isLead === false && data === expiredSnapshot && !view.invite;

  useEffect(() => {
    if (!data) return;
    const expiresAt = Date.now() + snapshotLifetime;
    const expire = () => setExpiredSnapshot(data);
    const expireOnReturn = () => {
      if (Date.now() >= expiresAt) expire();
    };
    const timer = window.setTimeout(expire, snapshotLifetime);
    window.addEventListener('focus', expireOnReturn);
    document.addEventListener('visibilitychange', expireOnReturn);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', expireOnReturn);
      document.removeEventListener('visibilitychange', expireOnReturn);
    };
  }, [data]);

  useEffect(() => {
    const controller = new AbortController();
    function sync() {
      const link = readSignInLink(window.location.href, window.location.origin);
      const entry = new URLSearchParams(window.location.search).get('signin');
      setSignInForm(Boolean(link || entry === 'start' || entry === 'link'));
      if (link) {
        setSignInCode(link);
        const safe = new URLSearchParams(link.query);
        safe.set('signin', 'link');
        window.history.replaceState(null, '', '/?' + safe);
        scrubbedSignInUrl.current = window.location.href;
      } else if (window.location.href !== scrubbedSignInUrl.current) {
        setSignInCode(undefined);
        scrubbedSignInUrl.current = null;
      }
      setView(locationView());
      setFailedSignIn(entry === 'failed');
    }
    window.addEventListener('popstate', sync);
    readSnapshot(controller.signal).then(result => {
      if (controller.signal.aborted) return;
      sync();
      setData(result);
      setSession('in');
    }).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      sync();
      setSession(message(failure) === 'signed-out' ? 'out' : 'error');
      if (message(failure) !== 'signed-out') setError('Could not check your session. Try again.');
    });
    return () => {
      controller.abort();
      window.removeEventListener('popstate', sync);
    };
  }, [snapshotAttempt]);

  useEffect(() => {
    if (session !== 'in' || pending) return;
    const controller = new AbortController();
    let refreshing = false;
    async function refresh() {
      if (refreshing || document.hidden) return;
      refreshing = true;
      try {
        const result = await readSnapshot(controller.signal);
        if (!controller.signal.aborted) {
          setData(result);
          setRefreshAfterSave(false);
        }
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (message(failure) === 'signed-out') {
          setData(null);
          setSession('out');
        }
      } finally {
        refreshing = false;
      }
    }
    void refresh();
    const interval = watchWorkspace || refreshAfterSave ? window.setInterval(refresh, refreshInterval) : undefined;
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [session, view, pending, watchWorkspace, refreshAfterSave]);

  useEffect(() => {
    if (mobile) workspaceNav.current?.focus();
  }, [mobile]);

  function navigate(next: View) {
    const query = new URLSearchParams();
    if (next.project) query.set('project', next.project);
    if (next.task) query.set('task', next.task);
    if (next.section !== 'projects') query.set('view', next.section);
    window.history.pushState(null, '', query.size ? '?' + query : '/');
    setView(next);
    setMobile(false);
    setFailedSignIn(false);
    setError('');
    setStatus('');
  }

  async function update(operation: () => Promise<void>) {
    if (pending) return false;
    setPending(true);
    setError('');
    setStatus('');
    try {
      await operation();
      return true;
    } catch (failure) {
      if (failure instanceof DOMException && failure.name === 'TimeoutError') {
        setRefreshAfterSave(true);
        setError('Neander Customer Onboarding could not confirm the change. Check your workspace before retrying.');
      } else {
        setError(message(failure));
      }
      return false;
    } finally {
      setPending(false);
    }
  }

  async function refreshSavedSnapshot() {
    try {
      setData(await readSnapshot());
      setRefreshAfterSave(false);
    } catch (failure) {
      if (message(failure) === 'signed-out') {
        setData(null);
        setSession('out');
      } else {
        setRefreshAfterSave(true);
      }
    }
  }

  const run: Run = payload => update(async () => {
    let response: { result?: string; delivery?: string };
    try {
      response = await request('', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
    } catch (failure) {
      if (payload.action === 'redeem' && failure instanceof RequestError && [403, 404, 410].includes(failure.status)) {
        setFailedInvite({ token: view.invite, reason: failure.status === 403 ? 'account' : 'unavailable' });
        return;
      }
      throw failure;
    }
    if (response.result && (payload.action === 'launch' || payload.action === 'redeem')) {
      navigate({ ...home, project: response.result, focusProject: payload.action === 'launch' });
    }
    setStatus(response.delivery === 'accepted' ? 'Invitation accepted by the mail service.' : response.delivery === 'queued' ?
      'Invitation saved for scheduled delivery.' : ['expired', 'unconfirmed'].includes(response.delivery ?? '') ?
        'Delivery could not be confirmed. Use Resend invitation to send a new link.' : response.delivery === 'superseded' ?
        'This invitation was replaced. Ask the contact to use the latest invitation.' : 'Saved.');
    await refreshSavedSnapshot();
  });

  const upload = (project: string, task: string, file: File, visibility: string, key: string) => update(async () => {
    if (file.size > 8 * 1024 * 1024) throw new Error('Choose a file up to 8 MB.');
    await request(`/evidence/${project}/${task}`, {
      method: 'POST', body: file,
      headers: { 'X-Evidence-Name': encodeURIComponent(file.name), 'X-Evidence-Visibility': visibility, 'X-Evidence-Key': key },
    });
    setStatus('Evidence uploaded.');
    await refreshSavedSnapshot();
  });

  function open(project: string, task = '') { navigate({ ...home, project, task }); }
  const selected = data?.projects.find(project => project.id === view.project);
  const destinations = data?.actor.lead ? ['projects', 'plans', 'overdue'] : ['projects'];
  const labels: Record<string, string> = { projects: data?.actor.lead ? 'Projects' : 'Your work', plans: 'Plans', overdue: 'Overdue' };
  const query = new URLSearchParams();
  for (const key of ['invite', 'project', 'task'] as const) if (view[key]) query.set(key, view[key]);
  const loginLink = api + '/auth/login?' + query.toString();
  const signInFeedback = failedSignIn && <p className="notice danger" role="alert">Sign-in could not finish. Try signing in again to continue.</p>;
  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const address = values.get('email');
    const pasted = String(values.get('link') ?? '').trim();
    const link = signInCode ?? (pasted ? readSignInLink(pasted, window.location.origin) : undefined);
    setSignInError('');
    setSignInStatus('');
    if (pasted && !link) {
      setSignInError('Use a sign-in link for this Neander Customer Onboarding workspace.');
      return;
    }
    setSignInPending(true);
    try {
      const result = await request<{ destination?: string }>(link
        ? '/auth/redeem?' + link.query : '/auth/link?' + query.toString(), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(signInTimeout),
        body: JSON.stringify({ email: address, ...(link ? { code: link.code } : {}) }),
      });
      if (result.destination) window.location.assign(result.destination);
      else setSignInStatus('If this address has access, you’ll receive a sign-in link. Open it or paste it below.' +
        (view.invite ? ' If your invitation expired or was replaced, ask your project lead for a new invitation.' : ''));
    } catch (failure) {
      setSignInError(message(failure));
    } finally {
      setSignInPending(false);
    }
  }

  const invitationFailure = failedInvite?.token === view.invite ? failedInvite.reason : undefined;
  const unavailableDeepLink = view.project && (!selected || (view.task && !selected.tasks.some(task => task.id === view.task)));

  const signOut = (switchAccount = false) => update(async () => {
    await request('/auth/logout', { method: 'POST' });
    if (switchAccount) window.location.assign(loginLink + '&switch=1');
    else window.location.assign(query.size ? '/?' + query.toString() : '/');
  });

  function closeMobileNavigation() {
    setMobile(false);
    mobileToggle.current?.focus();
  }

  if (!data || session !== 'in' || signInForm) {
    return <main className="welcome">
      <div className="brand"><Logo /> Neander Customer Onboarding</div>
      <section className="surface welcome-card">
        <span className="welcome-icon"><Icon name="projects" /></span>
        <h1>Customer onboarding</h1>
        <p>Open your onboarding workspace to coordinate milestones, tasks and evidence.</p>
        {signInFeedback}
        {error && <p className="notice danger" role="alert">{error}</p>}
        {(session === 'out' || failedSignIn) && !signInForm && <a className="button primary" href={query.size ? loginLink + '&switch=1' : loginLink}>Sign in to Neander Customer Onboarding</a>}
        {signInForm && <form onSubmit={signIn}>
          <label>Email address<input name="email" type="email" autoComplete="email" required maxLength={254} disabled={signInPending} /></label>
          {!signInCode && <label>Sign-in link (if you have one)<input name="link" type="url" autoComplete="off" disabled={signInPending} /></label>}
          {signInStatus && <p className="notice" role="status">{signInStatus}</p>}
          {signInError && <p className="notice danger" role="alert">{signInError}</p>}
          <button className="primary" disabled={signInPending}>{signInPending ? 'Please wait…' : signInCode ? 'Sign in' : 'Continue'}</button>
          {signInCode && <button type="button" disabled={signInPending} onClick={() => {
            setSignInCode(undefined);
            setSignInError('');
          }}>Request a new link</button>}
        </form>}
        {session === 'loading' && <p role="status">Checking your session…</p>}
        {session === 'error' && <button onClick={() => {
          setError('');
          setSession('loading');
          setSnapshotAttempt(attempt => attempt + 1);
        }}>Retry</button>}
      </section>
    </main>;
  }

  return <div className={['shell', collapsed ? 'collapsed' : '', mobile ? 'mobile-open' : ''].join(' ')}>
    <a className="skip-link" href="#content">Skip to content</a>
    <aside className="sidebar" id="navigation">
      <div className="brand">{collapsed && !mobile ?
        <button className="logo-button" title="Expand navigation" onClick={() => setCollapsed(false)} aria-label="Expand navigation">
          <Logo /><span className="expand-icon"><Icon name="menu" /></span>
        </button> : <Logo />}
        <span className="brand-label">Neander Customer Onboarding</span></div>
      <nav aria-label="Workspace" tabIndex={-1} ref={workspaceNav} onKeyDown={event => {
        if (mobile && event.key === 'Escape') closeMobileNavigation();
      }}>
        {destinations.map(section => <button key={section} title={labels[section]} aria-label={labels[section]}
          aria-current={view.section === section && !view.invite ? 'page' : undefined} onClick={() => {
            navigate({ ...home, section });
            if (mobile) closeMobileNavigation();
          }}>
          <Icon name={section} /><span>{labels[section]}</span>
        </button>)}
      </nav>
    </aside>
    <div className="workspace">
      <header className="shell-header">
        <button className="desktop-toggle icon-button" onClick={() => setCollapsed(!collapsed)} aria-label="Toggle navigation" aria-controls="navigation" aria-expanded={!collapsed}><Icon name="menu" /></button>
        <button ref={mobileToggle} className="mobile-toggle icon-button" onClick={() => setMobile(!mobile)} aria-label="Toggle navigation" aria-controls="navigation" aria-expanded={mobile}><Icon name="menu" /></button>
        {view.project ? <><button className="breadcrumb" onClick={() => navigate(home)}><Icon name="back" />{labels.projects}</button>
          <span className="crumb-divider">/</span><span className="current-crumb">{!contactContentExpired && selected?.name || 'Project'}</span></> :
          <span className="current-crumb">{view.invite ? 'Invitation' : labels[view.section] || labels.projects}</span>}
        <details className="account">
          <summary aria-label={'Account for ' + data.actor.name}><span className="avatar">{data.actor.name.slice(0, 1).toUpperCase()}</span><Icon name="arrow" /></summary>
          <div className="account-menu surface"><strong>{data.actor.name}</strong><small>{data.actor.email}</small>
            <button disabled={pending} onClick={() => void signOut()}>Sign out</button></div>
        </details>
      </header>
      <main id="content" className="content" aria-busy={pending}>
        <div aria-live="polite">{pending && !status && <p className="feedback">Saving…</p>}{status && <p className="feedback">{status}</p>}
          {refreshAfterSave && <p className="feedback">Refreshing your workspace…</p>}</div>
        {error && <p className="notice danger" role="alert">{error}</p>}
        {signInFeedback}
        {failedSignIn && <p className="feedback"><a href={loginLink}>Retry sign-in</a></p>}
        {view.invite ? <section className="surface invitation" aria-labelledby="invitation-title">
          <h1 id="invitation-title">Project invitation</h1><p>Continue as {data.actor.email} to accept your invitation.</p>
          {invitationFailure ? <p role="alert">{invitationFailure === 'account' ?
            'To accept this invitation, switch accounts and sign in with the email that received it.' :
            'This invitation is unavailable. Ask your project lead for a new link.'}</p> :
            <button className="primary" disabled={pending} onClick={() => void run({ action: 'redeem', token: view.invite })}>Accept invitation</button>}
          {invitationFailure !== 'unavailable' && <button disabled={pending} onClick={() => void signOut(true)}>Switch account</button>}
        </section> : selected ? <ProjectDetail key={JSON.stringify([data.actor.email, data.actor.lead, selected.id])} project={selected} taskId={view.task} data={data}
          run={run} upload={upload} pending={pending} open={open} focusOnOpen={view.focusProject} expired={contactContentExpired} /> :
          contactContentExpired ? reconnecting :
          view.project ? <><h1>Project unavailable</h1><Empty>This project is unavailable.</Empty></> :
          view.section === 'plans' && data.actor.lead ? <Plans data={data} run={run} pending={pending} /> :
          view.section === 'overdue' && data.actor.lead ? <Overdue data={data} open={open} expired={data === expiredSnapshot} /> :
          <ProjectList data={data} run={run} pending={pending} open={open} />}
        {!view.invite && !contactContentExpired && unavailableDeepLink && <p className="feedback">
          <button disabled={pending} onClick={() => void signOut(true)}>Switch account</button>
        </p>}
      </main>
    </div>
  </div>;
}
