import { CreateScheduleCommand, SchedulerClient, UpdateScheduleCommand } from '@aws-sdk/client-scheduler';
import { sign } from './identity.ts';
import { change, deliver, origin, read, reclaimEvidence, setting } from './services.ts';
import { AppError, digest, queueReminders, unconfirmedReminders } from './workflow.ts';

export const schedulerAuthorization = () => sign('reminder-schedule', origin());

function matchesManagedSchedule(arn: string, group: string, name: string) {
  const scope = process.env.NEANDER_PREVIEW_SCHEDULER_SOCKET ? 'preview' : 'published';
  if (scope === 'published' && process.env.NEANDER_PUBLISHED_RUNTIME_SCHEDULING !== '1') {
    return arn.endsWith('/' + group + '/' + name);
  }
  // The shared scheduler returns an AWS ARN with its own app-scoped name.
  const match = /^arn:[\w-]+:scheduler:[\w-]+:\d{12}:schedule\/([\w.-]+)\/neander-[a-f0-9]{24}-(published|preview)-([a-f0-9]{20})$/.exec(arn);
  return match?.[1] === group && match[2] === scope && match[3] === digest(name).slice(0, 20);
}

export async function ensureReminderSchedule() {
  const region = setting('AWS_REGION');
  const group = setting('AWS_SCHEDULER_GROUP');
  const role = setting('AWS_SCHEDULER_EXECUTION_ROLE_ARN');
  const functionArn = setting('HARBORSTEP_REMINDER_FUNCTION_ARN');
  const input = JSON.stringify({ authorization: schedulerAuthorization() });
  const fingerprint = digest(JSON.stringify([group, role, functionArn, origin(), input, 'rate(2 minutes)']));
  const { state } = await read();
  if (state.reminderSchedule?.fingerprint === fingerprint) return;
  const Name = 'harborstep-' + digest(origin()).slice(0, 40);
  const schedule = {
    Name, GroupName: group, ClientToken: fingerprint, State: 'ENABLED' as const,
    ScheduleExpression: 'rate(2 minutes)', FlexibleTimeWindow: { Mode: 'OFF' as const },
    Target: {
      Arn: functionArn, RoleArn: role, Input: input,
      RetryPolicy: { MaximumEventAgeInSeconds: 300, MaximumRetryAttempts: 2 },
    },
  };
  const client = new SchedulerClient({ region, maxAttempts: 1 });
  let ScheduleArn: string | undefined;
  try {
    try {
      ({ ScheduleArn } = await client.send(new CreateScheduleCommand(schedule), { abortSignal: AbortSignal.timeout(8000) }));
    } catch (error) {
      if ((error as { name?: string } | null)?.name !== 'ConflictException') throw error;
      ({ ScheduleArn } = await client.send(new UpdateScheduleCommand(schedule), { abortSignal: AbortSignal.timeout(8000) }));
    }
  } finally {
    client.destroy();
  }
  if (!ScheduleArn || !matchesManagedSchedule(ScheduleArn, group, Name)) {
    throw new AppError(502, 'Could not confirm the reminder schedule.');
  }
  await change(workspace => {
    if (workspace.reminderSchedule?.fingerprint !== fingerprint) {
      workspace.reminderSchedule = { fingerprint, arn: ScheduleArn };
    }
  });
}

export async function runReminders(invocation: string) {
  await change((state, leads) => queueReminders(state, leads, new Date()));
  const [result] = await Promise.all([deliver(2), reclaimEvidence()]);
  const requiresReconciliation = await change(state => {
    if (state.reminderSchedule) {
      state.reminderSchedule.lastRun = new Date().toISOString();
      state.reminderSchedule.invocation = invocation;
    }
    return unconfirmedReminders(state).some(row => row.reconcilable);
  });
  return { ...result, ...(requiresReconciliation ? { requiresReconciliation } : {}) };
}
